import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { MockExecutor } from '../src/adapters/mock.ts';
import { Controller } from '../src/core/controller.ts';
import { LeaseBusyError, LeaseLostError, SpecError } from '../src/core/errors.ts';
import type { DecisionEngine, Verifier } from '../src/core/ports.ts';
import type { TaskSpecInput } from '../src/core/types.ts';
import { RuleDecisionEngine } from '../src/decision/rule.ts';
import { SqliteStore } from '../src/store/sqlite.ts';
import { EvidenceVerifier } from '../src/verification/evidence.ts';
import { assemblySources, dispatchedDependencies, executorFrames, replayFrame, replaySteps, resourceAccess } from '../web/src/replay.ts';

const stores: SqliteStore[] = [];
const files: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const path of files.splice(0)) {
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
  }
});

function openStore(path = ':memory:'): SqliteStore {
  const store = new SqliteStore(path);
  stores.push(store);
  return store;
}

function freshDatabase(): string {
  const path = join(tmpdir(), `runmeld-test-${randomUUID()}.db`);
  files.push(path);
  return path;
}

function setup({ store = openStore(), executor = new MockExecutor(), decision = new RuleDecisionEngine(),
  verifier = new EvidenceVerifier(), now = Date.now, decisionTimeoutMs = 1500 }: {
  store?: SqliteStore;
  executor?: MockExecutor;
  decision?: DecisionEngine;
  verifier?: Verifier;
  now?: () => number;
  decisionTimeoutMs?: number;
} = {}) {
  const controller = new Controller(store, executor, decision, verifier, { now, heartbeatMs: 10, decisionTimeoutMs });
  return { controller, store, executor };
}

function ticket(id: string, dependencies: string[] = []): TaskSpecInput['tickets'][number] {
  return { id, objective: `Deliver ${id}`, dependencies, acceptance: [{ id: 'checked', description: 'Output passes checks' }] };
}

function task(tickets = [ticket('work')]): TaskSpecInput {
  return { id: 'sample', goal: 'Validate the execution loop', tickets };
}

function readTicket(id: string): TaskSpecInput['tickets'][number] {
  return { ...ticket(id), mock: { parallelReadOnly: true } };
}

function pausedExecutor(expectedStarts = 1) {
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let starts = 0;
  const executor = new MockExecutor({ onRun: () => {
    if (++starts === expectedStarts) entered.resolve();
    return resume.promise;
  } });
  return { executor, entered: entered.promise, resume: resume.resolve };
}

