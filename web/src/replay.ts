import { EXECUTION_RESOURCES } from '../../src/core/resources.ts';
import type { ExecutionResource } from '../../src/core/resources.ts';
import type { EventRecord, EventType, TaskStatus, TicketRecord, TicketStatus } from '../../src/core/types.ts';
import type { DashboardRun, PublicAttempt } from '../../src/shared/dashboard.ts';

export interface TicketState {
  status: TicketStatus;
  reason: string | null;
}

type ReplayRun = Pick<DashboardRun, 'task' | 'tickets' | 'attempts' | 'events'>;

export const FLOW_STAGES = {
  input: '统一入口', planner: 'Planner', context: '任务上下文', controller: 'Controller', assembler: '执行组装器', executor: '执行器',
} as const;
export type FlowStage = keyof typeof FLOW_STAGES;
type Transfer = { stage: FlowStage; from?: FlowStage; controllerStatus?: string };

export const PACKET_TRAVEL_MS = 640;
export const CONFIG_RETURN_DELAY_MS = PACKET_TRAVEL_MS + 80;

const TRANSFERS: Record<EventType, Transfer> = {
  INPUT_RECEIVED: { stage: 'input' },
  PLANNING_STARTED: { stage: 'planner', from: 'input' },
  REQUEST_ROUTED: { stage: 'planner' },
  PLAN_CORRECTION_REQUESTED: { stage: 'planner' },
  TASK_CREATED: { stage: 'context' },
  TICKET_READY: { stage: 'controller', from: 'context' },
  TICKET_BLOCKED: { stage: 'context', from: 'controller' },
  TICKET_FAILED: { stage: 'context', from: 'controller' },
  DECISION_RECORDED: { stage: 'controller' },
  ASSEMBLY_STARTED: { stage: 'assembler', from: 'controller' },
  ASSEMBLY_RESOLVED: { stage: 'controller', from: 'assembler' },
  ASSEMBLY_BLOCKED: { stage: 'controller', from: 'assembler' },
  ATTEMPT_ASSIGNED: { stage: 'executor', from: 'controller' },
  ATTEMPT_STARTED: { stage: 'executor' },
  AGENT_ACTIVITY: { stage: 'executor' },
  ATTEMPT_REPORTED: { stage: 'controller', from: 'executor', controllerStatus: '登记回报' },
  ATTEMPT_RECOVERED: { stage: 'executor', from: 'controller' },
  ATTEMPT_INTERRUPTED: { stage: 'controller' },
  REPORT_IGNORED: { stage: 'controller', from: 'executor' },
  VERIFICATION_STARTED: { stage: 'controller', controllerStatus: '程序验收中' },
  VERIFICATION_PASSED: { stage: 'context', from: 'controller', controllerStatus: '验收通过' },
  VERIFICATION_FAILED: { stage: 'controller', controllerStatus: '验收未通过' },
  VERIFICATION_UNKNOWN: { stage: 'context', from: 'controller', controllerStatus: '无法判定' },
  HUMAN_REVIEW_REQUESTED: { stage: 'context', from: 'controller', controllerStatus: '等待用户审核' },
  HUMAN_REVIEW_RESOLVED: { stage: 'context', from: 'controller', controllerStatus: '用户审核已处理' },
  HUMAN_INPUT_REQUESTED: { stage: 'context', from: 'controller', controllerStatus: '等待用户输入' },
  HUMAN_INPUT_RESOLVED: { stage: 'controller', from: 'context', controllerStatus: '用户输入已收到' },
  RETRY_REQUESTED: { stage: 'context', from: 'controller', controllerStatus: '安排重试' },
  TASK_BLOCKED: { stage: 'context', from: 'controller' },
  TASK_FAILED: { stage: 'context', from: 'controller' },
  TASK_COMPLETED: { stage: 'context', from: 'controller', controllerStatus: '任务已完成' },
  CANCEL_REQUESTED: { stage: 'controller' },
  TASK_CANCELLED: { stage: 'context', from: 'controller' },
  CANCEL_PROPAGATED: { stage: 'controller', from: 'executor' },
  CANCEL_PROPAGATION_FAILED: { stage: 'controller', from: 'executor' },
  PAUSE_REQUESTED: { stage: 'controller' },
  PAUSE_PROPAGATED: { stage: 'controller', from: 'executor' },
  PAUSE_PROPAGATION_FAILED: { stage: 'controller', from: 'executor' },
  CHECKPOINT_CREATED: { stage: 'context', from: 'controller' },
  TASK_PAUSED: { stage: 'context', from: 'controller' },
  TASK_RESUMED: { stage: 'controller', from: 'context' },
};

