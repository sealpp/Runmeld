import { InvalidTransitionError } from './errors.ts';
import type { TaskStatus, TicketStatus } from './types.ts';

const TICKET_TRANSITIONS: Readonly<Record<TicketStatus, readonly TicketStatus[]>> = {
  CREATED: ['READY', 'BLOCKED', 'CANCELLED'],
  READY: ['RUNNING', 'BLOCKED', 'CANCELLED'],
  RUNNING: ['VERIFYING', 'BLOCKED', 'CANCELLED'],
  VERIFYING: ['COMPLETED', 'READY', 'BLOCKED', 'FAILED', 'CANCELLED'],
  BLOCKED: ['READY', 'CANCELLED'],
  FAILED: [],
  COMPLETED: [],
  CANCELLED: [],
};

const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  PENDING: ['RUNNING', 'BLOCKED', 'FAILED', 'CANCELLED'],
  RUNNING: ['BLOCKED', 'COMPLETED', 'FAILED', 'CANCELLED'],
  BLOCKED: ['RUNNING', 'FAILED', 'CANCELLED'],
  FAILED: [],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransitionTicket(from: TicketStatus, to: TicketStatus): boolean {
  return TICKET_TRANSITIONS[from].includes(to);
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export function assertTicketTransition(from: TicketStatus, to: TicketStatus): void {
  if (!canTransitionTicket(from, to)) {
    throw new InvalidTransitionError(`illegal ticket transition ${from} -> ${to}`);
  }
}

export function assertTaskTransition(from: TaskStatus, to: TaskStatus): void {
  if (!canTransitionTask(from, to)) {
    throw new InvalidTransitionError(`illegal task transition ${from} -> ${to}`);
  }
}

export function isTerminalTask(status: TaskStatus): boolean {
  return TASK_TRANSITIONS[status].length === 0;
}