describe('mock workflow', () => {
  it('runs dependencies serially and supplies handoffs only from completed dependencies', async () => {
    const { controller, executor } = setup();
    const { id } = controller.create(task([ticket('verify', ['prepare', 'build']), ticket('build', ['prepare']), ticket('prepare')]));
    const snapshot = await controller.run(id);

    expect(snapshot.task.status).toBe('COMPLETED');
    expect(executor.runs.map((run) => run.ticket.id)).toEqual(['prepare', 'build', 'verify']);
    expect(executor.runs.map((run) => run.context.handoffs.map(({ ticketId }) => ticketId)))
      .toEqual([[], ['prepare'], ['prepare', 'build']]);
    expect(new Set(executor.runs.map(({ sessionId }) => sessionId)).size).toBe(3);
    expect(snapshot.effects.every(({ status }) => status === 'SETTLED')).toBe(true);
    expect(snapshot.events.at(-1)?.type).toBe('TASK_COMPLETED');
    expect(snapshot.artifacts).toHaveLength(3);

    const dispatch = replaySteps(snapshot).find(({ event, ticketId }) => event.type === 'ATTEMPT_STARTED' && ticketId === 'verify')!;
    expect(dispatch.stage).toBe('executor');
    expect(dispatch.from).toBeUndefined();
    expect(dispatch.event.payload.handoffs).toEqual(executor.runs[2]?.context.handoffs.map(({ ticketId, attemptId }) => ({ ticketId, attemptId })));
    const delivery = snapshot.tickets.find(({ id }) => id === 'verify');
    expect(dispatchedDependencies(dispatch, delivery)).toEqual(['prepare', 'build']);
    expect(dispatchedDependencies({ ...dispatch, event: { ...dispatch.event, payload: {} } }, delivery)).toEqual(['prepare', 'build']);
    const frame = replayFrame(snapshot, dispatch.position);
    expect(frame.tickets.get('verify')?.status).toBe('RUNNING');
    expect(frame.tickets.get('prepare')?.status).toBe('COMPLETED');
    expect(frame.attempts.find(({ ticketId }) => ticketId === 'verify')?.result).toBeNull();

    const transitions = replaySteps(snapshot).filter(({ position, ticketId }) => position > dispatch.position && ticketId === 'verify');
    expect(transitions).toMatchObject([
      { from: 'executor', stage: 'controller', controllerStatus: '登记回报', event: { type: 'ATTEMPT_REPORTED' } },
      { stage: 'controller', controllerStatus: '程序验收中', event: { type: 'VERIFICATION_STARTED' } },
      { from: 'controller', stage: 'context', controllerStatus: '验收通过', event: { type: 'VERIFICATION_PASSED' } },
    ]);
    expect(transitions[1]?.from).toBeUndefined();
  });

  it('uses a fresh session and the next eligible profile for a bounded retry', async () => {
    const { controller, executor } = setup();
    const { id } = controller.create(task([{ ...ticket('work'), mock: { outcomes: ['failure', 'success'] } }]));
    const snapshot = await controller.run(id);

    expect(snapshot.task.status).toBe('COMPLETED');
    expect(snapshot.attempts.map(({ status, profile }) => [status, profile.id]))
      .toEqual([['FAILED', 'cheap'], ['SUCCEEDED', 'standard']]);
    expect(executor.runs[0]?.sessionId).not.toBe(executor.runs[1]?.sessionId);
    expect(snapshot.events.filter(({ type }) => type === 'RETRY_REQUESTED')).toHaveLength(1);

    const steps = replaySteps(snapshot);
    const retry = steps.find(({ event }) => event.type === 'RETRY_REQUESTED')!;
    expect(retry).toMatchObject({ from: 'controller', stage: 'context', controllerStatus: '安排重试', ticketId: 'work' });
    const waiting = replayFrame(snapshot, retry.position);
    expect(waiting.tickets.get('work')).toEqual({ status: 'READY', reason: 'retry_requested' });
    expect(waiting.attempts.map(({ status }) => status)).toEqual(['FAILED']);
    const reassigned = steps.find(({ position, event }) => position > retry.position && event.type === 'ATTEMPT_ASSIGNED')!;
    expect(reassigned).toMatchObject({ from: 'controller', stage: 'executor', ticketId: 'work' });
    const reassembled = replayFrame(snapshot, reassigned.position);
    expect(reassembled.attempts.map(({ profile, status }) => [profile.id, status]))
      .toEqual([['cheap', 'FAILED'], ['standard', 'ASSIGNED']]);
    expect(executorFrames(reassembled.attempts, reassigned, true).map(({ number, phase }) => [number, phase])).toEqual([[2, 'assemble']]);
    const report = steps.find(({ event, position }) => position > reassigned.position && event.type === 'ATTEMPT_REPORTED')!;
    const reported = replayFrame(snapshot, report.position).attempts;
    expect(executorFrames(reported, report, true).map(({ number, phase }) => [number, phase])).toEqual([[2, 'retire']]);
    expect(executorFrames(reported, report, false)).toEqual([]);
  });

  it('stops when a ticket exhausts its retry limit', async () => {
    const { controller } = setup();
    const { id } = controller.create(task([{ ...ticket('work'), mock: { outcomes: ['failure'] } }, ticket('dependent', ['work'])]));
    const snapshot = await controller.run(id);

    expect(snapshot.task).toMatchObject({ status: 'FAILED', statusReason: 'ticket_failed:work' });
    expect(snapshot.attempts.map(({ ticketId, status }) => [ticketId, status])).toEqual([['work', 'FAILED'], ['work', 'FAILED']]);
    expect((await controller.run(id)).attempts).toHaveLength(2);
  });

  it('replays simulated resource selections and writes for the numbered instance', async () => {
    const { controller } = setup();
    const { id } = controller.create(task([{
      ...ticket('work'), mock: { outcomes: ['success'], resources: { reads: ['models', 'tools', 'agents'], writes: ['tools', 'memory'] } },
    }]));
    const snapshot = await controller.run(id);
    const steps = replaySteps(snapshot);
    expect(assemblySources(snapshot.tickets[0], snapshot.attempts[0]!)).toEqual(new Map([
      ['models', []], ['tools', []], ['agents', []],
    ]));
    const updates = steps.filter((step) => resourceAccess(step));
    expect(updates.map(resourceAccess)).toEqual([
      { resource: 'tools', access: 'write', simulated: true },
      { resource: 'memory', access: 'write', simulated: true },
    ]);
    for (const update of updates) {
      expect(executorFrames(replayFrame(snapshot, update.position).attempts, update, false)).toMatchObject([{ number: 1, phase: 'live' }]);
    }
  });

  it('rejects claimed success with incomplete evidence', async () => {
    const { controller, executor } = setup();
    const { id } = controller.create(task([
      {
        ...ticket('output'), maxAttempts: 1, mock: { outcomes: ['partial-evidence'] },
        acceptance: [{ id: 'first', description: 'First check' }, { id: 'second', description: 'Second check' }],
      },
      ticket('dependent', ['output']),
    ]));
    const snapshot = await controller.run(id);

    expect(snapshot.attempts[0]?.status).toBe('SUCCEEDED');
    expect(snapshot.task.status).toBe('FAILED');
    expect(executor.runs.map(({ ticket: spec }) => spec.id)).toEqual(['output']);
    expect(snapshot.events.find(({ type }) => type === 'VERIFICATION_FAILED')?.payload.reasons).toEqual(['missing_evidence:second']);
  });

  it('blocks when verification cannot establish an outcome', async () => {
    const { controller } = setup({ verifier: { async verify() { throw new Error('evidence unavailable'); } } });
    const { id } = controller.create(task());
    const snapshot = await controller.run(id);

    expect(snapshot.task).toMatchObject({ status: 'BLOCKED', statusReason: 'verification_unknown' });
    expect(snapshot.events.some(({ type }) => type === 'VERIFICATION_UNKNOWN')).toBe(true);
    expect((await controller.run(id)).attempts).toHaveLength(1);
  });
});

