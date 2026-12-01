import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openLocalDashboard } from '../src/server/local.ts';
import { makePlan } from '../src/server/planner.ts';
import { SettingsStore } from '../src/server/settings.ts';
import type { ChannelSummary, ChatMode, ConversationView, CreatedRun, DashboardRun, DemoScenario, ProviderSettings } from '../src/shared/dashboard.ts';
import type { ClusterSnapshot } from '../src/shared/cluster.ts';
import { clusterView, workState } from '../web/src/cluster-model.ts';
import { WIDE_LAYOUT, executorSlots } from '../web/src/architecture-layout.ts';
import { reasonText } from '../web/src/labels.ts';
import { assemblySources, executorFrames, resourceAccess, replayFrame, replaySteps } from '../web/src/replay.ts';
import { openProviderFixture } from './provider-fixture.ts';

let dashboard: ReturnType<typeof openLocalDashboard>;
let gateway: Awaited<ReturnType<typeof openProviderFixture>>;
let data: string;
let defaultChannelId: string;

beforeEach(async () => {
  data = mkdtempSync(join(realpathSync(tmpdir()), 'runmeld-dashboard-test-'));
  dashboard = openLocalDashboard(data);
  gateway = await openProviderFixture();
  const response = await dashboard.app.request('http://127.0.0.1/api/channels', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '默认项目', description: '', projectId: 'project-default' }),
  });
  if (!response.ok) throw new Error(`Unable to prepare test channel: ${await response.text()}`);
  defaultChannelId = 'channel-project-default';
});

