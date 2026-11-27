import { setTimeout } from 'node:timers/promises';
import type { AgentActivity, ExecutionSpec, Executor } from '../core/ports.ts';
import { DEFAULT_MOCK_TOKENS } from '../core/types.ts';
import type { AttemptResultInput } from '../core/types.ts';

export interface MockExecutorOptions {
  onRun?: (spec: ExecutionSpec, signal: AbortSignal) => void | Promise<void>;
  runFixture?: Executor['run'];
}

export class MockExecutor implements Executor {
  readonly runs: ExecutionSpec[] = [];
  readonly cancelled: string[] = [];
  readonly #onRun: MockExecutorOptions['onRun'];
  readonly #runFixture: MockExecutorOptions['runFixture'];

  constructor(options: MockExecutorOptions = {}) {
    this.#onRun = options.onRun;
    this.#runFixture = options.runFixture;
  }

  async run(spec: ExecutionSpec, signal: AbortSignal, record?: (activity: AgentActivity) => void): Promise<AttemptResultInput> {
    signal.throwIfAborted();
    this.runs.push(spec);
    await this.#onRun?.(spec, signal);
    signal.throwIfAborted();

    const script = spec.ticket.mock;
    if (script?.delayMs) await setTimeout(script.delayMs, undefined, { signal });
    if (script?.fixture) {
      if (!this.#runFixture) throw new Error('This executor has no scenario fixtures.');
      return this.#runFixture(spec, signal, record);
    }
    const outcomes = script?.outcomes ?? ['success'];
    const outcome = outcomes[Math.min(spec.attemptNo - 1, outcomes.length - 1)] ?? 'success';
    if (outcome === 'success') {
      for (const resource of script?.resources?.writes ?? []) {
        record?.({ kind: 'resource', resource, access: 'write', simulated: true, summary: '模拟资源回写' });
      }
    }
    const base = {
      artifacts: [{ kind: 'mock', uri: `mock://${spec.taskId}/${spec.ticket.id}/${spec.attemptId}` }],
      usage: { totalTokens: script?.tokensPerAttempt ?? DEFAULT_MOCK_TOKENS, estimated: true },
    };
    const criteria = spec.ticket.acceptance;

    switch (outcome) {
      case 'success':
        return {
          ...base,
          status: 'succeeded',
          summary: `mock: completed ${spec.ticket.id}`,
          evidence: criteria.map((criterion) => ({ criterionId: criterion.id, passed: true, detail: 'mock check' })),
        };
      case 'partial-evidence':
        return {
          ...base,
          status: 'succeeded',
          summary: `mock: claims ${spec.ticket.id} is done with partial evidence`,
          evidence: criteria.slice(0, 1).map((criterion) => ({ criterionId: criterion.id, passed: true })),
        };
      case 'no-evidence':
        return {
          ...base,
          status: 'succeeded',
          summary: `mock: claims ${spec.ticket.id} is done without evidence`,
          evidence: [],
        };
      case 'failure':
        return {
          ...base,
          status: 'failed',
          summary: `mock: failed ${spec.ticket.id}`,
          errorCode: 'mock_failure',
        };
    }
  }

  async cancel(attemptId: string): Promise<void> {
    this.cancelled.push(attemptId);
  }
}