export function clusterTransfer(type: EventType): Transfer {
  return type === 'TASK_CREATED' ? { from: 'planner', stage: 'context' } : TRANSFERS[type];
}

export interface ReplayStep extends Transfer {
  event: EventRecord;
  position: number;
  ticketId: string | null;
  parallelMilestone?: 'overlap' | 'join';
}

export function replaySteps(run: ReplayRun): ReplayStep[] {
  const ticketByAttempt = new Map(run.attempts.map(({ id, ticketId }) => [id, ticketId]));
  const hasOriginalIntake = run.events.some(({ type }) => type === 'INPUT_RECEIVED');
  const running = new Set<string>();
  const peersAtStart = new Map<string, string[]>();
  return run.events.map((event, index) => {
    let parallelMilestone: ReplayStep['parallelMilestone'];
    const { attemptId, type } = event;
    if (attemptId && type === 'ATTEMPT_STARTED') {
      const handoffs = event.payload.handoffs;
      const inputs = new Set<string>(Array.isArray(handoffs) ? handoffs.map((item) => item?.attemptId).filter((id) => typeof id === 'string') : []);
      if ([...inputs].some((id) => peersAtStart.get(id)?.some((peer) => inputs.has(peer)))) parallelMilestone = 'join';
      if (running.size) {
        peersAtStart.set(attemptId, [...running]);
        parallelMilestone = 'overlap';
      }
      running.add(attemptId);
    } else if (attemptId && (type === 'ATTEMPT_REPORTED' || type === 'ATTEMPT_INTERRUPTED' || type === 'CANCEL_PROPAGATED' || type === 'CANCEL_PROPAGATION_FAILED')) {
      running.delete(attemptId);
    }
    return {
      ...TRANSFERS[type],
      ...(type === 'TASK_CREATED' && (hasOriginalIntake || typeof event.payload.plannerModel === 'string') ? { from: 'planner' as const } : {}),
      event, position: index + 1, parallelMilestone,
      ticketId: event.ticketId ?? (attemptId ? ticketByAttempt.get(attemptId) : null) ?? null,
    };
  });
}

export function resourceAccess(step: ReplayStep | undefined) {
  if (step?.event.type !== 'AGENT_ACTIVITY' || step.event.payload.kind !== 'resource') return undefined;
  const { resource, access, simulated } = step.event.payload;
  const name = EXECUTION_RESOURCES.find((entry) => entry === resource);
  if (!name || (access !== 'read' && access !== 'write')) return undefined;
  return { resource: name, access, simulated: simulated === true } as const;
}

export function assemblySources(ticket: TicketRecord | undefined, attempt: PublicAttempt) {
  if (attempt.assembly) return new Map(EXECUTION_RESOURCES.flatMap((resource) => {
    const items = attempt.assembly?.resources[resource];
    return items ? [[resource, items] as const] : [];
  }));
  const { runtime, mockAssembly, capabilities } = attempt.profile;
  const sources = new Map<ExecutionResource, string[]>();
  if (runtime) {
    sources.set('models', [runtime.model]);
    if (runtime.adapter === 'codex') sources.set('workspace', []);
    if (runtime.tools.length > 0) sources.set('tools', runtime.tools);
    return sources;
  }
  if (mockAssembly) {
    const { agent, model, resources } = mockAssembly;
    sources.set('agents', [agent.name]);
    sources.set('models', [model.name]);
    for (const resource of ['tools', 'mcp', 'skills'] as const) {
      if (resources[resource].length > 0) sources.set(resource, resources[resource]);
    }
  }
  const legacyReads = !mockAssembly && capabilities.length > 0 ? ['tools' as const] : [];
  for (const resource of ticket?.spec.mock?.resources?.reads ?? legacyReads) {
    if (!sources.has(resource)) sources.set(resource, []);
  }
  return sources;
}

