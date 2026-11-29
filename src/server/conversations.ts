import { randomUUID } from 'node:crypto';
import { errorMessage, LeaseBusyError, RunmeldError } from '../core/errors.ts';
import { isTerminalTask } from '../core/state-machine.ts';
import type { Controller } from '../core/controller.ts';
import type { AttemptRecord, TaskSnapshot } from '../core/types.ts';
import { LOCAL_MEMBER_ID } from '../shared/dashboard.ts';
import type { AttachmentRef, ChatMode, ChatTurn, Conversation, ConversationView } from '../shared/dashboard.ts';
import type { SqliteStore } from '../store/sqlite.ts';
import type { ProjectFiles } from './artifacts.ts';
import { channelIdForProject } from './channels.ts';
import type { ChannelRegistry } from './channels.ts';
import { makePlan } from './planner.ts';
import type { ProviderConfig } from './settings.ts';

export function finalAttempt(state: TaskSnapshot): AttemptRecord | undefined {
  const output = state.task.outputTicketId;
  if (state.task.status !== 'COMPLETED' || !output) return undefined;
  return state.attempts.findLast(({ ticketId, status }) => ticketId === output && status === 'SUCCEEDED');
}

function channelOf(record: { channelId?: string; project?: { id: string } } | undefined) {
  return record?.channelId ?? (record?.project && channelIdForProject(record.project.id));
}

export class RequestThreads {
  readonly #store: SqliteStore;
  readonly #planning = new Map<string, { control: AbortController; work: Promise<void> }>();
  readonly #controller: Controller;
  readonly #files: ProjectFiles;
  readonly #channels: ChannelRegistry;
  readonly #start: (taskId: string, config: ProviderConfig) => void;

  constructor(store: SqliteStore, controller: Controller, files: ProjectFiles, channels: ChannelRegistry, start: (taskId: string, config: ProviderConfig) => void) {
    this.#store = store;
    this.#controller = controller;
    this.#files = files;
    this.#channels = channels;
    this.#start = start;
  }

  read(id: string, channelId?: string): ConversationView {
    const chat = this.#store.conversation(id);
    const scoped = channelId ? chat.turns.filter((turn) => channelOf(turn) === channelId) : chat.turns;
    if (channelId && !scoped.length) throw new RunmeldError('这条输入记录属于另一个频道。');
    return { ...chat, channelId: channelId ?? channelOf(chat.turns.at(-1)), ...(channelId ? { title: scoped[0]!.prompt.slice(0, 55) } : {}), turns: scoped.map((turn) => {
      const task = this.#store.findTask(turn.taskId ?? turn.id);
      const planning = turn === chat.turns.at(-1) && this.#planning.has(id) && !task && !turn.reply;
      const reply = !planning && !task && !turn.reply ? { kind: 'error' as const, text: '上一轮规划在服务重启前中断。可以重新发送需求。' } : turn.reply;
      return { ...turn, task, planning, reply };
    }) };
  }

  isPlanning(id: string): boolean {
    return this.#planning.has(id);
  }