afterEach(async () => {
  await dashboard.close();
  await gateway.close();
  const target = realpathSync(data);
  if (/^runmeld-dashboard-test-[A-Za-z0-9]+$/.test(relative(realpathSync(tmpdir()), target))) {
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

function send(prompt: string, mode: ChatMode = 'content', conversationId?: string, projectId?: string) {
  return api<ConversationView>('/conversations/messages', { prompt, mode, conversationId, projectId, channelId: projectId ? `channel-${projectId}` : defaultChannelId });
}

async function waitForTurn(conversationId: string) {
  const timeout = Date.now() + 25_000;
  while (Date.now() < timeout) {
    const { turns } = await api<ConversationView>(`/conversations/${conversationId}`);
    const turn = turns.at(-1);
    if (turn && (turn.reply || turn.task && ['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED'].includes(turn.task.status))) return turn;
    await delay(40);
  }
  throw new Error('Conversation did not reach an outcome');
}

describe('shared execution cluster', () => {
  const cluster = () => api<ClusterSnapshot>('/cluster');

  it('sees inputs before task creation and distinguishes a cancelled plan from an active planner', async () => {
    expect(await cluster()).toMatchObject({ items: [], events: [] });
    await api('/settings', gateway.config, 'PUT');
    gateway.stalledModels.add('fixture-planner');
    const first = await send('规划一篇文章');
    const second = await send('规划另一份报告');
    const planning = await cluster();
    expect(clusterView(planning)).toMatchObject({ planning: 2, taskCount: 0, workers: [] });
    expect(JSON.stringify(planning)).not.toContain('规划一篇文章');
    await api(`/conversations/${first.id}/cancel`, {});
    await waitForTurn(first.id);
    const observed = await cluster();
    expect(clusterView(observed)).toMatchObject({ planning: 1 });
    expect(observed.items.find(({ id }) => id === first.turns[0]!.id)).toMatchObject({ status: 'CANCELLED', kind: 'request' });
    expect(observed.items.find(({ id }) => id === second.turns[0]!.id)).toMatchObject({ status: 'PLANNING', kind: 'request' });
  });

  it('shows workers from independent tasks together and releases only the cancelled task’s instance', async () => {
    await api('/settings', gateway.config, 'PUT');
    gateway.stalledModels.add('fixture-writer');
    const requests = await Promise.all([send('第一篇文章'), send('第二篇文章')]);
    const [first, second] = requests.map(({ turns }) => turns[0]!.id) as [string, string];
    await vi.waitFor(async () => expect(clusterView(await cluster()).workers).toHaveLength(2));
    const both = await cluster();
    expect(clusterView(both)).toMatchObject({ planning: 0, running: 2, taskCount: 2 });
    expect(clusterView(both).workers.map(({ taskId }) => taskId).sort()).toEqual([first, second].sort());
    expect(clusterView(both, second).workers).toMatchObject([{ taskId: second, ticketId: 'outline' }]);
    expect(new Set(both.events.map(({ taskId }) => taskId))).toEqual(new Set([first, second]));
    expect(JSON.stringify(both)).not.toMatch(/leaseToken|apiKey|baseUrl|fixture-chat-key/);
    await api(`/tasks/${first}/cancel`, {});
    await waitForTurn(requests[0]!.id);
    const remaining = await cluster();
    expect(clusterView(remaining).workers).toMatchObject([{ taskId: second }]);
    expect(workState(remaining.items.find(({ id }) => id === first)!)).toMatchObject({ group: 'ended' });
  });
});

describe('project channels', () => {
  const create = (name: string, projectId: string) => api<ChannelSummary>('/channels', { name, projectId });
  const post = (channelId: string, prompt: string, conversationId?: string) => api<ConversationView>('/conversations/messages', { channelId, prompt, conversationId });
  const scoped = (channel: ChannelSummary) => api<ClusterSnapshot>(`/channels/${channel.id}/cluster`);

  it('persists channel settings and history, enforces the destination and reopens archived channels', async () => {
    await api('/settings', gateway.config, 'PUT');
    const first = await create('活动开发', 'events');
    const second = await create('调研', 'research');
    expect((await api<{ projects: string[] }>('/projects')).projects).not.toEqual(expect.arrayContaining(['events', 'research']));
    await expect(create('重复绑定', 'events')).rejects.toThrow('已有频道');
    await expect(api('/conversations/messages', { prompt: '缺少频道', mode: 'content' })).rejects.toThrow('目标项目');
    await expect(post('channel-missing', '错误频道')).rejects.toThrow('有效的项目频道');
    const chat = await post(first.id, '需要澄清受众');
    const clarification = await waitForTurn(chat.id);
    expect((await scoped(first)).activity).toMatchObject([{ id: clarification.id, status: 'CLARIFY', reply: { text: '这篇文章写给谁？' } }]);
    await expect(post(second.id, '接管请求', chat.id)).rejects.toThrow('另一个频道');
    await expect(api(`/conversations/${chat.id}?channelId=${second.id}`)).rejects.toThrow('另一个频道');
    await post(first.id, '写给社区读者', chat.id);
    const delivered = await waitForTurn(chat.id);
    expect((await scoped(first)).activity).toMatchObject([{ taskId: delivered.id, status: 'ACCEPTED', taskStatus: 'COMPLETED' }, { id: clarification.id, latest: false, status: 'ANSWERED' }]);
    const download = await dashboard.app.request(`http://127.0.0.1/api/tasks/${delivered.id}/download`);
    expect(await download.text()).toContain('街区读书会');
    await api(`/channels/${first.id}`, { name: '社区活动', description: '活动页和报名', archived: true }, 'PUT');
    await expect(post(first.id, '归档后输入')).rejects.toThrow('已归档');
    await dashboard.close();
    dashboard = openLocalDashboard(data);
    const { channels } = await api<{ channels: ChannelSummary[] }>('/channels');
    expect(channels.find(({ id }) => id === first.id)).toMatchObject({ name: '社区活动', archived: true, canPost: false, project: { id: 'events' } });
    expect((await scoped(first)).activity?.[0]?.taskId).toBe(delivered.id);
    expect((await scoped(second)).activity).toEqual([]);
    await api(`/channels/${first.id}`, { archived: false }, 'PUT');
    const reopened = await post(first.id, '新需求');
    expect((await waitForTurn(reopened.id)).task?.status).toBe('COMPLETED');
  });

  it('keeps real, per-channel and example events independent while a slower run stays active', async () => {
    await api('/settings', gateway.config, 'PUT');
    const first = await create('编辑', 'editorial');
    const second = await create('活动', 'community');
    gateway.stalledModels.add('fixture-writer');
    const slow = await post(first.id, '一项还在执行的工作');
    await vi.waitFor(async () => expect(clusterView(await scoped(first)).workers).toHaveLength(1));
    await expect(api(`/conversations/${slow.id}/cancel?channelId=${second.id}`, {})).rejects.toThrow('另一个频道');
    gateway.stalledModels.delete('fixture-writer');
    const sample = await api<CreatedRun>('/runs', { scenario: 'workshop', variant: 'weekend' });
    const fast = await post(second.id, '可以独立交付的活动介绍');
    expect((await waitForTurn(fast.id)).task?.status).toBe('COMPLETED');
    const workspace = await api<ClusterSnapshot>('/cluster');
    expect(workspace.activity).toBeUndefined();
    expect(clusterView(workspace).workers.map(({ taskId }) => taskId)).toEqual([slow.turns[0]!.id]);
    const productIds = [slow.turns[0]!.id, fast.turns[0]!.id];
    expect(new Set(workspace.items.map(({ id }) => id))).toEqual(new Set(productIds));
    expect(new Set(workspace.events.map(({ taskId }) => taskId))).toEqual(new Set(productIds));
    for (const [channel, taskId] of [[first, productIds[0]], [second, productIds[1]]] as const) {
      const feed = await scoped(channel);
      expect(feed.items.map(({ id }) => id)).toEqual([taskId]);
      expect(new Set(feed.events.map((event) => event.taskId))).toEqual(new Set([taskId]));
      expect(feed.activity).toMatchObject([{ taskId }]);
    }
    const examples = await api<ClusterSnapshot>('/examples/cluster');
    expect(examples.items.map(({ id }) => id)).toEqual([sample.task.id]);
    expect(new Set(examples.events.map(({ taskId }) => taskId))).toEqual(new Set([sample.task.id]));
  });

  it('passes only the accepted result of a routed same-channel revision into execution', async () => {
    await api('/settings', gateway.config, 'PUT');
    const first = await create('读书会', 'reading');
    const second = await create('设计', 'design');
    const chat = await post(first.id, '准备读书会邀请');
    const accepted = await waitForTurn(chat.id);
    const revision = JSON.stringify({ kind: 'plan', goal: '精简邀请', outputTicketId: 'edit',
      route: { action: 'change_task', targetTaskId: accepted.id, reason: '修改原文' },
      tickets: [{ id: 'edit', kind: 'write', objective: '精简已交付的邀请', dependencies: [], acceptance: ['提供新邀请'] }] });
    gateway.plannerReplies.push(revision);
    const next = await post(first.id, '把邀请精简成一句', chat.id);
    expect((await waitForTurn(next.id)).task).toMatchObject({ parentTaskId: accepted.id, channelId: first.id, status: 'COMPLETED' });
    const input = gateway.requests.findLast(({ model }) => model === 'fixture-writer')?.messages?.at(-1)?.content ?? '{}';
    expect(JSON.parse(input).previousDeliveryText).toContain('街区读书会');
    gateway.plannerReplies.push(revision);
    const wrong = await post(second.id, '修改另一个频道的邀请');
    expect((await waitForTurn(wrong.id)).reply?.text).toContain('不属于当前项目频道');
    const fresh = await post(first.id, '新开一份海报文案');
    expect((await waitForTurn(fresh.id)).task?.status).toBe('COMPLETED');
    const independent = gateway.requests.findLast(({ model }) => model === 'fixture-writer')?.messages?.at(-1)?.content ?? '{}';
    expect(JSON.parse(independent).previousDeliveryText).toBeUndefined();
  });
});

describe('resource registry', () => {
  it('separates project context from shared memory registrations and persists manual entries', async () => {
    await api('/settings', gateway.config, 'PUT');
    mkdirSync(join(data, 'projects', 'resource-room', '.agents', 'experience'), { recursive: true });
    mkdirSync(join(data, 'projects', 'resource-room', '.agents', 'skills', 'review'), { recursive: true });
    writeFileSync(join(data, 'projects', 'resource-room', 'AGENTS.md'), '# Project instructions');
    writeFileSync(join(data, 'projects', 'resource-room', '.agents', 'experience', 'lesson.md'), '# Project lesson');
    writeFileSync(join(data, 'projects', 'resource-room', '.agents', 'skills', 'review', 'SKILL.md'), '# Review skill');
    const channels = await api<{ channels: { id: string; project: { id: string } }[] }>('/channels');
    const channel = channels.channels.find(({ project }) => project.id === 'resource-room')!;
    const project = await api<{ resources: { path: string; kind: string; scope: string }[] }>(`/channels/${channel.id}/resources`);
    expect(project.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'AGENTS.md', kind: 'instruction', scope: 'project' }),
      expect.objectContaining({ path: '.agents/experience/lesson.md', kind: 'memory', scope: 'project' }),
      expect.objectContaining({ path: '.agents/skills/review/SKILL.md', kind: 'skill', scope: 'project' }),
    ]));
    expect((await api<{ policy: { baseline: string; allowOriginTrials: boolean } }>(`/channels/${channel.id}/policy`)).policy)
      .toMatchObject({ baseline: 'widely', allowOriginTrials: false });
    expect((await api<{ policy: { baseline: string } }>(`/channels/${channel.id}/policy`, {
      baseline: 'newly', browsers: ['chrome'], allowOriginTrials: false, allowVolatileFeatures: false,
    }, 'PUT')).policy.baseline).toBe('newly');
    const before = await api<{ entries: { memory: unknown[] } }>('/resources');
    expect(before.entries.memory).toHaveLength(0);
    const created = await api<{ id: string; kind: string; locator: string }>('/resources/memory', {
      name: '全局审查原则', description: '跨项目复用的检查原则', locator: 'data/memory/review.md', enabled: true,
    });
    expect(created).toMatchObject({ kind: 'memory', locator: 'data/memory/review.md' });
    expect(readFileSync(join(data, 'memory', 'review.md'), 'utf8')).toContain('# 全局审查原则');
    await dashboard.close();
    dashboard = openLocalDashboard(data);
    const after = await api<{ entries: { memory: { id: string }[] } }>('/resources');
    expect(after.entries.memory).toMatchObject([{ id: created.id }]);
    const removed = await dashboard.app.request(`http://127.0.0.1/api/resources/memory/${created.id}`, { method: 'DELETE' });
    expect(removed.status).toBe(204);
    expect((await api<{ entries: { memory: unknown[] } }>('/resources')).entries.memory).toHaveLength(0);
    const guidance = await api<{ kind: string; source: string; scope: string }>('/resources/web-guidance', {
      name: '本地 Web 指南', description: '按需读取 Web 平台实践', locator: 'refs/modern-web-guidance-src', enabled: true,
      source: 'modern-web-guidance', scope: 'shared', capabilities: ['search', 'retrieve'],
    });
    expect(guidance).toMatchObject({ kind: 'web-guidance', source: 'modern-web-guidance', scope: 'shared' });
  });
});

