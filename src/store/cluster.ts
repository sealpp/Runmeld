import type { DatabaseSync } from 'node:sqlite';
import { isTerminalTask } from '../core/state-machine.ts';
import type { TaskState, TaskStatus, TicketStatus } from '../core/types.ts';
import { CLUSTER_HISTORY_LIMIT } from '../shared/cluster.ts';
import type { ChannelActivity, ClusterEvent, ClusterExecutor, ClusterRequest, ClusterScope, ClusterSnapshot, ClusterTask } from '../shared/cluster.ts';
import { DEMO_TASK, TASK_CHANNEL, turnChannel } from './scope.ts';

const taskIndex = (predicate: string) => `
  WITH scoped AS (
    SELECT id, json_extract(snapshot, '$.task.status') AS status, json_extract(snapshot, '$.task.updatedAt') AS updatedAt
    FROM tasks WHERE ${predicate}
  ), visible AS (
    SELECT id FROM scoped WHERE status NOT IN ('COMPLETED','FAILED','CANCELLED')
    UNION ALL SELECT id FROM (
      SELECT id FROM scoped WHERE status IN ('COMPLETED','FAILED','CANCELLED') ORDER BY updatedAt DESC, id LIMIT ?
    )
  )
  SELECT tasks.id, snapshot AS rawSnapshot, json_extract(snapshot, '$.task.goal') AS goal, json_extract(snapshot, '$.task.status') AS status,
    json_extract(snapshot, '$.task.statusReason') AS reason, json_extract(snapshot, '$.task.updatedAt') AS updatedAt,
    json_extract(snapshot, '$.task.project.id') AS projectId, ${TASK_CHANNEL} AS channelId, lease_until AS leaseUntil,
    (SELECT json_group_array(json_extract(value, '$.status')) FROM json_each(snapshot, '$.tickets')) AS ticketStates,
    (SELECT json_group_array(json_object('id', json_extract(a.value, '$.id'), 'ticketId', json_extract(a.value, '$.ticketId'),
      'objective', json_extract(t.value, '$.spec.objective'), 'status', json_extract(a.value, '$.status'),
      'profile', coalesce(json_extract(a.value, '$.profile.runtime.model'), json_extract(a.value, '$.profile.mockAssembly.agent.name'), json_extract(a.value, '$.profile.id'))))
      FROM json_each(snapshot, '$.attempts') AS a JOIN json_each(snapshot, '$.tickets') AS t ON json_extract(t.value, '$.id') = json_extract(a.value, '$.ticketId')
      WHERE json_extract(a.value, '$.status') IN ('ASSIGNED','RUNNING')) AS workers
  FROM visible JOIN tasks USING(id)`;

type TaskRow = Pick<ClusterTask, 'id' | 'goal' | 'reason' | 'updatedAt' | 'projectId' | 'channelId'> & {
  rawSnapshot: string; status: TaskStatus; leaseUntil: number | null; ticketStates: string; workers: string;
};

function clip(value: unknown, limit = 260): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function summarizeTask(row: TaskRow, now: number, simulated: boolean): ClusterTask {
  const { leaseUntil, ticketStates, workers, rawSnapshot: _rawSnapshot, ...task } = row;
  const states: TicketStatus[] = JSON.parse(ticketStates);
  const state = JSON.parse(row.rawSnapshot) as TaskState;
  const ticketDetails = state.tickets.map((ticket) => {
    const attempt = state.attempts.findLast(({ ticketId }) => ticketId === ticket.id);
    return {
      id: ticket.id, objective: ticket.spec.objective, status: ticket.status, reason: ticket.statusReason,
      feedback: clip(attempt?.result?.summary ?? attempt?.result?.output), attemptStatus: attempt?.status ?? null,
    };
  });
  const feedbackAttempt = state.attempts.findLast(({ result }) => result?.summary || result?.output);
  const runnerActive = !isTerminalTask(task.status) && (leaseUntil ?? 0) > now;
  return { ...task, kind: 'task', simulated, runnerActive,
    tickets: { total: states.length, completed: states.filter((state) => state === 'COMPLETED').length,
      ready: states.filter((state) => state === 'READY').length, verifying: states.filter((state) => state === 'VERIFYING').length },
    ticketDetails, feedback: clip(feedbackAttempt?.result?.summary ?? feedbackAttempt?.result?.output),
    executors: runnerActive ? JSON.parse(workers) as ClusterExecutor[] : [],
  };
}

function requestStatus(reply: string | null, planning: boolean): ClusterRequest['status'] {
  if (reply === 'clarify') return 'CLARIFY';
  if (reply === 'cancelled') return 'CANCELLED';
  return !reply && planning ? 'PLANNING' : 'FAILED';
}

