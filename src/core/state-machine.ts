import { InvalidTransitionError } from './errors.ts';
import type { TaskStatus, TicketStatus } from './types.ts';

const TICKET_TRANSITIONS: Readonly<Record<TicketStatus, readonly TicketStatus[]>> = {
  CREATED: ['READY', 'BLOCKED', 'PAUSE_REQUESTED', 'PAUSED', 'CANCELLED'],
  READY: ['RUNNING', 'BLOCKED', 'PAUSE_REQUESTED', 'PAUSED', 'CANCELLED'],
  RUNNING: ['VERIFYING', 'WAITING_INPUT', 'WAITING_REVIEW', 'BLOCKED', 'PAUSE_REQUESTED', 'PAUSED', 'CANCELLED'],
  VERIFYING: ['COMPLETED', 'READY', 'WAITING_INPUT', 'WAITING_REVIEW', 'BLOCKED', 'FAILED', 'PAUSE_REQUESTED', 'PAUSED', 'CANCELLED'],
  WAITING_INPUT: ['READY', 'RUNNING', 'PAUSE_REQUESTED', 'PAUSED', 'CANCELLED'],
  WAITING_REVIEW: ['COMPLETED', 'READY', 'PAUSE_REQUESTED', 'PAUSED', 'CANCELLED'],
  PAUSE_REQUESTED: ['PAUSED', 'CANCELLED'],
  PAUSED: ['CREATED', 'READY', 'CANCELLED'],
  BLOCKED: ['READY', 'PAUSE_REQUESTED', 'PAUSED', 'CANCELLED'],
  FAILED: [],
  COMPLETED: [],
  CANCELLED: [],
};

const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  PENDING: ['RUNNING', 'WAITING_INPUT', 'WAITING_REVIEW', 'BLOCKED', 'PAUSE_REQUESTED', 'PAUSED', 'FAILED', 'CANCELLED'],
  RUNNING: ['WAITING_INPUT', 'WAITING_REVIEW', 'BLOCKED', 'COMPLETED', 'PAUSE_REQUESTED', 'PAUSED', 'FAILED', 'CANCELLED'],
  WAITING_INPUT: ['RUNNING', 'PAUSE_REQUESTED', 'PAUSED', 'CANCELLED'],
  WAITING_REVIEW: ['RUNNING', 'COMPLETED', 'PAUSE_REQUESTED', 'PAUSED', 'CANCELLED'],
  PAUSE_REQUESTED: ['PAUSED', 'RUNNING', 'CANCELLED'],
  PAUSED: ['PENDING', 'RUNNING', 'CANCELLED'],
  BLOCKED: ['RUNNING', 'WAITING_INPUT', 'WAITING_REVIEW', 'PAUSE_REQUESTED', 'PAUSED', 'FAILED', 'CANCELLED'],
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

export function isWaitingTask(status: TaskStatus): boolean {
  return status === 'WAITING_INPUT' || status === 'WAITING_REVIEW';
}

export function isPausedTask(status: TaskStatus): boolean {
  return status === 'PAUSE_REQUESTED' || status === 'PAUSED';
}