describe('upstream settings', () => {
  it('loads the catalog with a draft key or the saved key for the same upstream and URL', async () => {
    const { baseUrl, apiKey, codexBaseUrl } = gateway.config;
    const catalog = { models: ['fixture-planner', 'fixture-reviewer', 'fixture-writer', 'group/demo'] };
    const discover = (input: unknown) => api('/settings/models', input);
    expect(await discover({ id: 'text', baseUrl: `${baseUrl}/models/`, apiKey })).toEqual(catalog);
    await api('/settings', gateway.config, 'PUT');
    expect(await discover({ id: 'text', baseUrl })).toEqual(catalog);
    expect(await discover({ id: 'codex', baseUrl: codexBaseUrl })).toEqual({ models: ['gpt-5.4'] });
    await expect(discover({ id: 'text', baseUrl, apiKey: '' })).rejects.toThrow('HTTP 401');
    await expect(discover({ id: 'text', baseUrl: gateway.writing.baseUrl })).rejects.toThrow('HTTP 401');
    expect(gateway.modelRequests.slice(-2)).toEqual([
      { path: '/chat/v1/models', hasAuthorization: false },
      { path: '/writing/v1/models', hasAuthorization: false },
    ]);
  });

  it('reads existing settings and preserves Codex credential separation', async () => {
    writeFileSync(join(data, 'settings.json'), JSON.stringify(gateway.config));
    const settings = await api<ProviderSettings>('/settings');
    expect(settings.upstreams).toEqual([
      { id: 'text', name: '文本服务', baseUrl: gateway.config.baseUrl, hasApiKey: true },
      { id: 'codex', name: 'Codex 服务', baseUrl: gateway.config.codexBaseUrl, hasApiKey: true },
    ]);
    expect(settings.models.codex).toEqual({ upstreamId: 'codex', model: 'gpt-5.4' });
    expect(await api('/settings/test/codex', {})).toEqual({ model: 'gpt-5.4' });
  });

  it('tests draft selections and delivers with the selected and inherited upstreams', async () => {
    const planner = { id: 'plan', name: 'Planner upstream', baseUrl: gateway.config.baseUrl, apiKey: gateway.config.apiKey };
    const writer = { id: 'write', name: 'Writing upstream', ...gateway.writing };
    const { name: _name, ...writerConnection } = writer;
    expect(await api('/settings/test/writer', { ...writerConnection, model: 'group/demo' })).toEqual({ model: 'group/demo' });
    await api('/settings', {
      upstreams: [planner, writer], models: {
        planner: { upstreamId: planner.id, model: 'fixture-planner' }, writer: { upstreamId: writer.id, model: 'fixture-writer' },
        reviewer: null, codex: null,
      },
    }, 'PUT');
    gateway.requests.length = 0;
    const conversation = await send('写一篇读书会短文');
    const turn = await waitForTurn(conversation.id);
    expect(turn.task?.status).toBe('COMPLETED');
    expect(gateway.requests.map(({ path }) => path)).toEqual([
      '/chat/v1/chat/completions', '/writing/v1/chat/completions', '/writing/v1/chat/completions', '/writing/v1/chat/completions',
    ]);
    const run = await api<DashboardRun>(`/tasks/${turn.id}`);
    expect(run.attempts.map(({ profile }) => profile.runtime?.upstreamId)).toEqual(['write', 'write', 'write']);
    expect(JSON.stringify(run)).not.toContain(writer.apiKey);
  });
});

