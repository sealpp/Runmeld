import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openLocalDashboard } from '../src/server/local.ts';
import type { ConversationView } from '../src/shared/dashboard.ts';
import { openProviderFixture } from './provider-fixture.ts';

let dashboard: ReturnType<typeof openLocalDashboard>;
let gateway: Awaited<ReturnType<typeof openProviderFixture>>;
let data: string;

beforeEach(async () => {
  data = mkdtempSync(join(realpathSync(tmpdir()), 'runmeld-planner-context-test-'));
  dashboard = openLocalDashboard(data);
  gateway = await openProviderFixture();
  const channel = await dashboard.app.request('http://127.0.0.1/api/channels', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '上下文频道', description: '', projectId: 'planner-context' }),
  });
  if (!channel.ok) throw new Error(await channel.text());
  const settings = await dashboard.app.request('http://127.0.0.1/api/settings', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(gateway.config),
  });
  if (!settings.ok) throw new Error(await settings.text());
});

afterEach(async () => {
  await dashboard.close();
  await gateway.close();
  const target = realpathSync(data);
  if (/^runmeld-planner-context-test-[A-Za-z0-9]+$/.test(relative(realpathSync(tmpdir()), target))) {
    rmSync(target, { recursive: true, maxRetries: 3, retryDelay: 100 });
  }
});

async function api<Result>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Result> {
  const response = await dashboard.app.request(`http://127.0.0.1/api${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  return await response.json() as Result;
}

describe('planner context surface', () => {
  it('persists the compact project context used for planning', async () => {
    const conversation = await api<ConversationView>('/conversations/messages', {
      prompt: '写一份社区活动说明', mode: 'content', channelId: 'channel-planner-context',
    });
    const deadline = Date.now() + 10_000;
    let view = conversation;
    while (Date.now() < deadline) {
      view = await api<ConversationView>(`/conversations/${conversation.id}`);
      const turn = view.turns.at(-1);
      if (turn?.plannerContext && turn.task) break;
      await delay(40);
    }
    const turn = view.turns.at(-1)!;
    expect(turn.plannerContext).toMatchObject({
      version: 1,
      requestId: turn.requestId,
      channelId: 'channel-planner-context',
      project: { id: 'planner-context' },
      tasks: [],
      guidance: [],
      attachments: [],
    });
    expect(turn.plannerContext?.project.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(turn.task).toBeTruthy();
  });
});
