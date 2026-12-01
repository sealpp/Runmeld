import { randomUUID } from 'node:crypto';
import { errorMessage, LeaseBusyError, RunmeldError } from '../core/errors.ts';
import { isTerminalTask } from '../core/state-machine.ts';
import type { Controller } from '../core/controller.ts';
import type { AttemptRecord, RequestMode, TaskSnapshot } from '../core/types.ts';
import { LOCAL_MEMBER_ID } from '../shared/dashboard.ts';
import type { AttachmentRef, ChatMode, ChatTurn, Conversation, ConversationView, PlannerAttempt, PlannerContextSurface } from '../shared/dashboard.ts';
import type { SqliteStore } from '../store/sqlite.ts';
import type { ProjectFiles } from './artifacts.ts';
import { channelIdForProject } from './channels.ts';
import type { ChannelRegistry } from './channels.ts';
import { makePlan } from './planner.ts';
import type { ProviderConfig } from './settings.ts';
import type { WebGuidanceProvider } from './web-guidance.ts';

export function finalAttempt(state: TaskSnapshot): AttemptRecord | undefined {
  const output = state.task.outputTicketId;
  if (state.task.status !== 'COMPLETED' || !output) return undefined;
  return state.attempts.findLast(({ ticketId, status }) => ticketId === output && status === 'SUCCEEDED');
}

function channelOf(record: { channelId?: string; project?: { id: string } } | undefined) {
  return record?.channelId ?? (record?.project && channelIdForProject(record.project.id));
}

function requestMode(action: string): RequestMode {
  if (action === 'create_task') return 'create';
  if (action === 'continue_task') return 'continue';
  if (action === 'change_task') return 'change';
  if (action === 'attach_ticket') return 'attach';
  if (action === 'ask_clarification') return 'clarify';
  if (action === 'pause_task') return 'pause';
  if (action === 'stop_task') return 'stop';
  return 'ignore';
}

function plannerFailure(error: unknown, signal: AbortSignal): { code: string; retryable: boolean; summary: string } {
  const message = errorMessage(error);
  if (signal.reason?.name === 'TimeoutError' || /timeout|timed out|超时/i.test(message)) {
    return { code: 'planner_timeout', retryable: true, summary: 'Planner 请求超时。' };
  }
  if (/连接模型服务失败|HTTP (408|425|429|5\d\d)|网关请求超时|network|fetch|ECONN|socket|模型服务返回了空响应|模型接口需要返回有效的 JSON|模型未返回完整/i.test(message)) {
    return { code: 'planner_provider_unavailable', retryable: true, summary: message || '模型服务暂时不可用。' };
  }
  return { code: 'planner_error', retryable: false, summary: message || 'Planner 无法处理这条请求。' };
}

export class RequestThreads {
  readonly #store: SqliteStore;
  readonly #planning = new Map<string, { control: AbortController; work: Promise<void> }>();
  readonly #controller: Controller;
  readonly #files: ProjectFiles;
  readonly #channels: ChannelRegistry;
  readonly #start: (taskId: string, config: ProviderConfig) => void;
  readonly #guidance?: WebGuidanceProvider;

  constructor(store: SqliteStore, controller: Controller, files: ProjectFiles, channels: ChannelRegistry, start: (taskId: string, config: ProviderConfig) => void, guidance?: WebGuidanceProvider) {
    this.#store = store;
    this.#controller = controller;
    this.#files = files;
    this.#channels = channels;
    this.#start = start;
    this.#guidance = guidance;
  }

