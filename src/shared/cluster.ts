import type { EventRecord, TaskStatus } from '../core/types.ts';
import type { ExecutionResource } from '../core/resources.ts';

export const CLUSTER_HISTORY_LIMIT = 30;

interface WorkSummary {
  id: string;
  goal: string;
  projectId: string | null;
  updatedAt: string;
}

export interface ClusterExecutor {
  id: string;
  ticketId: string;
  objective: string;
  profile: string;
  status: 'ASSIGNED' | 'RUNNING';
}

export interface ClusterTask extends WorkSummary {
  kind: 'task';
  status: TaskStatus;
  reason: string | null;
  simulated: boolean;
  runnerActive: boolean;
  tickets: { total: number; completed: number; ready: number; verifying: number };
  executors: ClusterExecutor[];
}

export interface ClusterRequest extends WorkSummary {
  kind: 'request';
  status: 'PLANNING' | 'CLARIFY' | 'FAILED' | 'CANCELLED';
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
}