describe('delivery workspace', () => {
  it('routes requests through a project channel and exposes persistent project state', async () => {
    await api('/settings', gateway.config, 'PUT');
    const { channels } = await api<{ channels: { id: string; project: { id: string }; memberIds: string[] }[] }>('/channels');
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({ id: 'channel-project-default', project: { id: 'project-default' }, memberIds: ['member-local'] });

    const conversation = await api<ConversationView>('/conversations/messages', {
      prompt: '在当前项目频道写一篇短文', mode: 'content', channelId: channels[0]!.id,
    });
    const turn = await waitForTurn(conversation.id);
    expect(turn.task).toMatchObject({ channelId: channels[0]!.id, requestedBy: 'member-local', requestId: expect.stringMatching(/^request-/), project: { id: 'project-default' } });
    const run = await api<DashboardRun>(`/tasks/${turn.id}`);
    expect(run.events.find(({ type }) => type === 'PLANNING_STARTED')?.payload.route).toMatchObject({ action: 'create_task' });
    const state = await api<{ channel: { id: string }; activeTasks: unknown[]; recentTasks: { id: string }[] }>(`/channels/${channels[0]!.id}/state`);
    expect(state.channel.id).toBe(channels[0]!.id);
    expect(state.recentTasks.map(({ id }) => id)).toContain(turn.id);
    await expect(api('/conversations/messages', {
      prompt: '越权输入', mode: 'content', channelId: channels[0]!.id, actorId: 'member-other',
    })).rejects.toThrow('HTTP 400');
  });

  it('lets the automatic planner choose a code delivery without a mode selector', async () => {
    await api('/settings', gateway.config, 'PUT');
    const conversation = await send('实现一个网页项目，交付可打开的 index.html', 'auto');
    const turn = await waitForTurn(conversation.id);
    expect(turn.task?.status).toBe('COMPLETED');
    const run = await api<DashboardRun>(`/tasks/${turn.id}`);
    expect(run.tickets.find(({ id }) => id === run.task.outputTicketId)?.spec.requiredCapabilities).toEqual(['code']);
    expect(run.attempts[0]?.profile.runtime?.adapter).toBe('codex');
  }, 30_000);

  it('keeps a transient planner failure retryable and reuses the same request', async () => {
    await api('/settings', { ...gateway.config, baseUrl: 'http://127.0.0.1:1/chat/v1' }, 'PUT');
    const conversation = await send('规划一篇短文');
    const failed = await vi.waitFor(async () => {
      const view = await api<ConversationView>(`/conversations/${conversation.id}`);
      const turn = view.turns[0];
      expect(turn?.reply).toMatchObject({ kind: 'error', retryable: true });
      return turn!;
    });
    expect(failed.requestStatus).toBe('RETRY_WAIT');
    expect(failed.plannerAttempts).toMatchObject([{ attemptNo: 1, status: 'FAILED_RETRYABLE' }]);

    await api('/settings', gateway.config, 'PUT');
    const retried = await api<ConversationView>(`/conversations/${conversation.id}/retry`, {}, 'POST');
    expect(retried.turns[0]?.planning).toBe(true);
    const completed = await waitForTurn(conversation.id);
    expect(completed.task?.status).toBe('COMPLETED');
    expect(completed.plannerAttempts).toMatchObject([
      { attemptNo: 1, status: 'FAILED_RETRYABLE' },
      { attemptNo: 2, status: 'SUCCEEDED' },
    ]);
  }, 30_000);

  it('applies the upstream text deadline to each attempt and explains the failure in replay', async () => {
    const { models, upstreams } = await api<ProviderSettings>('/settings', gateway.config, 'PUT');
    const update = (seconds: number) => api<ProviderSettings>('/settings', {
      models, upstreams: upstreams.map(({ hasApiKey: _hasApiKey, ...upstream }) => upstream.id === 'text'
        ? { ...upstream, textTimeoutSeconds: seconds } : upstream),
    }, 'PUT');
    const unlimited = await update(0);
    expect(unlimited.upstreams.find(({ id }) => id === 'text')).toMatchObject({ textTimeoutSeconds: 0 });
    const unlimitedAgent = await api<ProviderSettings>('/settings', {
      models: unlimited.models,
      upstreams: unlimited.upstreams.map(({ hasApiKey: _hasApiKey, ...upstream }) => upstream.id === 'codex'
        ? { ...upstream, agentTimeoutSeconds: 0 } : upstream),
    }, 'PUT');
    expect(unlimitedAgent.upstreams.find(({ id }) => id === 'codex')).toMatchObject({ agentTimeoutSeconds: 0, hasApiKey: true });
    await expect(update(301)).rejects.toThrow('HTTP 400');
    const saved = await update(1);
    expect(saved.upstreams.find(({ id }) => id === 'text')).toMatchObject({ textTimeoutSeconds: 1, hasApiKey: true });
    gateway.stalledModels.add('fixture-writer');
    const conversation = await send('整理调研结论');
    const turn = await waitForTurn(conversation.id);
    const run = await api<DashboardRun>(`/tasks/${turn.id}`);
    expect(run.task).toMatchObject({ status: 'FAILED', statusReason: 'ticket_failed:outline' });
    expect(run.attempts.map(({ result }) => result?.errorCode)).toEqual(['provider_timeout', 'provider_timeout']);
    const terminal = replayFrame(run, run.events.length);
    expect(reasonText(terminal.reason, terminal.attempts)).toMatch(/票据 outline 第 2 次尝试失败.*文本模型响应超时.*1 秒/);
    const beforeReport = replayFrame(run, run.events.findIndex(({ type }) => type === 'ATTEMPT_REPORTED'));
    expect(beforeReport.attempts[0]?.result).toBeNull();
    expect(reasonText(beforeReport.reason, beforeReport.attempts)).toBeNull();
  });

  it('uses configured models for planning, clarification, review and delivery, with replayable events', async () => {
    const saved = await api<ProviderSettings>('/settings', gateway.config, 'PUT');
    expect(saved.upstreams.every(({ hasApiKey }) => hasApiKey)).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(gateway.config.apiKey);
    expect(JSON.stringify(saved)).not.toContain(gateway.config.codexApiKey);
    expect(await api('/settings/test/planner', {}, 'POST')).toEqual({ model: 'fixture-planner' });
    expect(await api('/settings/test/codex', {}, 'POST')).toEqual({ model: 'gpt-5.4' });

    const conversation = await send('需要澄清受众');
    expect(conversation.turns[0]?.planning).toBe(true);
    expect((await waitForTurn(conversation.id)).reply).toEqual({ kind: 'clarify', text: '这篇文章写给谁？' });

    await send('写给社区读者', 'content', conversation.id);
    const turn = await waitForTurn(conversation.id);
    expect(turn.task?.status).toBe('COMPLETED');
    const run = await api<DashboardRun>(`/tasks/${turn.id}`);
    expect(run.tickets.map(({ id, spec }) => [id, spec.dependencies])).toEqual([
      ['outline', []], ['review', ['outline']], ['deliver', ['review']],
    ]);
    const steps = replaySteps(run);
    expect(steps.slice(0, 3)).toMatchObject([
      { stage: 'input', event: { type: 'INPUT_RECEIVED', createdAt: turn.createdAt, payload: { preview: '写给社区读者' } } },
      { from: 'input', stage: 'planner', event: { type: 'PLANNING_STARTED' } },
      { from: 'planner', stage: 'context', event: { type: 'TASK_CREATED', payload: { plannerModel: 'fixture-planner' } } },
    ]);
    expect(replayFrame(run, 2).tickets.size).toBe(0);
    expect([...replayFrame(run, 3).tickets.keys()]).toEqual(['outline', 'review', 'deliver']);
    expect(run.attempts.map(({ result }) => result?.reportedModel)).toEqual(['fixture-writer', 'fixture-reviewer', 'fixture-writer']);
    expect(run.attempts.every((attempt) => !('leaseToken' in attempt) && attempt.usage?.totalTokens === 42)).toBe(true);
    expect(JSON.stringify(run)).not.toContain(gateway.config.apiKey);
    const priorRequest = gateway.requests.find(({ model, messages }) => model === 'fixture-planner' && messages?.at(-1)?.content.includes('写给社区读者'));
    expect(priorRequest?.messages?.at(-1)?.content).toContain('这篇文章写给谁？');

    const assignment = run.events.findIndex(({ type }) => type === 'ATTEMPT_ASSIGNED');
    expect(replayFrame(run, assignment).attempts).toHaveLength(0);
    const frame = replayFrame(run, assignment + 1);
    expect(frame.attempts.map(({ status, profile }) => [status, profile.runtime?.model])).toEqual([['ASSIGNED', 'fixture-writer']]);
    expect(frame.tickets.get('outline')?.status).toBe('RUNNING');
    expect(frame.tickets.get('deliver')?.status).toBe('BLOCKED');
    expect(run.events.filter(({ type }) => type === 'AGENT_ACTIVITY')).toHaveLength(6);
    const download = await dashboard.app.request(`http://127.0.0.1/api/tasks/${turn.id}/download`);
    expect(download.headers.get('content-type')).toContain('text/markdown');
    expect(await download.text()).toContain('# 街区读书会');
  });

  it('requests a corrected plan when the model returns a dependency cycle', async () => {
    await api('/settings', gateway.config, 'PUT');
    const conversation = await send('修复计划');
    const turn = await waitForTurn(conversation.id);
    expect(turn.task?.status).toBe('COMPLETED');
    expect(turn.planner?.totalTokens).toBe(84);
    const planning = gateway.requests.filter(({ model }) => model === 'fixture-planner');
    expect(planning).toHaveLength(2);
    expect(planning[1]?.messages?.at(-1)?.content).toContain('循环依赖');
    const run = await api<DashboardRun>(`/tasks/${turn.id}`);
    const correction = replaySteps(run).find(({ event }) => event.type === 'PLAN_CORRECTION_REQUESTED')!;
    expect(correction).toMatchObject({ stage: 'planner', event: { payload: { reason: expect.stringContaining('循环依赖') } } });
    expect(replayFrame(run, correction.position).tickets.size).toBe(0);
    expect(replayFrame(run, correction.position + 1).tickets.size).toBe(3);
  });

  it.skipIf(process.env.RUNMELD_TEST_CODEX !== '1')('uses the Codex SDK and a Responses gateway to deliver checked local files', async () => {
    await api('/settings', gateway.config, 'PUT');
    const conversation = await send('生成读书会网页', 'code');
    const turn = await waitForTurn(conversation.id);
    expect(turn.task?.status).toBe('COMPLETED');
    const snapshot = await api<DashboardRun>(`/tasks/${turn.id}`);
    expect(snapshot.attempts[0]?.result?.nativeSessionId).toBeTruthy();
    expect(snapshot.attempts[0]?.profile.runtime?.adapter).toBe('codex');
    expect(snapshot.events.some(({ type, payload }) => type === 'AGENT_ACTIVITY' && payload.kind === 'command' && payload.exitCode === 0)).toBe(true);
    const sources = assemblySources(snapshot.tickets[0], snapshot.attempts[0]!);
    expect(sources.get('models')).toEqual(['gpt-5.4']);
    expect(sources.get('tools')).toEqual(['workspace files', 'shell']);
    expect(sources.get('agents')).toEqual(['Codex SDK']);
    expect(snapshot.attempts[0]?.assembly?.workspace).toMatchObject({ directory: '.', project: { id: turn.project?.id } });
    expect(replaySteps(snapshot).map(resourceAccess).filter(Boolean)).toEqual([{ resource: 'workspace', access: 'write', simulated: false }]);
    expect(gateway.requests.filter(({ path }) => path === '/codex/v1/responses')).toHaveLength(2);
    const download = await dashboard.app.request(`http://127.0.0.1/api/tasks/${turn.id}/download`);
    expect(download.headers.get('content-type')).toBe('application/zip');
    const archive = unzipSync(new Uint8Array(await download.arrayBuffer()));
    expect(strFromU8(archive['index.html']!)).toContain('<h1>Reading Club</h1>');
  }, 30_000);

  it.skipIf(process.env.RUNMELD_TEST_CODEX !== '1')('resolves the selected project and subdirectory per channel', async () => {
    await api('/settings', gateway.config, 'PUT');
    for (const project of ['room-alpha', 'room-beta']) {
      const root = join(data, 'projects', project);
      for (const directory of ['web', 'docs', '.agents/experience', '.agents/skills/check-room']) {
        mkdirSync(join(root, directory), { recursive: true });
      }
      writeFileSync(join(root, 'web', 'scope.txt'), project);
      writeFileSync(join(root, 'docs', 'rooms.md'), `Room protocol for ${project}`);
      writeFileSync(join(root, '.agents', 'experience', 'rooms.md'), `Room memory for ${project}`);
      writeFileSync(join(root, '.agents', 'skills', 'check-room', 'SKILL.md'), `Room checks for ${project}`);
    }
    expect(await api('/projects')).toEqual({ projects: ['room-alpha', 'room-beta'] });

    const conversation = await send('给第一个房间项目做网页', 'code', undefined, 'room-alpha');
    const firstTurn = await waitForTurn(conversation.id);
    expect(firstTurn.task?.status).toBe('COMPLETED');
    const secondConversation = await send('给第二个房间项目做网页', 'code', undefined, 'room-beta');
    const secondTurn = await waitForTurn(secondConversation.id);
    expect(secondTurn.task).toMatchObject({ status: 'COMPLETED', project: { id: 'room-beta' } });
    expect(secondTurn.task?.baseDelivery).toBeUndefined();
    const run = await api<DashboardRun>(`/tasks/${secondTurn.id}`);
    const attempt = run.attempts[0]!;
    expect(attempt.assembly?.workspace).toMatchObject({ directory: 'web', project: secondTurn.task?.project });
    expect(attempt.assembly?.documents.map(({ path, kind }) => [path, kind])).toEqual([
      ['docs/rooms.md', 'knowledge'], ['.agents/experience/rooms.md', 'memory'], ['.agents/skills/check-room/SKILL.md', 'skill'],
    ]);
    expect(attempt.result?.artifacts.map(({ uri }) => uri)).toContain('web/index.html');
    expect(readFileSync(join(data, 'workspaces', secondTurn.id, attempt.id, 'project', 'web', 'scope.txt'), 'utf8')).toBe('room-beta');
    expect(JSON.stringify(run)).not.toContain('Room memory for room-beta');
    const dispatches = gateway.requests.filter(({ path }) => path === '/codex/v1/responses').map(({ input }) => JSON.stringify(input));
    expect(dispatches.some((input) => input.includes('Room memory for room-beta') && !input.includes('Room memory for room-alpha'))).toBe(true);
    const lastPlan = gateway.requests.findLast(({ model, messages }) => model === 'fixture-planner' && messages?.at(-1)?.content.includes('给第二个房间项目做网页'));
    expect(lastPlan?.messages?.at(-1)?.content).not.toContain('给第一个房间项目做网页');
  }, 40_000);

  it('blocks a ticket with a missing workspace directory before dispatching its agent', async () => {
    await api('/settings', gateway.config, 'PUT');
    const conversation = await send('要求不存在的目录', 'code');
    const turn = await waitForTurn(conversation.id);
    const run = await api<DashboardRun>(`/tasks/${turn.id}`);
    expect(run.task).toMatchObject({ status: 'BLOCKED', statusReason: 'assembly_blocked' });
    expect(run.attempts).toHaveLength(0);
    expect(run.events.find(({ type }) => type === 'ASSEMBLY_BLOCKED')?.payload.detail).toContain('missing');
    expect(gateway.requests.every(({ path }) => path !== '/codex/v1/responses')).toBe(true);
  });
});