describe('scheduling constraints', () => {
  it('runs two shared reads, reuses only the released slot, and waits before exclusive work', async () => {
    const gates = ['first', 'second', 'third'].map((id) => ({ id, entered: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() }));
    const executor = new MockExecutor({ onRun: (spec) => {
      const gate = gates.find(({ id }) => id === spec.ticket.id);
      gate?.entered.resolve();
      return gate?.finish.promise;
    } });
    const { controller, store } = setup({ executor });
    const { id } = controller.create(task([readTicket('first'), ticket('writer'), readTicket('second'), readTicket('third')]));
    const running = controller.run(id);
    try {
      await gates[1]!.entered.promise;
      expect(executor.runs.map(({ ticket }) => ticket.id)).toEqual(['first', 'second']);
      gates[1]!.finish.resolve();
      await gates[2]!.entered.promise;
      expect(store.read(id).attempts.map(({ ticketId, slot, status }) => [ticketId, slot, status])).toEqual([
        ['first', 1, 'RUNNING'], ['second', 2, 'SUCCEEDED'], ['third', 2, 'RUNNING'],
      ]);
    } finally {
      for (const gate of gates) gate.finish.resolve();
      await running;
    }
    const result = store.inspect(id);
    const startWriter = result.events.find(({ type, ticketId }) => type === 'ATTEMPT_STARTED' && ticketId === 'writer')!;
    const reads = result.events.filter(({ type, ticketId }) => type === 'ATTEMPT_REPORTED' && ticketId !== 'writer');
    expect(startWriter.seq).toBeGreaterThan(Math.max(...reads.map(({ seq }) => seq)));
    expect(result.task.status).toBe('COMPLETED');
  });

  it('counts the in-flight token reservation before starting another independent read', async () => {
    const { controller } = setup();
    const { id } = controller.create({ ...task(['first', 'second'].map((key) => ({
      ...readTicket(key), mock: { parallelReadOnly: true, delayMs: 20, tokensPerAttempt: 300 },
    }))), budget: { maxAttempts: 3, maxTokens: 500 } });
    const run = await controller.run(id);
    expect(run.task.statusReason).toBe('token_budget_exhausted');
    expect(run.attempts.map(({ ticketId }) => ticketId)).toEqual(['first']);
  });

  it('settles the sibling read without dispatching the join when one branch fails acceptance', async () => {
    const { controller } = setup();
    const { id } = controller.create(task([
      { ...readTicket('first'), maxAttempts: 1, mock: { parallelReadOnly: true, outcomes: ['no-evidence'], delayMs: 20 } },
      { ...readTicket('second'), mock: { parallelReadOnly: true, delayMs: 50 } },
      ticket('join', ['first', 'second']),
    ]));
    const run = await controller.run(id);
    expect(run.task.statusReason).toBe('ticket_failed:first');
    expect(run.tickets.map(({ status }) => status)).toEqual(['FAILED', 'COMPLETED', 'BLOCKED']);
    expect(run.attempts.map(({ ticketId }) => ticketId)).toEqual(['first', 'second']);
    expect(run.effects.every(({ status }) => status === 'SETTLED')).toBe(true);
  });

  it.each([
    { budget: { maxAttempts: 1 }, reason: 'attempt_budget_exhausted' },
    { budget: { maxAttempts: 2, maxTokens: 1000 }, reason: 'token_budget_exhausted' },
  ])('stops new dispatches on $reason', async ({ budget, reason }) => {
    const { controller, executor } = setup();
    const { id } = controller.create({ ...task([ticket('first'), ticket('second', ['first'])]), budget });
    const snapshot = await controller.run(id);

    expect(snapshot.task).toMatchObject({ status: 'FAILED', statusReason: reason });
    expect(executor.runs).toHaveLength(1);
  });

  it('blocks a ticket when no profile has the required capabilities', async () => {
    const { controller, executor } = setup();
    const { id } = controller.create(task([{ ...ticket('work'), profiles: ['cheap'], requiredCapabilities: ['review'] }]));
    const snapshot = await controller.run(id);

    expect(snapshot.task.status).toBe('BLOCKED');
    expect(snapshot.tickets[0]?.statusReason).toBe('no_eligible_profile');
    expect(executor.runs).toHaveLength(0);
  });

  it.each(['illegal_candidate', 'low_confidence', 'decision_timeout'] as const)('falls back on %s', async (reason) => {
    const decision: DecisionEngine = {
      async decide(input) {
        if (reason === 'decision_timeout') return new Promise(() => {});
        return {
          candidateId: reason === 'illegal_candidate' ? 'not-a-candidate' : input.candidates[0]!.id,
          engine: 'test', engineVersion: '1', confidence: reason === 'low_confidence' ? 0.1 : 1,
        };
      },
    };
    const { controller } = setup({ decision, decisionTimeoutMs: 20 });
    const { id } = controller.create(task());
    const snapshot = await controller.run(id);

    expect(snapshot.task.status).toBe('COMPLETED');
    expect(snapshot.decisions[0]).toMatchObject({ outcome: 'fallback', reason, approvedCandidateId: 'work:1:cheap' });
  });

  it('rejects cycles, missing dependencies and ambiguous inputs before persisting a task', () => {
    const { controller, store } = setup();
    expect(() => controller.create(task([ticket('first', ['second']), ticket('second', ['first'])]))).toThrow(/dependency cycle/);
    expect(() => controller.create(task([ticket('first', ['missing'])]))).toThrow(/unknown ticket/);
    expect(() => controller.create(task([ticket('first'), ticket('first')]))).toThrow(/duplicate/);
    expect(() => controller.create({ ...task(), goal: ' ' })).toThrow(SpecError);
    expect(() => controller.create({ ...task(), budget: { maxAttemps: 1 } })).toThrow(SpecError);
    expect(() => controller.create(task([{ ...ticket('write'), mock: { parallelReadOnly: true, resources: { reads: [], writes: ['workspace'] } } }]))).toThrow(SpecError);
    expect(store.list()).toEqual([]);
  });
});

