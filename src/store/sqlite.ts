import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { LeaseBusyError, LeaseLostError, NotFoundError, RunmeldError } from '../core/errors.ts';
import type { EventActor, EventRecord, TaskRecord, TaskSnapshot, TaskState } from '../core/types.ts';
import type { ChannelDetails, Conversation, ConversationSummary } from '../shared/dashboard.ts';
import type { ClusterScope } from '../shared/cluster.ts';
import { readCluster } from './cluster.ts';
import { DEMO_TASK, TASK_CHANNEL } from './scope.ts';

export type EventInput = Pick<EventRecord, 'id' | 'type'> &
  Partial<Pick<EventRecord, 'ticketId' | 'attemptId' | 'payload' | 'actor' | 'source'>>;
type TimedEvent = EventInput & { createdAt: string };

export interface TaskWrite {
  state: TaskState;
  activeRunner: string | null;
  append(event: EventInput): void;
  hasEvent(id: string): boolean;
}

interface TaskRow {
  snapshot: string;
  lease_owner: string | null;
  lease_until: number | null;
}

interface EventRow {
  seq: number;
  id: string;
  task_id: string;
  ticket_id: string | null;
  attempt_id: string | null;
  type: EventRecord['type'];
  actor: EventActor | null;
  source: string | null;
  payload: string;
  created_at: string;
}

function hydrateState(state: TaskState): TaskState {
  state.task.interventionPolicy ??= 'automatic';
  state.requests ??= [];
  state.humanAssignments ??= [];
  state.pauseRequested ??= false;
  state.pauseCheckpoint ??= null;
  for (const ticket of state.tickets) ticket.spec.interventionPolicy ??= state.task.interventionPolicy;
  return state;
}

export class SqliteStore {
  readonly #database: DatabaseSync;

