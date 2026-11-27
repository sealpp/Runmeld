import { selectExecutionProfile } from './execution-assembler.ts';
import { DEFAULT_MOCK_TOKENS } from './types.ts';
import type { Candidate, Profile, TaskState, TicketRecord, TicketSpec } from './types.ts';

const MAX_PARALLEL_READS = 2;

function shareableRead(ticket: TicketSpec | undefined, profile: Profile): boolean {
  return ticket?.mock?.parallelReadOnly === true && !ticket.mock.resources?.writes.length
    && !profile.runtime && profile.mockAssembly?.agent.workspaceAccess !== 'workspace-write';
}

export function ticketAttemptCount(state: TaskState, ticketId: string): number {
  return state.attempts.filter((attempt) => attempt.ticketId === ticketId).length;
}

export function accountedTokens(state: TaskState): number {
  return state.attempts.reduce((total, attempt) => (
    total + (attempt.usage?.totalTokens ?? (attempt.startedAt !== null || attempt.status === 'ASSIGNED' ? attempt.reservedTokens : 0))
  ), 0);
}

export interface RunCandidate extends Candidate {
  profile: Profile;
  reservedTokens: number;
}

export function candidateFor(state: TaskState, ticket: TicketRecord): RunCandidate | undefined {
  const attemptNo = ticketAttemptCount(state, ticket.id) + 1;
  if (attemptNo > ticket.spec.maxAttempts) return undefined;
  const profile = selectExecutionProfile(ticket.spec, state.profiles, attemptNo);
  if (!profile) return undefined;
  return {
    id: `${ticket.id}:${attemptNo}:${profile.id}`,
    action: 'RUN_TICKET',
    ticketId: ticket.id,
    attemptNo,
    profileId: profile.id,
    profile,
    reservedTokens: ticket.spec.mock?.tokensPerAttempt ?? DEFAULT_MOCK_TOKENS,
  };
}

export function legalCandidates(state: TaskState): RunCandidate[] {
  if (state.attempts.length >= state.task.budget.maxAttempts) return [];
  const occupied = state.attempts.filter(({ status }) => status === 'ASSIGNED' || status === 'RUNNING');
  if (occupied.length >= MAX_PARALLEL_READS || occupied.some((attempt) =>
    !shareableRead(state.tickets.find(({ id }) => id === attempt.ticketId)?.spec, attempt.profile))) return [];
  const remaining = (state.task.budget.maxTokens ?? Infinity) - accountedTokens(state);
  return state.tickets.flatMap((ticket) => {
    if (ticket.status !== 'READY') return [];
    const candidate = candidateFor(state, ticket);
    if (!candidate || candidate.reservedTokens > remaining) return [];
    return occupied.length === 0 || shareableRead(ticket.spec, candidate.profile) ? [candidate] : [];
  });
}
