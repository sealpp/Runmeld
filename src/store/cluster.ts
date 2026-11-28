import type { DatabaseSync } from 'node:sqlite';
import { isTerminalTask } from '../core/state-machine.ts';
import type { TaskStatus, TicketStatus } from '../core/types.ts';
import { CLUSTER_HISTORY_LIMIT } from '../shared/cluster.ts';
import type { ClusterEvent, ClusterExecutor, ClusterRequest, ClusterSnapshot, ClusterTask } from '../shared/cluster.ts';

const TASK_INDEX = `
  WITH visible AS (
    SELECT id FROM tasks WHERE json_extract(snapshot, '$.task.status') NOT IN ('COMPLETED','FAILED','CANCELLED')
    UNION ALL SELECT id FROM (
      SELECT id FROM tasks WHERE json_extract(snapshot, '$.task.status') IN ('COMPLETED','FAILED','CANCELLED')
      ORDER BY json_extract(snapshot, '$.task.updatedAt') DESC, id LIMIT ?
    )
  )
  SELECT tasks.id, json_extract(snapshot, '$.task.goal') AS goal, json_extract(snapshot, '$.task.status') AS status,
    json_extract(snapshot, '$.task.statusReason') AS reason, json_extract(snapshot, '$.task.updatedAt') AS updatedAt,
    json_extract(snapshot, '$.task.project.id') AS projectId, lease_until AS leaseUntil,
    NOT EXISTS (SELECT 1 FROM json_each(snapshot, '$.profiles') WHERE json_type(value, '$.runtime') = 'object') AS simulated,
    (SELECT json_group_array(json_extract(value, '$.status')) FROM json_each(snapshot, '$.tickets')) AS ticketStates,
    (SELECT json_group_array(json_object('id', json_extract(a.value, '$.id'), 'ticketId', json_extract(a.value, '$.ticketId'),
      'objective', json_extract(t.value, '$.spec.objective'), 'status', json_extract(a.value, '$.status'),
      'profile', coalesce(json_extract(a.value, '$.profile.runtime.model'), json_extract(a.value, '$.profile.mockAssembly.agent.name'), json_extract(a.value, '$.profile.id'))))
      FROM json_each(snapshot, '$.attempts') AS a JOIN json_each(snapshot, '$.tickets') AS t ON json_extract(t.value, '$.id') = json_extract(a.value, '$.ticketId')
      WHERE json_extract(a.value, '$.status') IN ('ASSIGNED','RUNNING')) AS workers
  FROM visible JOIN tasks USING(id)`;

type TaskRow = Pick<ClusterTask, 'id' | 'goal' | 'reason' | 'updatedAt' | 'projectId'> & {
  status: TaskStatus; leaseUntil: number | null; simulated: number; ticketStates: string; workers: string;
};

function summarizeTask(row: TaskRow, now: number): ClusterTask {
  const { leaseUntil, simulated, ticketStates, workers, ...task } = row;
  const states: TicketStatus[] = JSON.parse(ticketStates);
  const runnerActive = !isTerminalTask(task.status) && (leaseUntil ?? 0) > now;
  return { ...task, kind: 'task', simulated: Boolean(simulated), runnerActive,
    tickets: { total: states.length, completed: states.filter((state) => state === 'COMPLETED').length,
      ready: states.filter((state) => state === 'READY').length, verifying: states.filter((state) => state === 'VERIFYING').length },
    executors: runnerActive ? JSON.parse(workers) as ClusterExecutor[] : [],
  };
}

export function readCluster(database: DatabaseSync, isPlanning: (id: string) => boolean, now: number): ClusterSnapshot {
  const rows = database.prepare(TASK_INDEX).all(CLUSTER_HISTORY_LIMIT) as unknown as TaskRow[];
  const tasks = rows.map((row) => summarizeTask(row, now));
  const requests = database.prepare(`
    WITH latest AS (SELECT id AS conversationId, json_extract(snapshot, '$.turns[#-1]') AS turn FROM conversations)
    SELECT conversationId, json_extract(turn, '$.id') AS id,
      json_extract(turn, '$.project.id') AS projectId, json_extract(turn, '$.createdAt') AS updatedAt,
      json_extract(turn, '$.reply.kind') AS reply
    FROM latest WHERE turn IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks
      WHERE tasks.id = coalesce(json_extract(turn, '$.taskId'), json_extract(turn, '$.id')))
    ORDER BY updatedAt DESC`).all() as unknown as (Pick<ClusterRequest, 'conversationId' | 'id' | 'projectId' | 'updatedAt'> & { reply: string | null })[];
  const intake = requests.map(({ reply, ...request }): ClusterRequest => {
    const status = reply === 'clarify' ? 'CLARIFY' : reply === 'cancelled' ? 'CANCELLED'
      : !reply && isPlanning(request.conversationId) ? 'PLANNING' : 'FAILED';
    const goal = request.projectId ? `${request.projectId} 的请求` : '工作区请求';
    return { ...request, kind: 'request', goal, status };
  });
  let endedRequests = 0;
  const visibleRequests = intake.filter(({ status }) => status === 'PLANNING' || status === 'CLARIFY' || endedRequests++ < CLUSTER_HISTORY_LIMIT);
  const events = database.prepare(`SELECT seq, task_id AS taskId, ticket_id AS ticketId, type, created_at AS createdAt,
      json_extract(payload, '$.resource') AS resource, json_extract(payload, '$.access') AS access
    FROM events ORDER BY seq DESC LIMIT 48`).all() as unknown as ClusterEvent[];
  return { observedAt: new Date(now).toISOString(), items: [...tasks, ...visibleRequests], events };
}