describe('cancellation and report idempotence', () => {
  it('pauses at a safe boundary, stores a checkpoint, and resumes without replaying a settled attempt', async () => {
    const pause = pausedExecutor();
    const { controller, store } = setup({ executor: pause.executor });
    const { id } = controller.create(task());
    const running = controller.run(id);
    try {
      await pause.entered;
      expect(controller.pause(id).task.status).toBe('PAUSE_REQUESTED');
      pause.resume();
      const paused = await running;
      expect(paused.task.status).toBe('PAUSED');
      expect(paused.pauseCheckpoint?.reason).toBe('user_requested');
      expect(paused.events.some(({ type }) => type === 'CHECKPOINT_CREATED')).toBe(true);
      const before = paused.attempts.length;
      controller.resume(id);
      const resumed = await controller.run(id);
      expect(resumed.task.status).toBe('COMPLETED');
      expect(resumed.attempts.length).toBe(before + 1);
      expect(store.hasActiveRunner(id)).toBe(false);
    } finally {
      pause.resume();
      await running;
    }
  });

  it('waits for a HumanAssignment when the ticket requires review', async () => {
    const { controller } = setup();
    const { id } = controller.create(task([{ ...ticket('work'), interventionPolicy: 'human_required' }]));
    const waiting = await controller.run(id);
    expect(waiting.task.status).toBe('WAITING_REVIEW');
    const assignment = waiting.humanAssignments[0];
    expect(assignment).toMatchObject({ status: 'PENDING', ticketId: 'work', kind: 'review' });
    controller.review(id, assignment!.id, 'approve', '确认通过');
    const completed = await controller.run(id);
    expect(completed.task.status).toBe('COMPLETED');
    expect(completed.humanAssignments[0]?.status).toBe('ANSWERED');
  });

  it('routes uncertain verification to a human input assignment before retrying verification', async () => {
    let checks = 0;
    const { controller } = setup({ verifier: { async verify() {
      checks += 1;
      return checks === 1 ? { outcome: 'unknown', reasons: ['needs_context'] } : { outcome: 'passed', reasons: [] };
    } } });
    const { id } = controller.create(task([{ ...ticket('work'), interventionPolicy: 'human_on_uncertainty' }]));
    const waiting = await controller.run(id);
    const assignment = waiting.humanAssignments[0];
    expect(waiting.task.status).toBe('WAITING_INPUT');
    expect(assignment).toMatchObject({ kind: 'input', status: 'PENDING' });
    controller.respondInput(id, assignment!.id, '验收所需的补充信息');
    const completed = await controller.run(id);
    expect(completed.task.status).toBe('COMPLETED');
    expect(completed.humanAssignments[0]?.response).toContain('补充信息');
  });

  it('cancels every in-flight read and records the confirmation per executor', async () => {
    const { executor, entered, resume } = pausedExecutor(2);
    const { controller } = setup({ executor });
    const { id } = controller.create(task([readTicket('first'), readTicket('second'), ticket('join', ['first', 'second'])]));
    const running = controller.run(id);
    try {
      await entered;
      expect(controller.cancel(id).cancelRequested).toBe(true);
      const snapshot = await running;
      expect(snapshot.task.status).toBe('CANCELLED');
      expect(snapshot.attempts.map(({ status }) => status)).toEqual(['CANCELLED', 'CANCELLED']);
      expect(new Set(executor.cancelled)).toEqual(new Set(snapshot.attempts.map(({ id }) => id)));
      expect(snapshot.events.filter(({ type }) => type === 'CANCEL_PROPAGATED').map(({ ticketId }) => ticketId)).toEqual(['first', 'second']);
      expect(snapshot.effects.every(({ status }) => status === 'SETTLED')).toBe(true);
    } finally {
      resume();
      await running;
    }
  });

  it('propagates cancellation from a second database connection', async () => {
    const path = freshDatabase();
    const pause = pausedExecutor();
    const { controller } = setup({ store: openStore(path), executor: pause.executor });
    const operator = setup({ store: openStore(path) }).controller;
    const { id } = controller.create(task());
    const running = controller.run(id);
    try {
      await pause.entered;
      expect(operator.cancel(id).cancelRequested).toBe(true);
      const snapshot = await running;

      expect(snapshot.task.status).toBe('CANCELLED');
      expect(snapshot.attempts[0]?.status).toBe('CANCELLED');
      expect(pause.executor.cancelled).toEqual([snapshot.attempts[0]?.id]);
      const confirmation = replaySteps(snapshot).find(({ event }) => event.type === 'CANCEL_PROPAGATED')!;
      expect(confirmation).toMatchObject({ from: 'executor', stage: 'controller', ticketId: 'work' });
      expect(replayFrame(snapshot, confirmation.position).tickets.get('work')).toEqual({ status: 'CANCELLED', reason: 'cancel_requested' });
    } finally {
      pause.resume();
      await running;
    }
  });

  it('stops an active attempt when the deadline expires', async () => {
    let clock = Date.UTC(2025, 0, 1);
    const pause = pausedExecutor();
    const { controller } = setup({ executor: pause.executor, now: () => clock });
    const { id } = controller.create({ ...task(), deadline: new Date(clock + 1000).toISOString() });
    const running = controller.run(id);
    try {
      await pause.entered;
      clock += 1500;
      const snapshot = await running;

      expect(snapshot.task).toMatchObject({ status: 'FAILED', statusReason: 'deadline_exceeded' });
      expect(snapshot.attempts[0]?.status).toBe('CANCELLED');
      expect(pause.executor.cancelled).toHaveLength(1);
    } finally {
      pause.resume();
      await running;
    }
  });

  it('accepts a report once and rejects a stale lease without consuming the report ID', async () => {
    const pause = pausedExecutor();
    const { controller, store } = setup({ executor: pause.executor });
    const { id } = controller.create(task());
    const running = controller.run(id);
    try {
      await pause.entered;
      const attempt = store.read(id).attempts[0]!;
      const report = {
        eventId: 'report-1', attemptId: attempt.id, leaseToken: attempt.leaseToken,
        result: {
          status: 'succeeded', summary: 'Fixture result', artifacts: [{ kind: 'test', uri: 'mock://artifact' }],
          evidence: [{ criterionId: 'checked', passed: true }],
        },
      };
      expect(controller.report(id, { ...report, leaseToken: 'stale' })).toBe(false);
      expect(controller.report(id, report)).toBe(true);
      expect(controller.report(id, report)).toBe(false);
      pause.resume();
      const snapshot = await running;

      expect(snapshot.task.status).toBe('COMPLETED');
      expect(snapshot.attempts).toHaveLength(1);
      expect(snapshot.artifacts).toHaveLength(1);
      expect(snapshot.events.filter(({ type }) => type === 'ATTEMPT_REPORTED')).toHaveLength(1);
      expect(snapshot.events.filter(({ type }) => type === 'REPORT_IGNORED').map(({ payload }) => payload.reason))
        .toEqual(['stale_lease', 'duplicate_event', 'inactive_attempt']);
    } finally {
      pause.resume();
      await running;
    }
  });
});