export function isVisualStep(step: ReplayStep): boolean {
  if (step.event.type === 'DECISION_RECORDED' || step.event.type === 'REPORT_IGNORED') return false;
  return step.event.type !== 'AGENT_ACTIVITY' || resourceAccess(step) !== undefined;
}

export function executorFrames(attempts: PublicAttempt[], step: ReplayStep | undefined, animate: boolean) {
  return attempts.flatMap((attempt, index) => {
    const current = attempt.id === step?.event.attemptId;
    const alive = attempt.status === 'ASSIGNED' || attempt.status === 'RUNNING';
    const leaving = current && !alive && (step?.from === 'executor' || step?.event.type === 'ATTEMPT_INTERRUPTED');
    if (!alive && !(animate && leaving)) return [];
    const assembling = current && isAssemblyStep(step);
    return [{
      attempt, number: index + 1, slot: attempt.slot ?? 1,
      phase: leaving ? 'retire' : assembling ? 'assemble' : 'live',
    } as const];
  });
}

export function isAssemblyStep(step: ReplayStep | undefined): boolean {
  return step?.event.type === 'ATTEMPT_ASSIGNED' || step?.event.type === 'ATTEMPT_RECOVERED';
}

export function replayStepDuration(step: ReplayStep | undefined): number {
  if (step?.parallelMilestone === 'overlap') return 2400;
  if (step?.event.type === 'ASSEMBLY_RESOLVED') return CONFIG_RETURN_DELAY_MS + PACKET_TRAVEL_MS + 220;
  if (isAssemblyStep(step) || step?.event.type === 'TASK_CREATED' || step?.from === 'executor') return PACKET_TRAVEL_MS + 360;
  return PACKET_TRAVEL_MS + 240;
}

export function dispatchedDependencies(step: ReplayStep | undefined, ticket: TicketRecord | undefined): string[] {
  if (!ticket || step?.event.type !== 'ATTEMPT_STARTED' || step.ticketId !== ticket.id) return [];
  const handoffs = step.event.payload.handoffs;
  if (!Array.isArray(handoffs)) return ticket.spec.dependencies;
  return ticket.spec.dependencies.filter((id) => handoffs.some((entry) => entry?.ticketId === id && typeof entry?.attemptId === 'string'));
}

