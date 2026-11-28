import { randomUUID } from 'node:crypto';
import { errorMessage, LeaseBusyError, RunmeldError } from '../core/errors.ts';
import { isTerminalTask } from '../core/state-machine.ts';
import type { Controller } from '../core/controller.ts';
import type { AttemptRecord, ProjectBinding, TaskSnapshot } from '../core/types.ts';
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

export class Conversations {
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

  read(id: string): ConversationView {
    const chat = this.#store.conversation(id);
    return { ...chat, turns: chat.turns.map((turn, index) => {
      const task = this.#store.findTask(turn.taskId ?? turn.id);
      const planning = index === chat.turns.length - 1 && this.#planning.has(id) && !task && !turn.reply;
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
    const lastChannel = chat.turns.findLast(({ channelId: value }) => value)?.channelId;
    const legacyChannel = projectId ? this.#channels.get(channelIdForProject(projectId)) : undefined;
    const selectedChannel = channelId === null ? undefined : this.#channels.get(channelId ?? legacyChannel?.id ?? lastChannel) ?? this.#channels.list()[0];
    if (selectedChannel && !selectedChannel.memberIds.includes(requestedBy)) throw new RunmeldError('当前成员无权访问这个项目频道。');
    const lastProject = chat.turns.findLast(({ project }) => project)?.project?.id;
    const project = mode === 'code'
      ? selectedChannel?.project ?? this.#files.bindProject(projectId === null ? undefined : projectId ?? lastProject)
      : selectedChannel?.project;
    const turn: ChatTurn = {
      id: `turn-${randomUUID()}`, requestId: `request-${randomUUID()}`, prompt, mode, channelId: selectedChannel?.id,
      requestedBy, attachments: attachments?.length ? attachments : undefined, project, createdAt: now,
    };
    chat.channelId = selectedChannel?.id;
    const { history, base } = this.#context(chat, project);
    chat.updatedAt = now;
    chat.turns.push(turn);
    this.#store.saveConversation(chat);
    const control = new AbortController();
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(120_000)]);
    const work = (async () => {
      try {
        const startedAt = new Date().toISOString();
        const projectContext = project ? this.#files.projectContext(project, base) : undefined;
        const state = { tasks: project ? this.#store.listProjectTasks(project.id).slice(-12) : [], attachments: turn.attachments };
        const { plan, route, usage, correction } = await makePlan(config, mode, [...history, { user: prompt }], signal, projectContext, state);
        signal.throwIfAborted();
        turn.planner = { model: planner.model, reportedModel: usage.reportedModel, totalTokens: usage.totalTokens };
        if (plan.kind === 'clarify') turn.reply = { kind: 'clarify', text: plan.question };
        else {
          const parentTaskId = route.action === 'continue_task' || route.action === 'change_task' ? route.targetTaskId : undefined;
          if ((route.action === 'continue_task' || route.action === 'change_task' || route.action === 'stop_task') && !route.targetTaskId) {
            throw new RunmeldError('入口判断缺少目标任务，请重新描述要继续或修改的事务。');
          }
          if (route.action === 'attach_ticket') throw new RunmeldError('当前版本请使用“继续任务”处理后续要求，暂不支持直接附加到 Ticket。');
          if (route.action === 'stop_task') {
            const target = route.targetTaskId && this.#store.findTask(route.targetTaskId);
            if (!target || (selectedChannel && target.channelId !== selectedChannel.id)) throw new RunmeldError('入口判定的停止目标不属于当前项目频道。');
            this.#controller.cancel(target.id);
            turn.taskId = target.id;
            turn.reply = { kind: 'cancelled', text: '已请求停止目标任务。' };
            return;
          }
          if (parentTaskId) {
            const parent = this.#store.findTask(parentTaskId);
            if (!parent || (selectedChannel && parent.channelId !== selectedChannel.id) || parent.project?.id !== project?.id) {
              throw new RunmeldError('入口判定的任务不属于当前项目频道。');
            }
          }
          const task = this.#controller.create({
            ...plan.taskSpec, id: turn.id, project, baseDelivery: base?.delivery, request: prompt, requestId: turn.requestId,
            attachments: turn.attachments,
            channelId: selectedChannel?.id, requestedBy: turn.requestedBy, parentTaskId,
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
    return this.read(chat.id);
  }

  cancel(id: string): ConversationView {
    const chat = this.#store.conversation(id);
    this.#planning.get(id)?.control.abort();
    const last = chat.turns.at(-1);
    const task = last && this.#store.findTask(last.taskId ?? last.id);
    if (task && !isTerminalTask(task.status)) this.#controller.cancel(task.id);
    return this.read(id);
  }

  async close(): Promise<void> {
    const jobs = [...this.#planning.values()];
    jobs.forEach(({ control }) => control.abort());
    await Promise.allSettled(jobs.map(({ work }) => work));
  }

  #context(chat: Conversation, project?: ProjectBinding) {
    const accepted = (turn: ChatTurn) => {
      const taskId = turn.taskId ?? turn.id;
      return this.#store.findTask(taskId)?.status === 'COMPLETED' ? finalAttempt(this.#store.inspect(taskId)) : undefined;
    };
    const scoped = project ? chat.turns.filter((turn) => turn.project?.id === project.id && turn.project.revision === project.revision) : chat.turns;
    const previous = project ? scoped.findLast((turn) => this.#store.findTask(turn.id)?.status === 'COMPLETED') : undefined;
    const base = previous && accepted(previous);
    const lastTurn = scoped.at(-1);
    const history = lastTurn?.reply?.kind === 'clarify' ? [{
      user: lastTurn.prompt.slice(0, 2500), assistant: lastTurn.reply.text,
    }] : [];
    return { history, base: base?.result ? { delivery: { taskId: base.taskId, attemptId: base.id }, artifacts: base.result.artifacts } : undefined };
  }
}