  read(id: string, channelId?: string): ConversationView {
    const chat = this.#store.conversation(id);
    const scoped = channelId ? chat.turns.filter((turn) => channelOf(turn) === channelId) : chat.turns;
    if (channelId && !scoped.length) throw new RunmeldError('这条输入记录属于另一个频道。');
    return { ...chat, channelId: channelId ?? channelOf(chat.turns.at(-1)), ...(channelId ? { title: scoped[0]!.prompt.slice(0, 55) } : {}), turns: scoped.map((turn) => {
      const task = this.#store.findTask(turn.taskId ?? turn.id);
      const planning = turn === chat.turns.at(-1) && this.#planning.has(id) && !task && !turn.reply;
      const interrupted = !planning && !task && !turn.reply && turn.requestStatus === 'ROUTING';
      const reply = interrupted ? { kind: 'error' as const, text: '上一轮规划在服务重启前中断。可以重新发送或重试。', retryable: true, errorCode: 'planner_interrupted' } : !planning && !task && !turn.reply ? { kind: 'error' as const, text: '上一轮规划未完成。可以重新发送需求。', retryable: turn.requestStatus === 'RETRY_WAIT', errorCode: 'planner_incomplete' } : turn.reply;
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
    if (this.#planning.has(chat.id) || (last && this.#store.hasActiveRunner(last.taskId ?? last.id))) {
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
    chat.updatedAt = now;
    chat.turns.push(turn);
    this.#store.saveConversation(chat);
    this.#beginPlanning(chat, turn, config, selectedChannel, project, previous);
    return this.read(chat.id, channelId ?? undefined);
  }

  retry(id: string, config: ProviderConfig, channelId?: string): ConversationView {
    const chat = this.#store.conversation(id);
    const turn = chat.turns.at(-1);
    if (!turn) throw new RunmeldError('没有可重试的请求。');
    if (channelId && channelOf(turn) !== channelId) throw new RunmeldError('这条输入记录属于另一个频道。');
    if (this.#planning.has(chat.id) || (turn.taskId && this.#store.hasActiveRunner(turn.taskId))) throw new LeaseBusyError('此对话正在处理上一条需求。');
    if (!turn.reply?.retryable && turn.requestStatus !== 'RETRY_WAIT' && turn.requestStatus !== 'ROUTING') throw new RunmeldError('当前请求不支持重试。');
    const selectedChannel = this.#channels.forPosting(channelOf(turn), turn.requestedBy ?? LOCAL_MEMBER_ID);
    const project = this.#files.bindProject(selectedChannel.project.id);
    const previous = chat.turns.at(-2);
    delete turn.reply;
    delete turn.planner;
    delete turn.route;
    delete turn.requestMode;
    delete turn.taskId;
    turn.requestStatus = 'ROUTING';
    chat.updatedAt = new Date().toISOString();
    this.#store.saveConversation(chat);
    this.#beginPlanning(chat, turn, config, selectedChannel, project, previous);
    return this.read(chat.id, channelId);
  }

  cancel(id: string, channelId?: string): ConversationView {
    const chat = this.#store.conversation(id);
    const last = chat.turns.at(-1);
    if (channelId && channelOf(last) !== channelId) throw new RunmeldError('这条输入记录属于另一个频道。');
    this.#planning.get(id)?.control.abort();
    const task = last && this.#store.findTask(last.taskId ?? last.id);
    if (task && !isTerminalTask(task.status)) this.#controller.cancel(task.id);
    if (!this.#planning.has(id) && last?.requestStatus === 'ROUTING' && !last.taskId) {
      last.requestStatus = 'CANCELLED';
      last.reply = { kind: 'cancelled', text: '已停止规划。' };
      chat.updatedAt = new Date().toISOString();
      this.#store.saveConversation(chat);
    }
    return this.read(id, channelId);
  }

  async close(): Promise<void> {
    const jobs = [...this.#planning.values()];
    jobs.forEach(({ control }) => control.abort());
    await Promise.allSettled(jobs.map(({ work }) => work));
  }

  #beginPlanning(chat: Conversation, turn: ChatTurn, config: ProviderConfig, selectedChannel: { id: string }, project: NonNullable<ChatTurn['project']>, previous?: ChatTurn): void {
    const planner = config.models.planner;
    if (!planner) throw new RunmeldError('请先在服务商设置选择 Planner 模型。');
    const attempt: PlannerAttempt = {
      id: `planner-attempt-${randomUUID()}`,
      attemptNo: (turn.plannerAttempts?.length ?? 0) + 1,
      model: planner.model,
      status: 'RUNNING',
      startedAt: new Date().toISOString(),
    };
    turn.requestStatus = 'ROUTING';
    turn.plannerAttempts = [...turn.plannerAttempts ?? [], attempt];
    chat.updatedAt = attempt.startedAt;
    this.#store.saveConversation(chat);
    const control = new AbortController();
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(120_000)]);
    const history = previous?.reply?.kind === 'clarify' ? [{ user: previous.prompt.slice(0, 2500), assistant: previous.reply.text }] : [];
    const work = this.#runPlanning(chat, turn, attempt, config, planner.model, selectedChannel, project, previous?.taskId, history, control, signal);
    this.#planning.set(chat.id, { control, work });
  }

  async #runPlanning(chat: Conversation, turn: ChatTurn, attempt: PlannerAttempt, config: ProviderConfig, plannerModel: string,
    selectedChannel: { id: string }, project: NonNullable<ChatTurn['project']>, replyToTaskId: string | undefined,
    history: { user: string; assistant: string }[], control: AbortController, signal: AbortSignal): Promise<void> {
    try {
      const startedAt = attempt.startedAt;
      const projectContext = this.#files.projectContext(project);
      const guidance = this.#guidance && project.webPlatformPolicy
        ? await this.#guidance.retrieveFor(turn.prompt, project.webPlatformPolicy, signal).catch(() => [])
        : [];
      const planningProject = guidance.length ? { ...projectContext, webGuidance: guidance.map(({ id, title, description, source, version, license, featureIds }) => ({ id, title, description, source, version, license, featureIds })) } : projectContext;
      const state = { tasks: this.#store.channelTasks(selectedChannel.id).slice(-12).map(({ id, goal, status }) => ({ id, goal, status })),
        replyToTaskId, attachments: turn.attachments };
      turn.plannerContext = {
        version: 1,
        requestId: turn.requestId,
        channelId: selectedChannel.id,
        project: {
          id: project.id,
          revision: project.revision,
          ...(project.webPlatformPolicy ? {
            policy: {
              baseline: project.webPlatformPolicy.baseline,
              browsers: [...project.webPlatformPolicy.browsers],
              allowOriginTrials: project.webPlatformPolicy.allowOriginTrials,
              allowVolatileFeatures: project.webPlatformPolicy.allowVolatileFeatures,
            },
          } : {}),
        },
        ...(replyToTaskId ? { replyToTaskId } : {}),
        tasks: state.tasks,
        contextPaths: projectContext.paths.slice(0, 80),
        contextIndex: projectContext.contextIndex.slice(0, 40),
        guidance: guidance.map(({ id, title, source, featureIds }) => ({ id, title, source, featureIds })),
        attachments: (turn.attachments ?? []).map(({ id, name, mime, size }) => ({ id, name, mime, size })),
      } satisfies PlannerContextSurface;
      chat.updatedAt = new Date().toISOString();
      this.#store.saveConversation(chat);
      const { plan, route, usage, correction } = await makePlan(config, turn.mode, [...history, { user: turn.prompt }], signal, planningProject, state);
      signal.throwIfAborted();
      turn.planner = { model: plannerModel, reportedModel: usage.reportedModel, totalTokens: usage.totalTokens };
      turn.route = route;
      turn.requestMode = requestMode(route.action);
      if (plan.kind === 'clarify') {
        turn.reply = { kind: 'clarify', text: plan.question };
        turn.requestStatus = 'CLARIFICATION_NEEDED';
      } else {
        if (guidance.length) plan.taskSpec.tickets = plan.taskSpec.tickets.map((ticket) => ({ ...ticket, guidance: guidance.slice(0, 3) }));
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
        } else if (route.action === 'pause_task') {
          const target = route.targetTaskId && this.#store.findTask(route.targetTaskId);
          if (!target || channelOf(target) !== selectedChannel.id) throw new RunmeldError('入口判定的暂停目标不属于当前项目频道。');
          this.#controller.pause(target.id);
          turn.taskId = target.id;
          turn.reply = { kind: 'cancelled', text: '已请求暂停目标任务。' };
        } else if (route.action === 'ignore_request') {
          turn.reply = { kind: 'cancelled', text: '这条请求已记录，暂未启动任务。' };
          turn.requestStatus = 'IGNORED';
        } else {
          let baseDelivery;
          if (parentTaskId) {
            const parent = this.#store.findTask(parentTaskId);
            if (!parent || channelOf(parent) !== selectedChannel.id || parent.project?.id !== project.id) throw new RunmeldError('入口判定的任务不属于当前项目频道。');
            if (parent.project.revision !== project.revision) throw new RunmeldError('目标任务的项目基线已变化，请重新说明本次变更。');
            const accepted = finalAttempt(this.#store.inspect(parentTaskId));
            if (accepted?.profile.runtime?.adapter === 'codex') baseDelivery = { taskId: parentTaskId, attemptId: accepted.id };
          }
          const task = this.#controller.create({
            ...plan.taskSpec, id: turn.id, project, baseDelivery, request: turn.prompt, requestId: turn.requestId,
            threadId: chat.id, requestMode: requestMode(route.action), attachments: turn.attachments,
            channelId: selectedChannel.id, requestedBy: turn.requestedBy, parentTaskId,
          }, { source: 'conversation', input: turn.prompt, receivedAt: turn.createdAt, startedAt, model: plannerModel, reportedModel: usage.reportedModel, correction, route });
          turn.taskId = task.id;
          turn.requestStatus = 'ACCEPTED';
          attempt.status = 'SUCCEEDED';
          attempt.endedAt = new Date().toISOString();
          chat.updatedAt = new Date().toISOString();
          this.#store.saveConversation(chat);
          this.#start(task.id, config);
          return;
        }
        if (route.action !== 'ignore_request') turn.requestStatus = 'ACCEPTED';
      }
      attempt.status = 'SUCCEEDED';
      attempt.endedAt = new Date().toISOString();
    } catch (error) {
      const endedAt = new Date().toISOString();
      if (control.signal.aborted) {
        attempt.status = 'CANCELLED'; attempt.errorClass = 'cancelled'; attempt.errorCode = 'planner_cancelled'; attempt.errorSummary = '规划已停止。'; attempt.endedAt = endedAt;
        turn.requestStatus = 'CANCELLED';
        turn.reply = { kind: 'cancelled', text: '已停止规划。', attemptId: attempt.id };
      } else {
        const failure = plannerFailure(error, signal);
        attempt.status = failure.retryable ? 'FAILED_RETRYABLE' : 'FAILED_PERMANENT';
        attempt.errorClass = failure.retryable ? 'transient' : 'permanent';
        attempt.errorCode = failure.code; attempt.errorSummary = failure.summary; attempt.endedAt = endedAt;
        turn.requestStatus = failure.retryable ? 'RETRY_WAIT' : 'REJECTED';
        turn.reply = { kind: 'error', text: failure.retryable ? `${failure.summary} 可以点击“重试”重新处理。` : failure.summary,
          retryable: failure.retryable, errorCode: failure.code, attemptId: attempt.id };
      }
    } finally {
      chat.updatedAt = new Date().toISOString();
      this.#planning.delete(chat.id);
      this.#store.saveConversation(chat);
    }
  }
}

export { RequestThreads as Conversations };
