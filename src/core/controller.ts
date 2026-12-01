import type { EventInput, SqliteStore, TaskWrite } from '../store/sqlite.ts';
import { errorMessage, RunmeldError } from './errors.ts';
import { ExecutionAssembler, executionContext } from './execution-assembler.ts';
import { randomIds } from './ids.ts';
import type { IdGenerator } from './ids.ts';
import type { AgentActivity, DecisionEngine, DecisionInput, ExecutionSpec, Executor, Verification, Verifier } from './ports.ts';
import { accountedTokens, candidateFor, legalCandidates } from './scheduler.ts';
import { isTerminalTask } from './state-machine.ts';
import { createTaskState, stopReason, transitionTask, transitionTicket } from './task.ts';
import type { StopReason } from './task.ts';
import { AttemptResultSchema, DecisionProposalSchema, type EventActor, type EventType, type RouteDecision } from './types.ts';
import type {
  AttemptRecord, AttemptResult, Candidate, DecisionProposal, ExecutionEffect, HumanAssignment, TaskRecord,
  TaskSnapshot, TaskState, TicketRecord,
} from './types.ts';

interface ControllerOptions {
  ids?: IdGenerator;
  now?: () => number;
  leaseMs?: number;
  heartbeatMs?: number;
  decisionTimeoutMs?: number;
  assembler?: ExecutionAssembler;
}

interface PlanningTrace {
  source: 'conversation' | 'demo';
  demo?: TaskRecord['demo'];
  input?: string;
  receivedAt: string;
  startedAt: string;
  model: string;
  reportedModel?: string;
  route?: RouteDecision;
  correction?: { createdAt: string; reason: string };
}

interface AttemptReport {
  eventId: string;
  attemptId: string;
  leaseToken: string;
  result: unknown;
}

interface ActiveExecution {
  effect: ExecutionEffect;
  attempt: AttemptRecord;
  ticket: TicketRecord;
}

function actorForEvent(type: EventType): { actor: EventActor; source: string } {
  if (type === 'INPUT_RECEIVED') return { actor: 'user', source: 'conversation' };
  if (type === 'PLANNING_STARTED' || type === 'PLAN_CORRECTION_REQUESTED') return { actor: 'planner', source: 'planner' };
  if (type === 'TASK_CREATED') return { actor: 'controller', source: 'controller' };
  if (type.startsWith('ASSEMBLY_')) return { actor: 'assembler', source: 'execution-assembler' };
  if (type === 'AGENT_ACTIVITY' || type === 'ATTEMPT_REPORTED') return { actor: 'executor', source: 'executor' };
  if (type.startsWith('VERIFICATION_')) return { actor: 'verifier', source: 'verifier' };
  return { actor: 'controller', source: 'controller' };
}

type Step =
  | { kind: 'done' }
  | { kind: 'wait' }
  | { kind: 'cancel'; attemptIds: string[]; reason: StopReason }
  | { kind: 'pause'; attemptIds: string[] }
  | { kind: 'decide'; task: TaskRecord; candidates: Candidate[] }
  | { kind: 'execute'; spec: ExecutionSpec; leaseToken: string }
  | { kind: 'verify'; ticket: TicketRecord; attempt: AttemptRecord; result: AttemptResult };

class StopRequested extends Error {}

type HumanReviewDecision = 'approve' | 'retry' | 'cancel';

function activeExecutions(state: TaskState): ActiveExecution[] {
  return state.effects.flatMap((effect) => {
    if (effect.status !== 'PENDING' && effect.status !== 'DISPATCHED') return [];
    const attempt = state.attempts.find(({ id }) => id === effect.attemptId);
    const ticket = state.tickets.find(({ id }) => id === attempt?.ticketId);
    if (!attempt || !ticket) throw new RunmeldError(`execution "${effect.attemptId}" is missing its attempt or ticket`);
    return [{ effect, attempt, ticket }];
  });
}

function assignmentStatusOpen(state: TaskState, id: string): boolean {
  return state.humanAssignments.find(({ id: assignmentId }) => assignmentId === id)?.status === 'PENDING';
}