describe('recovery', () => {
  it.each([
    { event: 'ATTEMPT_STARTED', ticketStatus: 'RUNNING', effectStatus: 'PENDING', startedBeforeRestart: 0 },
    { event: 'VERIFICATION_PASSED', ticketStatus: 'VERIFYING', effectStatus: 'SETTLED', startedBeforeRestart: 1 },
  ])('recovers a stopped runner at $event without replaying completed work', async ({ event, ticketStatus, effectStatus, startedBeforeRestart }) => {
    const path = freshDatabase();
    const first = setup({ store: openStore(path) });
    const { id } = first.controller.create(task());
    const faults = new DatabaseSync(path);
    try {
      faults.exec(`CREATE TRIGGER test_interrupt BEFORE INSERT ON events WHEN NEW.type = '${event}'
        BEGIN SELECT RAISE(ABORT, 'test interruption'); END;`);
      await expect(first.controller.run(id)).rejects.toThrow('test interruption');
      const before = first.store.inspect(id);
      expect(before.tickets[0]?.status).toBe(ticketStatus);
      expect(before.effects[0]?.status).toBe(effectStatus);
      expect(before.events.some(({ type }) => type === event)).toBe(false);
      expect(first.executor.runs).toHaveLength(startedBeforeRestart);

      faults.exec('DROP TRIGGER test_interrupt');
      const second = setup({ store: openStore(path) });
      const resumed = await second.controller.run(id);

      expect(resumed.task.status).toBe('COMPLETED');
      expect(resumed.attempts.map(({ id: attemptId }) => attemptId)).toEqual([before.attempts[0]?.id]);
      expect(second.executor.runs).toHaveLength(1 - startedBeforeRestart);
      expect(resumed.events.filter(({ type }) => type === 'ATTEMPT_RECOVERED')).toHaveLength(1 - startedBeforeRestart);
    } finally {
      faults.close();
    }
  });

  it.each([1, 2])('fences another runner and blocks all %i unconfirmed executions after lease expiry', async (count) => {
    const path = freshDatabase();
    let clock = Date.UTC(2025, 0, 1);
    const now = () => clock;
    const pause = pausedExecutor(count);
    const first = setup({ store: openStore(path), executor: pause.executor, now });
    const second = setup({ store: openStore(path), now });
    const { id } = first.controller.create(task(count === 1 ? [ticket('work')] : [readTicket('first'), readTicket('second')]));
    const running = first.controller.run(id).catch((error: unknown) => error);
    try {
      await pause.entered;
      await expect(second.controller.run(id)).rejects.toBeInstanceOf(LeaseBusyError);
      clock += 6000;
      const recovered = await second.controller.run(id);

      expect(recovered.task).toMatchObject({ status: 'BLOCKED', statusReason: 'execution_unconfirmed' });
      expect(recovered.attempts).toHaveLength(count);
      expect(recovered.attempts.every(({ status }) => status === 'INTERRUPTED')).toBe(true);
      expect(recovered.effects.every(({ status }) => status === 'UNKNOWN')).toBe(true);
      expect(second.executor.runs).toHaveLength(0);
      pause.resume();
      expect(await running).toBeInstanceOf(LeaseLostError);
      expect(second.store.read(id).task.status).toBe('BLOCKED');
    } finally {
      pause.resume();
      await running;
    }
  });
});
