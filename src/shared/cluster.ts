import type { EventRecord, TaskStatus, TicketStatus } from '../core/types.ts';
import type { ExecutionResource } from '../core/resources.ts';
import type { RequestMode } from '../core/types.ts';
import type { ChatTurn } from './dashboard.ts';

export const CLUSTER_HISTORY_LIMIT = 30;
export type ClusterScope = { kind: 'workspace' | 'examples' } | { kind: 'channel'; id: string };

export interface ChannelActivity {
  id: string;
  conversationId: string;
  prompt: string;
  createdAt: string;
  attachmentCount: number;
  taskId: string | null;
  taskStatus: TaskStatus | null;
  requestMode?: RequestMode | null;
  targetTicketId?: string | null;
  status: TaskStatus | ClusterRequest['status'] | 'ANSWERED';
  reply: NonNullable<ChatTurn['reply']> | null;
  latest: boolean;
}

interface WorkSummary {
  id: string;
  goal: string;
  projectId: string | null;
  channelId: string | null;
  updatedAt: string;
}

export interface ClusterExecutor {
  id: string;
  ticketId: string;
  objective: string;
  profile: string;
  status: 'ASSIGNED' | 'RUNNING';
}

export interface ClusterTicket {
  id: string;
  objective: string;
  status: TicketStatus;
  reason: string | null;
  feedback: string | null;
  attemptStatus: string | null;
}

export interface ClusterTask extends WorkSummary {
  kind: 'task';
  status: TaskStatus;
  reason: string | null;
  simulated: boolean;
  runnerActive: boolean;
  tickets: { total: number; completed: number; ready: number; verifying: number };
  ticketDetails: ClusterTicket[];
  feedback: string | null;
  executors: ClusterExecutor[];
}

export interface ClusterRequest extends WorkSummary {
  kind: 'request';
  status: 'PLANNING' | 'CLARIFY' | 'RETRY_WAIT' | 'ACCEPTED' | 'IGNORED' | 'REJECTED' | 'FAILED' | 'CANCELLED';
  conversationId: string;
}

export type ClusterItem = ClusterTask | ClusterRequest;
export interface ClusterEvent extends Pick<EventRecord, 'seq' | 'taskId' | 'ticketId' | 'type' | 'createdAt'> {
  resource: ExecutionResource | null;
  access: 'read' | 'write' | null;
}

export interface ClusterSnapshot {
  observedAt: string;
  items: ClusterItem[];
  events: ClusterEvent[];
  activity?: ChannelActivity[];
}
