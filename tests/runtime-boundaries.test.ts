import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Controller } from '../src/core/controller.ts';
import { MockExecutor } from '../src/adapters/mock.ts';
import { RuleDecisionEngine } from '../src/decision/rule.ts';
import { EvidenceVerifier } from '../src/verification/evidence.ts';
import { SqliteStore } from '../src/store/sqlite.ts';
import type { TaskSpecInput } from '../src/core/types.ts';
import { ResourceStore } from '../src/server/resources.ts';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function task(): TaskSpecInput {
  return {
    id: 'surface-task', goal: '验证上下文表面', channelId: 'channel-demo',
    project: { id: 'project-demo', revision: 'a'.repeat(64) },
    tickets: [{ id: 'work', objective: '完成工作', dependencies: [], acceptance: [{ id: 'done', description: '结果通过检查' }] }],
  };
}

describe('Bottega-inspired runtime boundaries', () => {
  it('records event actor/source and a compact execution context surface', async () => {
    const root = mkdtempSync(join(tmpdir(), 'runmeld-boundary-test-'));
    roots.push(root);
    const store = new SqliteStore(join(root, 'state.db'));
    try {
      const executor = new MockExecutor();
      const controller = new Controller(store, executor, new RuleDecisionEngine(), new EvidenceVerifier());
      const created = controller.create(task(), { source: 'conversation', input: '完成工作', receivedAt: new Date().toISOString(), startedAt: new Date().toISOString(), model: 'planner-fixture' });
      const snapshot = await controller.run(created.id);
      const input = snapshot.events.find(({ type }) => type === 'INPUT_RECEIVED');
      const planning = snapshot.events.find(({ type }) => type === 'PLANNING_STARTED');
      const activity = snapshot.events.find(({ type }) => type === 'ATTEMPT_REPORTED');
      expect(input).toMatchObject({ actor: 'user', source: 'conversation' });
      expect(planning).toMatchObject({ actor: 'planner', source: 'planner-fixture' });
      expect(activity).toMatchObject({ actor: 'executor', source: 'executor' });
      expect(executor.runs[0]?.assembly?.surface).toMatchObject({
        version: 1,
        task: { id: created.id, channelId: 'channel-demo', projectId: 'project-demo' },
        ticket: { id: 'work', status: 'READY', acceptance: ['结果通过检查'] },
        handoffs: [],
      });
    } finally {
      store.close();
    }
  });

  it('replaces resource registry snapshots atomically', () => {
    const root = mkdtempSync(join(tmpdir(), 'runmeld-resource-test-'));
    roots.push(root);
    const path = join(root, 'nested', 'resources.json');
    const resources = new ResourceStore(path);
    const entry = resources.add('memory', { name: '运行记忆', description: '用于原子写入测试', locator: 'data/memory/run.md', enabled: true });
    expect(resources.read().entries.memory).toMatchObject([{ id: entry.id }]);
    expect(readFileSync(path, 'utf8')).toContain(entry.id);
    expect(readdirSync(join(root, 'nested')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    resources.close();
  });
});