  constructor(path: string) {
    this.#database = new DatabaseSync(path);
    try {
      this.#database.exec('PRAGMA busy_timeout = 2500; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
      this.#database.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
      this.#ensureEventMetadataColumns();
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  close(): void {
    this.#database.close();
  }

  create(state: TaskState, event: EventInput, prefix: readonly TimedEvent[] = []): void {
    this.#transaction(() => {
      const { id, createdAt } = state.task;
      if (this.#find(id)) throw new RunmeldError(`task "${id}" already exists`);
      this.#database.prepare('INSERT INTO tasks (id, snapshot) VALUES (?, ?)').run(id, JSON.stringify(state));
      for (const entry of prefix) this.#append(id, entry.createdAt, entry);
      this.#append(id, createdAt, event);
    });
  }

  read(taskId: string): TaskState {
    return hydrateState(JSON.parse(this.#get(taskId).snapshot) as TaskState);
  }

  findTask(taskId: string): TaskRecord | null {
    const row = this.#find(taskId);
    return row ? hydrateState(JSON.parse(row.snapshot) as TaskState).task : null;
  }

  listConversations(): ConversationSummary[] {
    return this.#database.prepare(`
      SELECT id, json_extract(snapshot, '$.title') AS title, json_extract(snapshot, '$.updatedAt') AS updatedAt
      FROM conversations ORDER BY updatedAt DESC
    `).all() as unknown as ConversationSummary[];
  }

  conversation(id: string): Conversation {
    const row = this.#database.prepare('SELECT snapshot FROM conversations WHERE id = ?').get(id);
    if (!row) throw new NotFoundError('找不到此对话。');
    return JSON.parse(String(row.snapshot)) as Conversation;
  }

  saveConversation(conversation: Conversation): void {
    this.#database.prepare(`
      INSERT INTO conversations (id, snapshot) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot
    `).run(conversation.id, JSON.stringify(conversation));
  }

  list(scope?: 'workspace' | 'examples'): TaskRecord[] {
    const filter = scope ? `WHERE ${scope === 'examples' ? '' : 'NOT '}${DEMO_TASK}` : '';
    const rows = this.#database.prepare(`SELECT json_extract(snapshot, '$.task') AS task FROM tasks ${filter} ORDER BY json_extract(snapshot, '$.task.createdAt'), id`).all();
    return rows.map(({ task }) => JSON.parse(String(task)) as TaskRecord);
  }

  channelTasks(channelId: string): TaskRecord[] {
    const rows = this.#database.prepare(`SELECT json_extract(snapshot, '$.task') AS task FROM tasks
      WHERE ${TASK_CHANNEL} = ? AND NOT ${DEMO_TASK}
      ORDER BY json_extract(snapshot, '$.task.createdAt'), id`).all(channelId);
    return rows.map(({ task }) => JSON.parse(String(task)) as TaskRecord);
  }

  channelDetails(projectId: string): ChannelDetails | undefined {
    const row = this.#database.prepare('SELECT name, description, archived FROM channel_details WHERE project_id = ?').get(projectId);
    if (row) return { name: String(row.name), description: String(row.description), archived: Boolean(row.archived) };
  }

  channelProjectIds(): string[] {
    return (this.#database.prepare('SELECT project_id AS projectId FROM channel_details ORDER BY project_id').all() as unknown as { projectId: string }[])
      .map(({ projectId }) => projectId);
  }

  saveChannelDetails(projectId: string, details: ChannelDetails): void {
    this.#database.prepare(`INSERT INTO channel_details (project_id, name, description, archived) VALUES (?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET name=excluded.name, description=excluded.description, archived=excluded.archived`)
      .run(projectId, details.name, details.description, Number(details.archived));
  }

  cluster(isPlanning: (id: string) => boolean, scope: ClusterScope = { kind: 'workspace' }) {
    return this.#transaction(() => readCluster(this.#database, isPlanning, Date.now(), scope), 'BEGIN');
  }

  inspect(taskId: string): TaskSnapshot {
    return this.#transaction(() => ({ ...this.read(taskId), events: this.#events(taskId) }), 'BEGIN');
  }

  hasActiveRunner(taskId: string, now = Date.now()): boolean {
    const leaseUntil = this.#find(taskId)?.lease_until;
    return typeof leaseUntil === 'number' && leaseUntil > now;
  }

  acquire(taskId: string, owner: string, now: number, duration: number): void {
    this.#get(taskId);
    const result = this.#database.prepare(`
      UPDATE tasks SET lease_owner = ?, lease_until = ?
      WHERE id = ? AND (lease_until IS NULL OR lease_until <= ?)
    `).run(owner, now + duration, taskId, now);
    if (result.changes === 0) throw new LeaseBusyError(`task "${taskId}" has an active runner`);
  }

  renew(taskId: string, owner: string, now: number, duration: number): void {
    const result = this.#database.prepare(`
      UPDATE tasks SET lease_until = ? WHERE id = ? AND lease_owner = ? AND lease_until > ?
    `).run(now + duration, taskId, owner, now);
    if (result.changes === 0) throw new LeaseLostError(`runner lease expired for task "${taskId}"`);
  }

  release(taskId: string, owner: string): void {
    this.#database.prepare('UPDATE tasks SET lease_owner = NULL, lease_until = NULL WHERE id = ? AND lease_owner = ?')
      .run(taskId, owner);
  }

  write<Result>(taskId: string, now: number, owner: string | null, update: (write: TaskWrite) => Result): Result {
    return this.#transaction(() => {
      const row = this.#get(taskId);
      const state = hydrateState(JSON.parse(row.snapshot) as TaskState);
      const activeRunner = row.lease_until !== null && row.lease_until > now
        ? row.lease_owner
        : null;
      if (owner !== null && activeRunner !== owner) {
        throw new LeaseLostError(`runner lease expired for task "${taskId}"`);
      }
      const timestamp = new Date(now).toISOString();
      const result = update({
        state,
        activeRunner,
        append: (event) => this.#append(taskId, timestamp, event),
        hasEvent: (id) => this.#database.prepare('SELECT 1 FROM events WHERE task_id = ? AND id = ?').get(taskId, id) !== undefined,
      });
      if (JSON.stringify(state) !== row.snapshot) {
        state.task.version += 1;
        state.task.updatedAt = timestamp;
        this.#database.prepare('UPDATE tasks SET snapshot = ? WHERE id = ?').run(JSON.stringify(state), taskId);
      }
      return result;
    });
  }

  #find(taskId: string): TaskRow | undefined {
    return this.#database.prepare('SELECT snapshot, lease_owner, lease_until FROM tasks WHERE id = ?')
      .get(taskId) as unknown as TaskRow | undefined;
  }

  #get(taskId: string): TaskRow {
    const row = this.#find(taskId);
    if (!row) throw new NotFoundError(`task "${taskId}" does not exist`);
    return row;
  }

  #append(taskId: string, timestamp: string, event: EventInput): void {
    this.#database.prepare(`
      INSERT INTO events (id, task_id, ticket_id, attempt_id, type, actor, source, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(event.id, taskId, event.ticketId ?? null, event.attemptId ?? null, event.type,
      event.actor ?? null, event.source ?? null, JSON.stringify(event.payload ?? {}), timestamp);
  }

  #events(taskId: string): EventRecord[] {
    const rows = this.#database.prepare('SELECT * FROM events WHERE task_id = ? ORDER BY seq')
      .all(taskId) as unknown as EventRow[];
    return rows.map((row) => ({
      seq: row.seq,
      id: row.id,
      taskId: row.task_id,
      ticketId: row.ticket_id,
      attemptId: row.attempt_id,
      type: row.type,
      actor: row.actor ?? 'system',
      source: row.source ?? 'runmeld',
      payload: JSON.parse(row.payload) as EventRecord['payload'],
      createdAt: row.created_at,
    }));
  }

  #ensureEventMetadataColumns(): void {
    for (const statement of ['ALTER TABLE events ADD COLUMN actor TEXT', 'ALTER TABLE events ADD COLUMN source TEXT']) {
      try { this.#database.exec(statement); } catch (error) {
        if (!(error instanceof Error) || !/duplicate column name/i.test(error.message)) throw error;
      }
    }
  }

  #transaction<Result>(action: () => Result, begin = 'BEGIN IMMEDIATE'): Result {
    this.#database.exec(begin);
    try {
      const result = action();
      this.#database.exec('COMMIT');
      return result;
    } catch (error) {
      this.#database.exec('ROLLBACK');
      throw error;
    }
  }
}