export function replayFrame(run: ReplayRun, cursor: number) {
  if (cursor >= run.events.length) return {
    tickets: new Map(run.tickets.map(({ id, status, statusReason }) => [id, { status, reason: statusReason }])),
    attempts: run.attempts,
    status: run.task.status,
    reason: run.task.statusReason,
  };
  const tickets = new Map<string, TicketState>();
  const attempts = new Map<string, PublicAttempt>();
  const stored = new Map(run.attempts.map((attempt) => [attempt.id, attempt]));
  let status: TaskStatus = 'PENDING';
  let taskReason: string | null = null;
  for (const event of run.events.slice(0, cursor)) {
    if (event.type === 'TASK_CREATED') {
      const published = event.payload.ticketIds;
      for (const { id } of run.tickets) {
        if (!Array.isArray(published) || published.includes(id)) tickets.set(id, { status: 'CREATED', reason: null });
      }
    }
    const ticket = event.ticketId && tickets.get(event.ticketId);
    const reason = stringReason(event);
    if (event.type === 'TASK_COMPLETED' || event.type === 'TASK_BLOCKED' || event.type === 'TASK_FAILED' || event.type === 'TASK_CANCELLED' || event.type === 'TASK_PAUSED' || event.type === 'TASK_RESUMED') {
      status = event.type === 'TASK_COMPLETED' ? 'COMPLETED' : event.type === 'TASK_BLOCKED' ? 'BLOCKED' : event.type === 'TASK_FAILED' ? 'FAILED'
        : event.type === 'TASK_CANCELLED' ? 'CANCELLED' : event.type === 'TASK_PAUSED' ? 'PAUSED' : 'RUNNING';
      taskReason = reason;
    }
    if (event.type === 'TASK_CANCELLED' || (event.type === 'TASK_FAILED' && reason === 'deadline_exceeded')) {
      for (const [id, state] of tickets) {
        if (state.status !== 'COMPLETED' && state.status !== 'FAILED') tickets.set(id, { status: 'CANCELLED', reason });
      }
      for (const [id, attempt] of attempts) {
        const saved = stored.get(id);
        if (attempt.status === 'ASSIGNED' && saved && (saved.status === 'CANCELLED' || saved.status === 'INTERRUPTED')) attempts.set(id, saved);
      }
    }
    if (ticket) {
      if (event.type === 'TICKET_READY') { ticket.status = 'READY'; ticket.reason = null; }
      if (event.type === 'TICKET_BLOCKED' || event.type === 'ASSEMBLY_BLOCKED') { ticket.status = 'BLOCKED'; ticket.reason = reason; }
      if (event.type === 'ATTEMPT_ASSIGNED') {
        ticket.status = 'RUNNING'; ticket.reason = null; status = 'RUNNING'; taskReason = null;
      }
      if (event.type === 'ATTEMPT_REPORTED') { ticket.status = 'VERIFYING'; ticket.reason = null; }
      if (event.type === 'HUMAN_REVIEW_REQUESTED') { ticket.status = 'WAITING_REVIEW'; ticket.reason = 'human_intervention_required'; }
      if (event.type === 'HUMAN_INPUT_REQUESTED') { ticket.status = 'WAITING_INPUT'; ticket.reason = 'human_intervention_required'; }
      if (event.type === 'PAUSE_PROPAGATED') { ticket.status = 'PAUSED'; ticket.reason = 'paused_by_user'; }
      if (event.type === 'TASK_RESUMED' && ticket.status === 'PAUSED') { ticket.status = 'READY'; ticket.reason = null; }
      if (event.type === 'ATTEMPT_INTERRUPTED') { ticket.status = 'BLOCKED'; ticket.reason = 'execution_unconfirmed'; }
      if (event.type === 'VERIFICATION_UNKNOWN') { ticket.status = 'BLOCKED'; ticket.reason = 'verification_unknown'; }
      if (event.type === 'VERIFICATION_PASSED') { ticket.status = 'COMPLETED'; ticket.reason = null; }
      if (event.type === 'RETRY_REQUESTED') { ticket.status = 'READY'; ticket.reason = 'retry_requested'; }
      if (event.type === 'TICKET_FAILED') { ticket.status = 'FAILED'; ticket.reason = 'ticket_attempt_budget_exhausted'; }
      if (event.type === 'CANCEL_PROPAGATED' || event.type === 'CANCEL_PROPAGATION_FAILED') { ticket.status = 'CANCELLED'; ticket.reason = reason; }
    }
    if (!event.attemptId) continue;
    const saved = stored.get(event.attemptId);
    if (!saved) continue;
    if (event.type === 'ATTEMPT_ASSIGNED') attempts.set(saved.id, {
      ...saved, status: 'ASSIGNED', startedAt: null, endedAt: null, result: null, usage: null, errorCode: null,
    });
    const attempt = attempts.get(saved.id);
    if (!attempt) continue;
    if (event.type === 'ATTEMPT_STARTED') { attempt.status = 'RUNNING'; attempt.startedAt = event.createdAt; }
    if (event.type === 'ATTEMPT_REPORTED' || event.type === 'ATTEMPT_INTERRUPTED' || event.type.startsWith('CANCEL_PROPAGAT')) {
      attempts.set(saved.id, saved);
    }
  }
  return { tickets, attempts: [...attempts.values()], status, reason: taskReason };
}

function stringReason(event: EventRecord): string | null {
  return typeof event.payload.reason === 'string' ? event.payload.reason : null;
}
