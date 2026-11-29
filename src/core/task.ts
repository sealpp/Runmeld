import { SpecError } from './errors.ts';
import { findDependencyIssues } from './graph.ts';
import type { IdGenerator } from './ids.ts';
import { DEFAULT_PROFILES } from './profiles.ts';
import { assertTaskTransition, assertTicketTransition, isTerminalTask } from './state-machine.ts';
import { TaskSpecSchema } from './types.ts';
import type { TaskState, TaskStatus, TicketRecord, TicketStatus } from './types.ts';

function duplicateIssues(scope: string, ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const issues: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) issues.push(`${scope} contains duplicate "${id}"`);
    seen.add(id);
  }
  return issues;
}

export function createTaskState(input: unknown, ids: IdGenerator, now: number): TaskState {
  const parsed = TaskSpecSchema.safeParse(input);
  if (!parsed.success) {
    throw new SpecError(parsed.error.issues.map(({ path, message }) => `${path.join('.') || 'task'}: ${message}`));
  }
  const spec = parsed.data;
  const profiles = spec.profiles ?? DEFAULT_PROFILES.map((profile) => ({ ...profile, capabilities: [...profile.capabilities] }));
  const profileIds = new Set(profiles.map(({ id }) => id));
  const issues = [
    ...duplicateIssues('tickets', spec.tickets.map(({ id }) => id)),
    ...duplicateIssues('profiles', profiles.map(({ id }) => id)),
    ...findDependencyIssues(spec.tickets),
  ];
  if (spec.outputTicketId && !spec.tickets.some(({ id }) => id === spec.outputTicketId)) {
    issues.push(`unknown output ticket "${spec.outputTicketId}"`);
  }
  for (const ticket of spec.tickets) {
    const scope = `ticket "${ticket.id}"`;
    issues.push(
      ...duplicateIssues(`${scope} acceptance`, ticket.acceptance.map(({ id }) => id)),
      ...duplicateIssues(`${scope} dependencies`, ticket.dependencies),
      ...duplicateIssues(`${scope} profiles`, ticket.profiles ?? []),
    );
    for (const profileId of ticket.profiles ?? []) {
      if (!profileIds.has(profileId)) issues.push(`${scope} references unknown profile "${profileId}"`);
    }
  }
  if (issues.length > 0) throw new SpecError(issues);

  const id = spec.id ?? ids.next('task');
  const timestamp = new Date(now).toISOString();
  return {
    task: {
      id,
      goal: spec.goal,
      request: spec.request,
      requestId: spec.requestId,
      threadId: spec.threadId,
      requestMode: spec.requestMode,
      channelId: spec.channelId,
      requestedBy: spec.requestedBy,
      parentTaskId: spec.parentTaskId,
      interventionPolicy: spec.interventionPolicy,
      attachments: spec.attachments,
      status: 'PENDING',
      statusReason: null,
      budget: spec.budget,
      deadline: spec.deadline ?? null,
      outputTicketId: spec.outputTicketId,
      project: spec.project,
      baseDelivery: spec.baseDelivery,
      version: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    requests: spec.requestId && spec.request ? [{
      id: spec.requestId, threadId: spec.threadId, actorId: spec.requestedBy, channelId: spec.channelId,
      projectId: spec.project?.id, text: spec.request, mode: spec.requestMode, status: 'ACCEPTED', createdAt: timestamp,
    }] : [],
    tickets: spec.tickets.map((ticket, seq) => ({
      taskId: id,
      id: ticket.id,
      seq,
      spec: ticket,
      status: 'CREATED',
      statusReason: null,
      version: 0,
      updatedAt: timestamp,
    })),
    profiles,
    attempts: [],
    artifacts: [],
    decisions: [],
    effects: [],
    humanAssignments: [],
    pauseRequested: false,
    pauseCheckpoint: null,
    cancelRequested: false,
  };
}

export function transitionTask(state: TaskState, status: TaskStatus, reason: string | null = null): boolean {
  const { task } = state;
  if (task.status === status && task.statusReason === reason) return false;
  if (task.status !== status) assertTaskTransition(task.status, status);
  task.status = status;
  task.statusReason = reason;
  return true;
}

export function transitionTicket(ticket: TicketRecord, status: TicketStatus, now: number, reason: string | null = null): void {
  assertTicketTransition(ticket.status, status);
  ticket.status = status;
  ticket.statusReason = reason;
  ticket.version += 1;
  ticket.updatedAt = new Date(now).toISOString();
}

export type StopReason = 'cancel_requested' | 'deadline_exceeded';

export function stopReason(state: TaskState, now: number): StopReason | null {
  if (isTerminalTask(state.task.status)) return null;
  if (state.cancelRequested) return 'cancel_requested';
  if (state.task.deadline !== null && Date.parse(state.task.deadline) <= now) return 'deadline_exceeded';
  return null;
}