function channelActivity(database: DatabaseSync, channelId: string, isPlanning: (id: string) => boolean): ChannelActivity[] {
  const rows = database.prepare(`
    SELECT conversations.id AS conversationId, turn.value ->> '$.id' AS id, turn.value ->> '$.prompt' AS prompt,
      turn.value ->> '$.createdAt' AS createdAt, coalesce(json_array_length(turn.value, '$.attachments'), 0) AS attachmentCount,
      turn.value ->> '$.reply' AS replyJson, turn.key = json_array_length(conversations.snapshot, '$.turns') - 1 AS latest,
      tasks.id AS taskId, tasks.snapshot ->> '$.task.status' AS taskStatus
    FROM conversations JOIN json_each(conversations.snapshot, '$.turns') AS turn
    LEFT JOIN tasks ON tasks.id = coalesce(turn.value ->> '$.taskId', turn.value ->> '$.id')
    WHERE ${turnChannel('turn.value')} = ? ORDER BY createdAt DESC, id DESC LIMIT ?`).all(channelId, CLUSTER_HISTORY_LIMIT) as unknown as
    (Omit<ChannelActivity, 'latest' | 'reply' | 'status'> & { latest: number; replyJson: string | null; taskStatus: TaskStatus | null })[];
  return rows.map(({ latest, replyJson, taskStatus, ...item }) => {
    const reply: ChannelActivity['reply'] = replyJson ? JSON.parse(replyJson) : null;
    const status = !latest && reply?.kind === 'clarify' ? 'ANSWERED' : requestStatus(reply?.kind ?? null, Boolean(latest) && isPlanning(item.conversationId));
    return { ...item, latest: Boolean(latest), reply, status: taskStatus ?? status };
  });
}

function readRequests(database: DatabaseSync, isPlanning: (id: string) => boolean, channelId?: string) {
  const requests = database.prepare(`
    WITH latest AS (SELECT id AS conversationId, json_extract(snapshot, '$.turns[#-1]') AS turn FROM conversations)
    SELECT conversationId, json_extract(turn, '$.id') AS id,
      json_extract(turn, '$.project.id') AS projectId, ${turnChannel('turn')} AS channelId, json_extract(turn, '$.createdAt') AS updatedAt,
      json_extract(turn, '$.reply.kind') AS reply
    FROM latest WHERE turn IS NOT NULL AND (? IS NULL OR ${turnChannel('turn')} = ?) AND NOT EXISTS (SELECT 1 FROM tasks
      WHERE tasks.id = coalesce(json_extract(turn, '$.taskId'), json_extract(turn, '$.id')))
    ORDER BY updatedAt DESC`).all(channelId ?? null, channelId ?? null) as unknown as (Pick<ClusterRequest, 'conversationId' | 'id' | 'projectId' | 'channelId' | 'updatedAt'> & { reply: string | null })[];
  const intake = requests.map(({ reply, ...request }): ClusterRequest => {
    const status = requestStatus(reply, isPlanning(request.conversationId));
    const goal = request.projectId ? `${request.projectId} 的请求` : '工作区请求';
    return { ...request, kind: 'request', goal, status };
  });
  let endedRequests = 0;
  return intake.filter(({ status }) => status === 'PLANNING' || status === 'CLARIFY' || endedRequests++ < CLUSTER_HISTORY_LIMIT);
}

export function readCluster(database: DatabaseSync, isPlanning: (id: string) => boolean, now: number, scope: ClusterScope): ClusterSnapshot {
  const channelId = scope.kind === 'channel' ? scope.id : undefined;
  const samples = scope.kind === 'examples';
  const source = samples ? DEMO_TASK : `NOT ${DEMO_TASK}`;
  const predicate = channelId ? `${source} AND ${TASK_CHANNEL} = ?` : source;
  const bindings = channelId ? [channelId] : [];
  const rows = database.prepare(taskIndex(predicate)).all(...bindings, CLUSTER_HISTORY_LIMIT) as unknown as TaskRow[];
  const tasks = rows.map((row) => summarizeTask(row, now, samples));
  const requests = samples ? [] : readRequests(database, isPlanning, channelId);
  const events = database.prepare(`SELECT seq, task_id AS taskId, ticket_id AS ticketId, type, created_at AS createdAt,
      json_extract(payload, '$.resource') AS resource, json_extract(payload, '$.access') AS access
    FROM events WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT 48`)
    .all(JSON.stringify(tasks.map(({ id }) => id))) as unknown as ClusterEvent[];
  return { observedAt: new Date(now).toISOString(), items: [...tasks, ...requests], events,
    ...(channelId ? { activity: channelActivity(database, channelId, isPlanning) } : {}) };
}