describe('code plan correction', () => {
  const prompt = '实现一个网页版的3D抽积木塔的游戏';
  const ticket = {
    id: 'game', kind: 'code', objective: '交付浏览器中可玩的抽积木游戏', dependencies: [],
    acceptance: ['能抽出一块积木并放回塔顶', '倒塔后能重新开始'],
  };
  const valid = { kind: 'plan', goal: prompt, outputTicketId: ticket.id, tickets: [ticket] };
  const overLimit = JSON.stringify({ ...valid, tickets: [{ ...ticket, acceptance: [
    ...ticket.acceptance, '能旋转视角', '能选择积木', '显示当前层数', '能重置视角',
  ] }] });

  it('repairs excess criteria against the rejected draft and the original project', async () => {
    await api('/settings', gateway.config, 'PUT');
    gateway.plannerReplies.push(overLimit, JSON.stringify(valid));
    const history = [{ user: prompt }];
    const project = { id: 'block-tower', paths: [], contextIndex: [] };
    const config = new SettingsStore(join(data, 'settings.json')).read();
    const { plan, correction, usage } = await makePlan(config, 'code', history, AbortSignal.timeout(5000), project);

    expect(plan).toMatchObject({ kind: 'plan', taskSpec: {
      outputTicketId: 'game', tickets: [{ id: 'game', requiredCapabilities: ['code'], acceptance: ticket.acceptance.map((description) => ({ description })) }],
    } });
    expect(usage.totalTokens).toBe(84);
    expect(correction?.reason).toMatch(/tickets\[0\]\.acceptance.*最多 5 条/);
    expect(gateway.requests).toHaveLength(2);
    const initial = gateway.requests[0]!.messages!;
    expect(initial[0]?.content).toContain('"kind":"code"');
    expect(JSON.parse(initial[1]!.content)).toEqual({ mode: 'code', conversation: history, project });
    expect(gateway.requests[1]?.messages).toEqual([
      ...initial, { role: 'assistant', content: overLimit },
      { role: 'user', content: expect.stringContaining(correction!.reason) },
    ]);
  });

  it('reports the remaining field error to the chat after one unsuccessful repair', async () => {
    await api('/settings', gateway.config, 'PUT');
    gateway.plannerReplies.push(overLimit, JSON.stringify({ kind: 'plan', goal: prompt, tickets: [ticket] }));
    const conversation = await send(prompt, 'code');
    const turn = await waitForTurn(conversation.id);
    expect(turn.reply).toMatchObject({ kind: 'error', text: expect.stringMatching(/outputTicketId.*缺少必填字段/) });
    expect(turn.task).toBeFalsy();
    expect(gateway.requests.map(({ model }) => model)).toEqual(['fixture-planner', 'fixture-planner']);
  });

  it('repairs a one-ticket plan when the request explicitly combines research and implementation', async () => {
    await api('/settings', gateway.config, 'PUT');
    const prompt = '调研并实现一个可在本地稳定端口访问的网页版 3D 抽积木塔游戏，完成可试玩交付。';
    const single = JSON.stringify({ kind: 'plan', goal: prompt, outputTicketId: 'game', tickets: [{
      id: 'game', kind: 'code', objective: '调研并实现可试玩的抽积木塔游戏', dependencies: [], acceptance: ['本地浏览器可以试玩'],
    }] });
    const split = JSON.stringify({ kind: 'plan', goal: prompt, outputTicketId: 'game', tickets: [
      { id: 'research', kind: 'write', objective: '产出 3D 抽积木塔的玩法与 Web 技术选型结论', dependencies: [], acceptance: ['形成可交接的玩法和技术方案'] },
      { id: 'game', kind: 'code', objective: '依据调研结论实现游戏并在本地稳定端口提供试玩', dependencies: ['research'], acceptance: ['本地访问地址可试玩并说明启动方式'] },
    ] });
    gateway.plannerReplies.push(single, split);
    const config = new SettingsStore(join(data, 'settings.json')).read();
    const result = await makePlan(config, 'auto', [{ user: prompt }], AbortSignal.timeout(5000));

    expect(result.plan).toMatchObject({ kind: 'plan', taskSpec: {
      outputTicketId: 'game', tickets: [{ id: 'research' }, { id: 'game', dependencies: ['research'] }],
    } });
    expect(result.correction?.reason).toContain('调研或方案阶段和实现阶段');
    expect(gateway.requests).toHaveLength(2);
    expect(gateway.requests[1]?.messages?.at(-1)?.content).toContain('至少拆成两张票');
  });
});