  send(id: string | undefined, prompt: string, mode: ChatMode, config: ProviderConfig, channelId?: string | null, projectId?: string | null, requestedBy = LOCAL_MEMBER_ID, attachments?: AttachmentRef[]): ConversationView {
    const { planner, codex } = config.models;
    if (!planner || (mode === 'code' && !codex)) {
      throw new RunmeldError(mode === 'code' ? '请先在服务商设置选择 Planner 和 Codex 模型。' : '请先在服务商设置选择 Planner 模型。');
    }
    const now = new Date().toISOString();
    const chat: Conversation = id ? this.#store.conversation(id) : {
      id: `chat-${randomUUID()}`, title: prompt.replace(/\s+/g, ' ').slice(0, 55), updatedAt: now, turns: [],
    };
    const last = chat.turns.at(-1);
    if (this.#planning.has(chat.id) || (last && this.#store.hasActiveRunner(last.id))) {
      throw new LeaseBusyError('此对话正在处理上一条需求。');
    }
    const lastChannel = channelOf(last);
    if (channelId === null || (channelId && projectId && channelIdForProject(projectId) !== channelId)) throw new RunmeldError('频道和项目绑定不一致。');
    const target = channelId ?? (projectId ? channelIdForProject(projectId) : lastChannel);
    const selectedChannel = this.#channels.forPosting(target, requestedBy);
    if (channelId && lastChannel && lastChannel !== channelId) throw new RunmeldError('这条输入记录属于另一个频道。');
    const project = this.#files.bindProject(selectedChannel.project.id);
    const turn: ChatTurn = {
      id: `turn-${randomUUID()}`, requestId: `request-${randomUUID()}`, threadId: chat.id, kind: 'request', prompt, mode, channelId: selectedChannel.id,
      requestedBy, attachments: attachments?.length ? attachments : undefined, project, createdAt: now,
    };
    chat.channelId = selectedChannel.id;
    const previous = lastChannel === selectedChannel.id && last?.project?.revision === project.revision ? last : undefined;
    const history = previous?.reply?.kind === 'clarify' ? [{ user: previous.prompt.slice(0, 2500), assistant: previous.reply.text }] : [];
    chat.updatedAt = now;
    chat.turns.push(turn);
    this.#store.saveConversation(chat);
    const control = new AbortController();
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(120_000)]);
    const work = (async () => {
      try {
        const startedAt = new Date().toISOString();
        const projectContext = this.#files.projectContext(project);
        const state = { tasks: this.#store.channelTasks(selectedChannel.id).slice(-12).map(({ id, goal, status }) => ({ id, goal, status })),
          replyToTaskId: previous?.taskId, attachments: turn.attachments };
        const { plan, route, usage, correction } = await makePlan(config, mode, [...history, { user: prompt }], signal, projectContext, state);
        signal.throwIfAborted();
        turn.planner = { model: planner.model, reportedModel: usage.reportedModel, totalTokens: usage.totalTokens };
        turn.route = route;
        turn.requestMode = route.action === 'create_task' ? 'create' : route.action === 'continue_task' ? 'continue' : route.action === 'change_task' ? 'change' : route.action === 'attach_ticket' ? 'attach' : route.action === 'ask_clarification' ? 'clarify' : route.action === 'pause_task' ? 'pause' : route.action === 'stop_task' ? 'stop' : 'ignore';
        if (plan.kind === 'clarify') turn.reply = { kind: 'clarify', text: plan.question };
        else {
          const parentTaskId = route.action === 'continue_task' || route.action === 'change_task' ? route.targetTaskId : undefined;
          if ((route.action === 'continue_task' || route.action === 'change_task' || route.action === 'stop_task' || route.action === 'pause_task') && !route.targetTaskId) {
            throw new RunmeldError('入口判断缺少目标任务，请重新描述要继续或修改的事务。');
          }
          if (route.action === 'attach_ticket') throw new RunmeldError('当前版本请使用“继续任务”处理后续要求，暂不支持直接附加到 Ticket。');
          if (route.action === 'stop_task') {
            const target = route.targetTaskId && this.#store.findTask(route.targetTaskId);
            if (!target || channelOf(target) !== selectedChannel.id) throw new RunmeldError('入口判定的停止目标不属于当前项目频道。');
            this.#controller.cancel(target.id);
            turn.taskId = target.id;
            turn.reply = { kind: 'cancelled', text: '已请求停止目标任务。' };
            return;
          }
          if (route.action === 'pause_task') {
            const target = route.targetTaskId && this.#store.findTask(route.targetTaskId);
            if (!target || channelOf(target) !== selectedChannel.id) throw new RunmeldError('入口判定的暂停目标不属于当前项目频道。');
            this.#controller.pause(target.id);
            turn.taskId = target.id;
            turn.reply = { kind: 'cancelled', text: '已请求暂停目标任务。' };
            return;
          }
          if (route.action === 'ignore_request') {
            turn.reply = { kind: 'cancelled', text: '这条请求已记录，暂未启动任务。' };
            return;
          }
          let baseDelivery;
          if (parentTaskId) {
            const parent = this.#store.findTask(parentTaskId);
            if (!parent || channelOf(parent) !== selectedChannel.id || parent.project?.id !== project.id) {
              throw new RunmeldError('入口判定的任务不属于当前项目频道。');
            }
            if (parent.project.revision !== project.revision) throw new RunmeldError('目标任务的项目基线已变化，请重新说明本次变更。');
            const accepted = finalAttempt(this.#store.inspect(parentTaskId));
            if (accepted?.profile.runtime?.adapter === 'codex') baseDelivery = { taskId: parentTaskId, attemptId: accepted.id };
          }
          const task = this.#controller.create({
            ...plan.taskSpec, id: turn.id, project, baseDelivery, request: prompt, requestId: turn.requestId,
            threadId: chat.id,
            requestMode: route.action === 'create_task' ? 'create' : route.action === 'continue_task' ? 'continue' : route.action === 'change_task' ? 'change' : 'create',
            attachments: turn.attachments,
            channelId: selectedChannel.id, requestedBy: turn.requestedBy, parentTaskId,
          }, { source: 'conversation', input: prompt, receivedAt: turn.createdAt, startedAt, model: planner.model, reportedModel: usage.reportedModel, correction, route });
          turn.taskId = task.id;
          this.#start(task.id, config);
        }
      } catch (error) {
        turn.reply = control.signal.aborted ? { kind: 'cancelled', text: '已停止规划。' } : {
          kind: 'error', text: signal.aborted ? 'Planner 请求超时。' : errorMessage(error),
        };
      } finally {
        this.#planning.delete(chat.id);
        this.#store.saveConversation(chat);
      }
    })();
    this.#planning.set(chat.id, { control, work });
    return this.read(chat.id, channelId ?? undefined);
  }

  cancel(id: string, channelId?: string): ConversationView {
    const chat = this.#store.conversation(id);
    const last = chat.turns.at(-1);
    if (channelId && channelOf(last) !== channelId) throw new RunmeldError('这条输入记录属于另一个频道。');
    this.#planning.get(id)?.control.abort();
    const task = last && this.#store.findTask(last.taskId ?? last.id);
    if (task && !isTerminalTask(task.status)) this.#controller.cancel(task.id);
    return this.read(id, channelId);
  }

  async close(): Promise<void> {
    const jobs = [...this.#planning.values()];
    jobs.forEach(({ control }) => control.abort());
    await Promise.allSettled(jobs.map(({ work }) => work));
  }

}

export { RequestThreads as Conversations };