function waitFor<Result>(signal: AbortSignal, operation: () => Promise<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export class Controller {
  readonly #ids: IdGenerator;
  readonly #now: () => number;
  readonly #leaseMs: number;
  readonly #heartbeatMs: number;
  readonly #decisionTimeoutMs: number;
  readonly #store: SqliteStore;
  readonly #executor: Executor;
  readonly #decision: DecisionEngine;
  readonly #verifier: Verifier;
  readonly #assembler: ExecutionAssembler;

  constructor(store: SqliteStore, executor: Executor, decision: DecisionEngine, verifier: Verifier, options: ControllerOptions = {}) {
    this.#store = store;
    this.#executor = executor;
    this.#decision = decision;
    this.#verifier = verifier;
    this.#assembler = options.assembler ?? new ExecutionAssembler();
    this.#ids = options.ids ?? randomIds;
    this.#now = options.now ?? Date.now;
    this.#leaseMs = options.leaseMs ?? 5000;
    this.#heartbeatMs = options.heartbeatMs ?? 100;
    this.#decisionTimeoutMs = options.decisionTimeoutMs ?? 1500;
  }

  create(input: unknown, planning?: PlanningTrace): TaskRecord {
    const state = createTaskState(input, this.#ids, this.#now());
    if (state.task.parentTaskId && !this.#store.findTask(state.task.parentTaskId)) {
      throw new RunmeldError(`parent task "${state.task.parentTaskId}" does not exist`);
    }
    const prefix: (EventInput & { createdAt: string })[] = [];
    if (planning) {
      if (planning.source === 'demo' && planning.demo) state.task.demo = planning.demo;
      prefix.push(
        {
          id: this.#ids.next('event'), type: 'INPUT_RECEIVED', createdAt: planning.receivedAt,
          actor: 'user', source: planning.source,
          payload: { source: planning.source, preview: planning.input?.slice(0, 160) },
        },
        { id: this.#ids.next('event'), type: 'PLANNING_STARTED', createdAt: planning.startedAt,
          actor: 'planner', source: planning.model,
          payload: { model: planning.model, ...(planning.route ? { route: planning.route } : {}) } },
      );
      if (planning.correction) prefix.push({
        id: this.#ids.next('event'), type: 'PLAN_CORRECTION_REQUESTED',
        actor: 'planner', source: planning.model,
        createdAt: planning.correction.createdAt, payload: { reason: planning.correction.reason },
      });
    }
    this.#store.create(state, {
      id: this.#ids.next('event'), type: 'TASK_CREATED', actor: 'controller', source: 'controller', payload: {
        plannerModel: planning?.reportedModel ?? planning?.model,
        ticketIds: state.tickets.map(({ id }) => id),
      },
    }, prefix);
    return state.task;
  }

  cancel(taskId: string): TaskSnapshot {
    const now = this.#now();
    this.#store.write(taskId, now, null, (write) => {
      const { state } = write;
      if (isTerminalTask(state.task.status)) return;
      if (!state.cancelRequested) {
        state.cancelRequested = true;
        this.#event(write, { type: 'CANCEL_REQUESTED' });
      }
      if (activeExecutions(state).some(({ effect, attempt }) => effect.status === 'DISPATCHED' && write.activeRunner === attempt.leaseOwner)) return;
      this.#stop(write, 'cancel_requested', now, new Set());
    });
    return this.#store.inspect(taskId);
  }

  pause(taskId: string): TaskSnapshot {
    const now = this.#now();
    this.#store.write(taskId, now, null, (write) => {
      const { state } = write;
      if (isTerminalTask(state.task.status) || state.task.status === 'PAUSED' || state.pauseRequested) return;
      state.pauseRequested = true;
      if (state.task.status !== 'PAUSE_REQUESTED') transitionTask(state, 'PAUSE_REQUESTED', 'user_requested');
      this.#event(write, { type: 'PAUSE_REQUESTED', payload: { reason: 'user_requested' } });
      if (!activeExecutions(state).some(({ effect, attempt }) => effect.status === 'DISPATCHED' && write.activeRunner === attempt.leaseOwner)) {
        this.#pause(write, now, new Set());
      }
    });
    return this.#store.inspect(taskId);
  }

  resume(taskId: string): TaskSnapshot {
    const now = this.#now();
    this.#store.write(taskId, now, null, (write) => {
      const { state } = write;
      if (state.task.status !== 'PAUSED') return;
      for (const ticket of state.tickets) {
        if (ticket.status !== 'PAUSED') continue;
        if (ticket.statusReason === 'pause_unconfirmed') {
          transitionTicket(ticket, 'BLOCKED', now, 'execution_unconfirmed');
          continue;
        }
        const ready = ticket.spec.dependencies.every((dependency) => state.tickets.find(({ id }) => id === dependency)?.status === 'COMPLETED');
        transitionTicket(ticket, ready ? 'READY' : 'BLOCKED', now, ready ? null : 'dependencies_pending');
      }
      state.pauseCheckpoint = null;
      state.pauseRequested = false;
      transitionTask(state, 'PENDING', 'resume_requested');
      this.#event(write, { type: 'TASK_RESUMED', payload: { reason: 'user_requested' } });
    });
    return this.#store.inspect(taskId);
  }

  review(taskId: string, assignmentId: string, decision: HumanReviewDecision, response?: string): TaskSnapshot {
    const now = this.#now();
    this.#store.write(taskId, now, null, (write) => {
      const assignment = write.state.humanAssignments.find(({ id }) => id === assignmentId && assignmentStatusOpen(write.state, id));
      if (!assignment) throw new RunmeldError(`human assignment "${assignmentId}" is not pending`);
      const ticket = write.state.tickets.find(({ id }) => id === assignment.ticketId);
      if (!ticket) throw new RunmeldError(`ticket "${assignment.ticketId}" does not exist`);
      assignment.status = decision === 'approve' ? 'ANSWERED' : decision === 'retry' ? 'ANSWERED' : 'DECLINED';
      assignment.answeredAt = new Date(now).toISOString();
      assignment.response = response ?? decision;
      if (decision === 'approve') transitionTicket(ticket, 'COMPLETED', now, null);
      if (decision === 'retry') transitionTicket(ticket, 'READY', now, 'human_retry_requested');
      if (decision === 'cancel') {
        transitionTicket(ticket, 'CANCELLED', now, 'cancel_requested');
        write.state.cancelRequested = false;
        transitionTask(write.state, 'CANCELLED', 'cancel_requested');
        this.#event(write, { type: 'TASK_CANCELLED', payload: { reason: 'cancel_requested' } });
      }
      this.#event(write, { type: 'HUMAN_REVIEW_RESOLVED', ticketId: ticket.id, payload: { assignmentId, decision } });
      if (decision !== 'cancel' && write.state.task.status === 'WAITING_REVIEW') transitionTask(write.state, 'RUNNING', 'human_review_resolved');
    });
    return this.#store.inspect(taskId);
  }

  respondInput(taskId: string, assignmentId: string, response: string): TaskSnapshot {
    const now = this.#now();
    const text = response.trim();
    if (!text) throw new RunmeldError('human input response must not be empty');
    this.#store.write(taskId, now, null, (write) => {
      const assignment = write.state.humanAssignments.find(({ id, kind }) => id === assignmentId && kind === 'input' && assignmentStatusOpen(write.state, id));
      if (!assignment) throw new RunmeldError(`human input assignment "${assignmentId}" is not pending`);
      const ticket = write.state.tickets.find(({ id }) => id === assignment.ticketId);
      if (!ticket) throw new RunmeldError(`ticket "${assignment.ticketId}" does not exist`);
      assignment.status = 'ANSWERED';
      assignment.answeredAt = new Date(now).toISOString();
      assignment.response = text;
      transitionTicket(ticket, 'READY', now, 'human_input_received');
      if (write.state.task.status === 'WAITING_INPUT') transitionTask(write.state, 'RUNNING', 'human_input_received');
      this.#event(write, { type: 'HUMAN_INPUT_RESOLVED', ticketId: ticket.id, payload: { assignmentId } });
    });
    return this.#store.inspect(taskId);
  }

  async run(taskId: string): Promise<TaskSnapshot> {
    const owner = this.#ids.next('runner');
    this.#store.acquire(taskId, owner, this.#now(), this.#leaseMs);
    const control = new AbortController();
    const workers = new Map<string, Promise<void>>();
    const heartbeat = setInterval(() => {
      try {
        const now = this.#now();
        this.#store.renew(taskId, owner, now, this.#leaseMs);
        const state = this.#store.read(taskId);
        const reason = state.task.status === 'CANCELLED' ? 'cancel_requested' : stopReason(state, now);
        if (reason) control.abort(new StopRequested(reason));
      } catch (error) {
        control.abort(error);
      }
    }, this.#heartbeatMs);

    try {
      this.#store.write(taskId, this.#now(), owner, (write) => {
        if (write.state.task.statusReason !== 'assembly_blocked') return;
        for (const ticket of write.state.tickets) {
          if (ticket.statusReason !== 'assembly_blocked') continue;
          transitionTicket(ticket, 'READY', this.#now());
          this.#event(write, { type: 'TICKET_READY', ticketId: ticket.id });
        }
      });
      while (true) {
        if (!(control.signal.reason instanceof StopRequested)) control.signal.throwIfAborted();
        const step = this.#next(taskId, owner, workers);
        switch (step.kind) {
          case 'done':
            return this.#store.inspect(taskId);
          case 'wait':
            await Promise.race(workers.values());
            break;
          case 'cancel': {
            control.abort(new StopRequested(step.reason));
            const confirmed = new Set<string>();
            await Promise.all(step.attemptIds.map(async (id) => {
              if (await this.#cancelAttempt(id)) confirmed.add(id);
            }));
            const now = this.#now();
            this.#store.write(taskId, now, owner, (write) => {
              const reason = stopReason(write.state, now);
              if (reason) this.#stop(write, reason, now, confirmed);
            });
            break;
          }
          case 'pause': {
            control.abort(new StopRequested('pause_requested'));
            const confirmed = new Set<string>();
            await Promise.all(step.attemptIds.map(async (id) => {
              if (await this.#cancelAttempt(id)) confirmed.add(id);
            }));
            const now = this.#now();
            this.#store.write(taskId, now, owner, (write) => {
              if (write.state.pauseRequested) this.#pause(write, now, confirmed);
            });
            break;
          }
          case 'decide':
            await this.#assign({ taskId, stateVersion: step.task.version, candidates: step.candidates }, owner, control.signal);
            break;
          case 'execute': {
            const id = step.spec.attemptId;
            const work = this.#execute(step, owner, control.signal)
              .catch((error: unknown) => { control.abort(error); })
              .finally(() => { workers.delete(id); });
            workers.set(id, work);
            break;
          }
          case 'verify':
            await this.#verify(step, owner, control.signal);
            break;
        }
      }
    } finally {
      clearInterval(heartbeat);
      control.abort();
      await Promise.allSettled(workers.values());
      this.#store.release(taskId, owner);
    }
  }

  report(taskId: string, report: AttemptReport): boolean {
    const now = this.#now();
    return this.#store.write(taskId, now, null, (write) => {
      const active = activeExecutions(write.state).find(({ attempt }) => attempt.id === report.attemptId);
      const parsed = AttemptResultSchema.safeParse(report.result);
      const reason = write.hasEvent(report.eventId) ? 'duplicate_event'
        : !active ? 'inactive_attempt'
        : active.attempt.leaseToken !== report.leaseToken || active.attempt.leaseOwner !== write.activeRunner ? 'stale_lease'
        : active.effect.status !== 'DISPATCHED' ? 'not_dispatched'
        : stopReason(write.state, now) ? 'task_stopping'
        : !parsed.success ? 'invalid_result'
        : null;
      if (reason !== null || !active || !parsed.success) {
        this.#event(write, { type: 'REPORT_IGNORED', attemptId: report.attemptId, payload: { reason, eventId: report.eventId } });
        return false;
      }

      const { state } = write;
      const { attempt, effect, ticket } = active;
      const result = parsed.data;
      effect.status = 'SETTLED';
      attempt.status = result.status === 'succeeded' ? 'SUCCEEDED' : 'FAILED';
      attempt.endedAt = new Date(now).toISOString();
      attempt.usage = result.usage;
      attempt.errorCode = result.errorCode;
      attempt.result = result;
      for (const artifact of result.artifacts) {
        state.artifacts.push({
          ...artifact, id: this.#ids.next('artifact'), taskId, ticketId: ticket.id, attemptId: attempt.id, createdAt: attempt.endedAt,
        });
      }
      transitionTicket(ticket, 'VERIFYING', now);
      write.append({
        id: report.eventId, type: 'ATTEMPT_REPORTED', actor: 'executor', source: 'executor', ticketId: ticket.id, attemptId: attempt.id,
        payload: { status: result.status, usage: result.usage, errorCode: result.errorCode },
      });
      return true;
    });
  }

  #next(taskId: string, owner: string, workers: ReadonlyMap<string, Promise<void>>): Step {
    const now = this.#now();
    return this.#store.write(taskId, now, owner, (write) => {
      const { state } = write;
      if (isTerminalTask(state.task.status)) return { kind: 'done' };
      if (state.task.status === 'PAUSED') return { kind: 'done' };

      const active = activeExecutions(state);
      if (state.pauseRequested) {
        const owned = active.filter(({ effect, attempt }) => effect.status === 'DISPATCHED' && attempt.leaseOwner === owner);
        if (owned.length) return { kind: 'pause', attemptIds: owned.map(({ attempt }) => attempt.id) };
        this.#pause(write, now, new Set());
        return { kind: 'done' };
      }
      const reason = stopReason(state, now);
      if (reason) {
        const owned = active.filter(({ effect, attempt }) => effect.status === 'DISPATCHED' && attempt.leaseOwner === owner);
        if (owned.length) return { kind: 'cancel', attemptIds: owned.map(({ attempt }) => attempt.id), reason };
        this.#stop(write, reason, now, new Set());
        return { kind: 'done' };
      }
      for (const entry of active) {
        if (entry.effect.status === 'DISPATCHED' && !workers.has(entry.attempt.id)) {
          this.#interrupt(write, entry, 'dispatch_unconfirmed_after_restart', now);
        }
      }
      const pending = active.find(({ effect }) => effect.status === 'PENDING');
      if (pending) return this.#dispatch(write, pending, owner, now);
      if (workers.size > active.length) return { kind: 'wait' };

      const waiting = state.tickets.find(({ status }) => status === 'WAITING_INPUT' || status === 'WAITING_REVIEW');
      if (waiting) {
        const status = waiting.status === 'WAITING_INPUT' ? 'WAITING_INPUT' : 'WAITING_REVIEW';
        if (state.task.status !== status) transitionTask(state, status, waiting.statusReason);
        return { kind: 'done' };
      }

      const verifying = state.tickets.find(({ status }) => status === 'VERIFYING');
      if (verifying) {
        const attempt = state.attempts.findLast(({ ticketId }) => ticketId === verifying.id);
        if (!attempt?.result) throw new RunmeldError(`no saved result for ticket "${verifying.id}"`);
        this.#event(write, { type: 'VERIFICATION_STARTED', ticketId: verifying.id, attemptId: attempt.id });
        return { kind: 'verify', ticket: verifying, attempt, result: attempt.result };
      }

      const failed = state.tickets.find(({ status }) => status === 'FAILED');
      if (failed) return workers.size ? { kind: 'wait' } : this.#finish(write, 'FAILED', `ticket_failed:${failed.id}`);
      if (accountedTokens(state) > (state.task.budget.maxTokens ?? Infinity)) {
        return workers.size ? { kind: 'wait' } : this.#finish(write, 'FAILED', 'token_budget_exceeded');
      }
      const blocker = state.tickets.find(({ statusReason }) => (
        statusReason === 'execution_unconfirmed' || statusReason === 'verification_unknown'
      ));
      if (blocker) return workers.size ? { kind: 'wait' } : this.#finish(write, 'BLOCKED', blocker.statusReason);
      if (state.tickets.every(({ status }) => status === 'COMPLETED') && state.effects.every(({ status }) => status === 'SETTLED')) {
        return this.#finish(write, 'COMPLETED', null);
      }

      this.#readyTickets(write, now);
      const candidates = legalCandidates(state);
      if (candidates.length > 0) return { kind: 'decide', task: state.task, candidates: candidates.map(candidateSummary) };
      if (workers.size) return { kind: 'wait' };
      if (state.tickets.some(({ status }) => status === 'READY')) {
        const budget = state.attempts.length >= state.task.budget.maxAttempts ? 'attempt_budget_exhausted' : 'token_budget_exhausted';
        return this.#finish(write, 'FAILED', budget);
      }
      const assemblyBlocked = state.tickets.find(({ statusReason }) => statusReason === 'assembly_blocked');
      return this.#finish(write, 'BLOCKED', assemblyBlocked ? 'assembly_blocked' : 'no_runnable_tickets');
    });
  }

  #readyTickets(write: TaskWrite, now: number): void {
    const tickets = write.state.tickets;
    const completed = new Set(tickets.filter(({ status }) => status === 'COMPLETED').map(({ id }) => id));
    for (const ticket of tickets) {
      if (ticket.status === 'CREATED' || (ticket.status === 'BLOCKED' && ticket.statusReason === 'dependencies_pending')) {
        if (ticket.spec.dependencies.every((id) => completed.has(id))) {
          transitionTicket(ticket, 'READY', now);
          this.#event(write, { type: 'TICKET_READY', ticketId: ticket.id });
        } else if (ticket.status === 'CREATED') {
          transitionTicket(ticket, 'BLOCKED', now, 'dependencies_pending');
          this.#event(write, { type: 'TICKET_BLOCKED', ticketId: ticket.id, payload: { reason: ticket.statusReason } });
        }
      }
      if (ticket.status === 'READY' && !candidateFor(write.state, ticket)) {
        transitionTicket(ticket, 'BLOCKED', now, 'no_eligible_profile');
        this.#event(write, { type: 'TICKET_BLOCKED', ticketId: ticket.id, payload: { reason: ticket.statusReason } });
      }
    }
  }

  async #assign(input: DecisionInput, owner: string, signal: AbortSignal): Promise<void> {
    let proposal: DecisionProposal | null = null;
    let reason: string | null = null;
    const timeout = AbortSignal.timeout(this.#decisionTimeoutMs);
    const decisionSignal = AbortSignal.any([signal, timeout]);
    try {
      const reply = await waitFor(decisionSignal, () => this.#decision.decide(structuredClone(input), decisionSignal));
      const parsed = DecisionProposalSchema.safeParse(reply);
      if (parsed.success) proposal = parsed.data;
      else reason = 'invalid_proposal';
    } catch {
      reason = timeout.aborted ? 'decision_timeout' : 'decision_error';
    }
    if (signal.aborted) return;

    const before = this.#store.read(input.taskId);
    if (before.task.version !== input.stateVersion || stopReason(before, this.#now()) || isTerminalTask(before.task.status)) return;
    const candidates = legalCandidates(before);
    const [first] = candidates;
    if (!first) return;
    const proposed = candidates.find(({ id }) => id === proposal?.candidateId);
    if (proposal && !proposed) reason = 'illegal_candidate';
    else if (proposal && (proposal.confidence ?? 0) < 0.5) reason = 'low_confidence';
    const chosen = reason === null && proposed ? proposed : first;
    const selected = before.tickets.find(({ id }) => id === chosen.ticketId);
    if (!selected) throw new RunmeldError(`candidate "${chosen.id}" has no ticket`);
    const attemptId = this.#ids.next('attempt');
    const binding = { attemptId, attemptNo: chosen.attemptNo, sessionId: this.#ids.next('session'), profile: chosen.profile };
    const assemblyFields = { ticketId: selected.id, attemptId };
    const beganAt = this.#now();
    const began = this.#store.write(input.taskId, beganAt, owner, (write) => {
      if (write.state.task.version !== input.stateVersion || stopReason(write.state, beganAt)) return false;
      this.#event(write, { ...assemblyFields, type: 'ASSEMBLY_STARTED', payload: { project: before.task.project?.id, directory: selected.spec.directory ?? '.' } });
      return true;
    });
    if (!began) return;
    let spec: ReturnType<ExecutionAssembler['assemble']> | undefined;
    let assemblyError: string | undefined;
    try {
      spec = this.#assembler.assemble(before, selected.spec, binding);
    } catch (error) {
      if (!(error instanceof RunmeldError)) throw error;
      assemblyError = errorMessage(error);
    }

    const now = this.#now();
    this.#store.write(input.taskId, now, owner, (write) => {
      const { state } = write;
      if (state.task.version !== input.stateVersion || stopReason(state, now) || isTerminalTask(state.task.status)) return;
      const ticket = state.tickets.find(({ id }) => id === chosen.ticketId);
      if (!ticket || !legalCandidates(state).some(({ id }) => id === chosen.id)) return;
      if (!spec) {
        transitionTicket(ticket, 'BLOCKED', now, 'assembly_blocked');
        this.#event(write, { ...assemblyFields, type: 'ASSEMBLY_BLOCKED', payload: { reason: 'assembly_blocked', detail: assemblyError } });
        return;
      }
      const timestamp = new Date(now).toISOString();
      const occupied = new Set(activeExecutions(state).map(({ attempt }) => attempt.slot ?? 1));
      let slot = 1;
      while (occupied.has(slot)) slot++;
      const attempt: AttemptRecord = {
        id: spec.attemptId, taskId: spec.taskId, ticketId: ticket.id,
        attemptNo: spec.attemptNo, slot, profile: spec.profile, sessionId: spec.sessionId,
        leaseOwner: owner, leaseToken: this.#ids.next('lease'), reservedTokens: chosen.reservedTokens,
        assembly: spec.assembly, context: spec.context,
        status: 'ASSIGNED', startedAt: null, endedAt: null, usage: null, errorCode: null, result: null,
      };
      const decisionId = this.#ids.next('decision');
      state.decisions.push({
        id: decisionId, taskId: state.task.id, stateVersion: input.stateVersion,
        candidates: candidates.map(candidateSummary), proposal, approvedCandidateId: chosen.id,
        outcome: reason === null ? 'accepted' : 'fallback', reason, createdAt: timestamp,
      });
      state.attempts.push(attempt);
      state.effects.push({ attemptId: attempt.id, status: 'PENDING' });
      transitionTask(state, 'RUNNING');
      transitionTicket(ticket, 'RUNNING', now);
      this.#event(write, {
        type: 'DECISION_RECORDED', ticketId: ticket.id, attemptId: attempt.id,
        payload: { decisionId, candidateId: chosen.id, reason },
      });
      this.#event(write, { ...assemblyFields, type: 'ASSEMBLY_RESOLVED' });
      this.#event(write, {
        type: 'ATTEMPT_ASSIGNED', ticketId: ticket.id, attemptId: attempt.id,
        payload: { attemptNo: attempt.attemptNo, slot, profileId: attempt.profile.id, sessionId: attempt.sessionId, runtime: attempt.profile.runtime },
      });
    });
  }

  #dispatch(write: TaskWrite, { attempt, effect, ticket }: ActiveExecution, owner: string, now: number): Step {
    if (attempt.leaseOwner !== owner) {
      attempt.leaseOwner = owner;
      attempt.leaseToken = this.#ids.next('lease');
      this.#event(write, { type: 'ATTEMPT_RECOVERED', ticketId: ticket.id, attemptId: attempt.id });
    }
    const context = attempt.context ?? executionContext(write.state, ticket.spec, attempt.profile);
    attempt.status = 'RUNNING';
    attempt.startedAt = new Date(now).toISOString();
    effect.status = 'DISPATCHED';
    this.#event(write, {
      type: 'ATTEMPT_STARTED', ticketId: ticket.id, attemptId: attempt.id,
      payload: { handoffs: context.handoffs.map(({ ticketId, attemptId }) => ({ ticketId, attemptId })) },
    });
    return {
      kind: 'execute', leaseToken: attempt.leaseToken,
      spec: {
        taskId: attempt.taskId, attemptId: attempt.id, attemptNo: attempt.attemptNo, sessionId: attempt.sessionId,
        ticket: ticket.spec, profile: attempt.profile, context, assembly: attempt.assembly,
      },
    };
  }

  async #execute(step: Extract<Step, { kind: 'execute' }>, owner: string, signal: AbortSignal): Promise<void> {
    const { spec, leaseToken } = step;
    let result: unknown;
    let failure: string | null = null;
    try {
      let recorded = 0;
      const recordActivity = (activity: AgentActivity) => {
        if (recorded >= 100 || signal.aborted) return;
        this.#store.write(spec.taskId, this.#now(), owner, (write) => {
          if (!activeExecutions(write.state).some(({ attempt }) => attempt.id === spec.attemptId && attempt.leaseToken === leaseToken)) return;
          this.#event(write, {
            type: 'AGENT_ACTIVITY', ticketId: spec.ticket.id, attemptId: spec.attemptId, payload: { ...activity },
          });
          recorded += 1;
        });
      };
      result = await waitFor(signal, () => this.#executor.run(spec, signal, recordActivity));
    } catch (error) {
      if (signal.aborted) {
        if (signal.reason instanceof StopRequested) return;
        await this.#cancelAttempt(spec.attemptId);
        throw signal.reason;
      }
      failure = errorMessage(error);
    }
    if (failure === null && this.report(spec.taskId, {
      eventId: this.#ids.next('report'), attemptId: spec.attemptId, leaseToken, result,
    })) return;

    const now = this.#now();
    this.#store.write(spec.taskId, now, owner, (write) => {
      const active = activeExecutions(write.state).find(({ attempt }) => attempt.id === spec.attemptId);
      if (active && !stopReason(write.state, now)) {
        this.#interrupt(write, active, failure ?? 'invalid_execution_result', now);
      }
    });
  }

  async #verify(step: Extract<Step, { kind: 'verify' }>, owner: string, signal: AbortSignal): Promise<void> {
    let verification: Verification;
    try {
      const verificationSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
      verification = step.result.status === 'failed'
        ? { outcome: 'failed', reasons: [step.result.errorCode ?? 'execution_failed'] }
        : await waitFor(verificationSignal, () => this.#verifier.verify(step.ticket.spec, step.result, verificationSignal, step.attempt));
    } catch (error) {
      if (signal.aborted) return;
      verification = { outcome: 'unknown', reasons: [errorMessage(error)] };
    }

    const now = this.#now();
    this.#store.write(step.attempt.taskId, now, owner, (write) => {
      const { state } = write;
      const ticket = state.tickets.find(({ id }) => id === step.ticket.id);
      if (ticket?.status !== 'VERIFYING' || ticket.version !== step.ticket.version || stopReason(state, now)) return;
      const fields = {
        ticketId: ticket.id, attemptId: step.attempt.id, payload: { reasons: verification.reasons },
      };
      if (verification.outcome === 'passed') {
        this.#event(write, { type: 'VERIFICATION_PASSED', ...fields });
        if (ticket.spec.interventionPolicy === 'human_required') {
          this.#requestHumanAssignment(write, ticket, 'review', '请审核当前 Ticket 的验收结果，选择通过、重试或取消。', 'verifier', now, fields);
        } else {
          transitionTicket(ticket, 'COMPLETED', now);
        }
      } else if (verification.outcome === 'failed') {
        this.#event(write, { type: 'VERIFICATION_FAILED', ...fields });
        if (step.attempt.attemptNo < ticket.spec.maxAttempts) {
          transitionTicket(ticket, 'READY', now, 'retry_requested');
          this.#event(write, { type: 'RETRY_REQUESTED', ...fields });
        } else if (ticket.spec.interventionPolicy === 'human_on_failure') {
          this.#requestHumanAssignment(write, ticket, 'review', '当前 Ticket 的自动验收失败，请决定是否重试、修改或取消。', 'verifier', now, fields);
        } else {
          transitionTicket(ticket, 'FAILED', now, 'ticket_attempt_budget_exhausted');
          this.#event(write, { type: 'TICKET_FAILED', ...fields });
        }
      } else {
        this.#event(write, { type: 'VERIFICATION_UNKNOWN', ...fields });
        if (ticket.spec.interventionPolicy === 'human_on_uncertainty') {
          this.#requestHumanAssignment(write, ticket, 'input', '自动验收无法确认结果，请补充必要信息后继续。', 'verifier', now, fields);
        } else if (ticket.spec.interventionPolicy === 'human_required') {
          this.#requestHumanAssignment(write, ticket, 'review', '自动验收无法确认结果，请选择通过、重试或取消。', 'verifier', now, fields);
        } else {
          transitionTicket(ticket, 'BLOCKED', now, 'verification_unknown');
        }
      }
    });
  }

  #requestHumanAssignment(
    write: TaskWrite,
    ticket: TicketRecord,
    kind: HumanAssignment['kind'],
    question: string,
    requestedBy: HumanAssignment['requestedBy'],
    now: number,
    fields: { ticketId: string; attemptId: string; payload: { reasons: string[] } },
  ): void {
    const assignment: HumanAssignment = {
      id: this.#ids.next('human-assignment'), taskId: ticket.taskId, ticketId: ticket.id, kind,
      status: 'PENDING', question, requestedBy, createdAt: new Date(now).toISOString(), answeredAt: null, response: null,
    };
    write.state.humanAssignments.push(assignment);
    transitionTicket(ticket, kind === 'review' ? 'WAITING_REVIEW' : 'WAITING_INPUT', now, 'human_intervention_required');
    transitionTask(write.state, kind === 'review' ? 'WAITING_REVIEW' : 'WAITING_INPUT', 'human_intervention_required');
    this.#event(write, { type: kind === 'input' ? 'HUMAN_INPUT_REQUESTED' : 'HUMAN_REVIEW_REQUESTED', ...fields, payload: { ...fields.payload, assignmentId: assignment.id, requestedBy } });
  }

  async #cancelAttempt(attemptId: string): Promise<boolean> {
    try {
      await waitFor(AbortSignal.timeout(1000), () => this.#executor.cancel(attemptId));
      return true;
    } catch {
      return false;
    }
  }

  #stop(write: TaskWrite, reason: StopReason, now: number, confirmedIds: ReadonlySet<string>): void {
    const { state } = write;
    for (const { attempt, ticket, effect } of activeExecutions(state)) {
      const confirmed = confirmedIds.has(attempt.id);
      const dispatched = effect.status === 'DISPATCHED';
      const unresolved = dispatched && !confirmed;
      attempt.status = unresolved ? 'INTERRUPTED' : 'CANCELLED';
      attempt.endedAt = new Date(now).toISOString();
      attempt.errorCode = unresolved ? 'cancellation_unconfirmed' : reason;
      effect.status = unresolved ? 'UNKNOWN' : 'SETTLED';
      if (dispatched) {
        this.#event(write, {
          type: confirmed ? 'CANCEL_PROPAGATED' : 'CANCEL_PROPAGATION_FAILED',
          ticketId: ticket.id, attemptId: attempt.id, payload: { reason },
        });
      }
    }
    for (const ticket of state.tickets) {
      if (ticket.status !== 'COMPLETED' && ticket.status !== 'FAILED' && ticket.status !== 'CANCELLED') {
        transitionTicket(ticket, 'CANCELLED', now, reason);
      }
    }
    state.cancelRequested = false;
    this.#finish(write, reason === 'cancel_requested' ? 'CANCELLED' : 'FAILED', reason);
  }

  #pause(write: TaskWrite, now: number, confirmedIds: ReadonlySet<string>): void {
    const { state } = write;
    const active = activeExecutions(state);
    const attemptIds: string[] = [];
    const ticketIds: string[] = [];
    const pendingEffects: string[] = [];
    const uncertainTickets = new Set<string>();
    for (const { attempt, ticket, effect } of active) {
      attemptIds.push(attempt.id);
      ticketIds.push(ticket.id);
      if (effect.status === 'DISPATCHED') {
        const confirmed = confirmedIds.has(attempt.id);
        attempt.status = confirmed ? 'PAUSED' : 'INTERRUPTED';
        attempt.endedAt = new Date(now).toISOString();
        attempt.errorCode = confirmed ? 'paused_by_user' : 'pause_unconfirmed';
        effect.status = confirmed ? 'SETTLED' : 'UNKNOWN';
        if (!confirmed) uncertainTickets.add(ticket.id);
        this.#event(write, {
          type: confirmed ? 'PAUSE_PROPAGATED' : 'PAUSE_PROPAGATION_FAILED',
          ticketId: ticket.id, attemptId: attempt.id, payload: { reason: 'user_requested' },
        });
      } else if (effect.status === 'PENDING') {
        pendingEffects.push(effect.attemptId);
        effect.status = 'SETTLED';
      }
    }
    for (const ticket of state.tickets) {
      if (ticket.status === 'COMPLETED' || ticket.status === 'FAILED' || ticket.status === 'CANCELLED' || ticket.status === 'PAUSED') continue;
      transitionTicket(ticket, 'PAUSED', now, uncertainTickets.has(ticket.id) ? 'pause_unconfirmed' : 'paused_by_user');
      if (!ticketIds.includes(ticket.id)) ticketIds.push(ticket.id);
    }
    state.pauseRequested = false;
    state.pauseCheckpoint = {
      createdAt: new Date(now).toISOString(), reason: 'user_requested', attemptIds, ticketIds,
      workspaceRevisions: Object.fromEntries(state.attempts.filter(({ id }) => attemptIds.includes(id)).map(({ id, assembly }) => [id, assembly?.workspace?.revision ?? 'unknown'])),
      pendingEffects,
    };
    this.#event(write, { type: 'CHECKPOINT_CREATED', payload: { reason: 'user_requested', attemptIds, ticketIds } });
    transitionTask(state, 'PAUSED', 'paused_by_user');
    this.#event(write, { type: 'TASK_PAUSED', payload: { reason: 'user_requested' } });
  }

  #interrupt(write: TaskWrite, { attempt, ticket, effect }: ActiveExecution, detail: string, now: number): void {
    attempt.status = 'INTERRUPTED';
    attempt.errorCode = 'execution_unconfirmed';
    attempt.endedAt = new Date(now).toISOString();
    effect.status = 'UNKNOWN';
    transitionTicket(ticket, 'BLOCKED', now, 'execution_unconfirmed');
    this.#event(write, { type: 'ATTEMPT_INTERRUPTED', ticketId: ticket.id, attemptId: attempt.id, payload: { detail } });
  }

  #finish(write: TaskWrite, status: 'COMPLETED' | 'FAILED' | 'BLOCKED' | 'CANCELLED', reason: string | null): Step {
    if (transitionTask(write.state, status, reason)) {
      this.#event(write, { type: `TASK_${status}`, payload: { reason } });
    }
    return { kind: 'done' };
  }

  #event(write: TaskWrite, event: Omit<EventInput, 'id'>): void {
    write.append({ ...actorForEvent(event.type), ...event, id: this.#ids.next('event') });
  }
}

function candidateSummary({ id, action, ticketId, attemptNo, profileId }: Candidate): Candidate {
  return { id, action, ticketId, attemptNo, profileId };
}