describe('example replay', () => {
  async function runCase(scenario: DemoScenario, variant?: string) {
    const { task } = await api<CreatedRun>('/runs', { scenario, variant });
    const path = `/tasks/${task.id}`;
    const deadline = Date.now() + 10_000;
    let run = await api<DashboardRun>(path);
    while (run.runnerActive && Date.now() < deadline) {
      await delay(40);
      run = await api<DashboardRun>(path);
    }
    expect(run.runnerError).toBeNull();
    expect(run.runnerActive).toBe(false);
    expect(gateway.requests).toHaveLength(0);
    return run;
  }

  function download(run: DashboardRun) {
    return dashboard.app.request(`http://127.0.0.1/api/tasks/${run.task.id}/download`);
  }

  it('retries the actual capacity check and ships only the accepted workshop page', async () => {
    const run = await runCase('workshop');
    expect(run.task).toMatchObject({ status: 'COMPLETED', demo: { scenario: 'workshop', variant: 'weekend' } });
    const steps = replaySteps(run);
    expect(steps[0]?.event.payload.preview).toBe(run.task.request);
    const parallel = steps.find(({ parallelMilestone }) => parallelMilestone === 'overlap')!;
    expect(replayFrame(run, parallel.position).attempts.filter(({ status }) => status === 'RUNNING').map(({ ticketId }) => ticketId))
      .toEqual(['workshop-brief', 'workshop-bookings']);
    const resolved = steps.find(({ event }) => event.type === 'ASSEMBLY_RESOLVED')!;
    expect(steps.find(({ event }) => event.type === 'ASSEMBLY_STARTED')).toMatchObject({ from: 'controller', stage: 'assembler' });
    expect(resolved).toMatchObject({ from: 'assembler', stage: 'controller' });
    expect(replayFrame(run, resolved.position).attempts).toHaveLength(0);
    const ticket = run.tickets.find(({ id }) => id === 'workshop-page');
    const attempts = run.attempts.filter(({ ticketId }) => ticketId === ticket?.id);
    expect(attempts.map(({ result, profile }) => [result?.evidence[0]?.passed, profile.mockAssembly?.agent.name]))
      .toEqual([[false, 'Codex'], [true, 'Claude Code']]);
    const retry = steps.find(({ event }) => event.type === 'RETRY_REQUESTED')!;
    expect(replayFrame(run, retry.position).tickets.get('workshop-page')).toEqual({ status: 'READY', reason: 'retry_requested' });
    expect(attempts[0]?.result?.summary).toContain('页面显示 -2 席');
    const sources = attempts.map((attempt) => assemblySources(ticket, attempt));
    for (const resource of ['tools', 'mcp', 'skills'] as const) {
      expect(sources[0]?.get(resource)?.length).toBeGreaterThan(0);
      expect(sources[1]?.get(resource)).toEqual(sources[0]?.get(resource));
    }
    expect(steps.some((step) => resourceAccess(step)?.resource === 'tools' && resourceAccess(step)?.access === 'write')).toBe(true);
    const release = steps.find(({ event, ticketId }) => event.type === 'ATTEMPT_STARTED' && ticketId === 'workshop-release');
    expect(release?.event.payload.handoffs).toContainEqual({ ticketId: 'workshop-page', attemptId: attempts[1]?.id });
    const response = await download(run);
    expect(response.headers.get('content-type')).toBe('application/zip');
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(['acceptance.md', 'booking-cases.json', 'design.md', 'index.html']);
    expect(strFromU8(files['index.html']!).match(/<li data-remaining="(-?\d+)"/g)).toEqual(['<li data-remaining="3"', '<li data-remaining="0"', '<li data-remaining="0"']);
    expect(strFromU8(files['acceptance.md']!)).toContain('| 旧物装订 | 0 | 0 |');
  });

  it('replays overlapping research executors in stable slots, then joins both accepted sources', async () => {
    const run = await runCase('research', 'full');
    expect(run.task.status).toBe('COMPLETED');
    const steps = replaySteps(run);
    const overlap = steps.find(({ parallelMilestone }) => parallelMilestone === 'overlap')!;
    const both = replayFrame(run, overlap.position);
    expect(executorFrames(both.attempts, overlap, false).map(({ number, slot, attempt }) => [number, slot, attempt.ticketId, attempt.status]))
      .toEqual([[2, 1, 'research-sqlite', 'RUNNING'], [3, 2, 'research-postgres', 'RUNNING']]);
    expect(both.tickets.get('research-compare')).toMatchObject({ status: 'BLOCKED', reason: 'dependencies_pending' });
    const firstDone = steps.find(({ ticketId, event }) => ticketId === 'research-sqlite' && event.type === 'VERIFICATION_PASSED')!;
    const one = replayFrame(run, firstDone.position);
    expect(executorFrames(one.attempts, firstDone, false)).toMatchObject([{ slot: 2, number: 3, attempt: { status: 'RUNNING' } }]);
    expect(one.tickets.get('research-compare')?.status).toBe('BLOCKED');
    const merge = steps.find(({ parallelMilestone }) => parallelMilestone === 'join')!;
    expect(merge).toMatchObject({ ticketId: 'research-compare', event: { type: 'ATTEMPT_STARTED' } });
    const branches = ['research-sqlite', 'research-postgres'];
    for (const id of branches) {
      const pass = steps.find(({ ticketId, event }) => ticketId === id && event.type === 'VERIFICATION_PASSED')!;
      expect(merge.position).toBeGreaterThan(pass.position);
      expect(steps.some((step) => step.ticketId === id && resourceAccess(step)?.access === 'read')).toBe(true);
    }
    expect(merge.event.payload.handoffs).toMatchObject(branches.map((ticketId) => ({ ticketId })));
    const response = await download(run);
    expect(response.headers.get('content-type')).toContain('text/markdown');
    const text = await response.text();
    expect(text).toContain('仍待实测');
    expect(new Set(text.match(/https:\/\/[^)]+/g)).size).toBe(4);
  });

  it('stops the same research plan at its actual dispatch budget', async () => {
    const run = await runCase('research', 'limited');
    expect(run.task).toMatchObject({ status: 'FAILED', statusReason: 'attempt_budget_exhausted' });
    expect(run.attempts.map(({ ticketId }) => ticketId).sort()).toEqual(['research-brief', 'research-postgres', 'research-sqlite']);
    expect(run.tickets.find(({ id }) => id === 'research-compare')?.status).toBe('READY');
    expect((await download(run)).status).toBe(404);
  });

  it('holds the invoice batch for a missing receipt and reconciles a complete batch', async () => {
    const held = await runCase('invoices', 'partial');
    expect(held.task).toMatchObject({ status: 'BLOCKED', statusReason: 'verification_unknown' });
    const match = held.attempts.find(({ ticketId }) => ticketId === 'invoice-match');
    expect(match?.result?.unresolvedIssues[0]).toContain('480.00 元待核实');
    expect(held.events.find(({ type }) => type === 'VERIFICATION_UNKNOWN')?.payload.reasons).toEqual(['missing_evidence:invoice-match']);
    expect(held.attempts.some(({ ticketId }) => ticketId === 'invoice-statement')).toBe(false);
    expect((await download(held)).status).toBe(404);
    const approved = await runCase('invoices', 'complete');
    expect(approved.task.status).toBe('COMPLETED');
    expect(approved.task.id).not.toBe(held.task.id);
    const statement = await (await download(approved)).text();
    expect(statement).toContain('GR-52');
    expect(statement).toContain('1480.00 元');
    expect((await api<DashboardRun>(`/tasks/${held.task.id}`)).task.status).toBe('BLOCKED');
  });

  it('validates the input variant against the selected scenario', async () => {
    await expect(api('/runs', { scenario: 'research', variant: 'complete' })).rejects.toThrow('HTTP 400');
    await expect(api('/runs', { scenario: 'unknown' })).rejects.toThrow('HTTP 400');
  });

  it('keeps a spare executor slot as the first instance appears on the desktop canvas', () => {
    const slots = executorSlots(WIDE_LAYOUT, 1);
    expect(slots).toEqual(executorSlots(WIDE_LAYOUT, 0));
    expect(slots).toEqual(executorSlots(WIDE_LAYOUT, 2));
    expect(slots).toHaveLength(2);
    expect(slots[0]?.width).toBeLessThan(WIDE_LAYOUT.execution.width / 2);
  });
});
