import { ArrowRight, ArrowUp, Check, Copy, Download, FolderCode, Layers, LoaderCircle, Paperclip, RotateCcw, Square, Trash2, Workflow } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link } from 'react-router-dom';
import type { AttachmentRef, ChannelSummary, ConversationView, DashboardRun, ProviderSettings } from '../../src/shared/dashboard.ts';
import { isTerminalTask } from '../../src/core/state-machine.ts';
import { cancelConversation, downloadUrl, errorText, readConversation, retryConversation, sendMessage, uploadAttachment, useRun } from './api.ts';
import { interruptionDetail, number, reasonText, statusView } from './labels.ts';

function sleepingTask(turn: ConversationView['turns'][number] | undefined): boolean {
  return !!turn?.task && !isTerminalTask(turn.task.status) && turn.task.status !== 'BLOCKED';
}

function plannerAttemptLabel(status: NonNullable<ConversationView['turns'][number]['plannerAttempts']>[number]['status']) {
  if (status === 'RUNNING') return '进行中';
  if (status === 'SUCCEEDED') return '已完成';
  if (status === 'FAILED_RETRYABLE') return '待重试';
  if (status === 'FAILED_PERMANENT') return '不可重试';
  return '已取消';
}

export function ChatWorkspace({ id, channel, visible, settings, readOnly, onConversation }: {
  id?: string; channel?: ChannelSummary; visible: boolean; settings: ProviderSettings | null; readOnly?: boolean; onConversation: () => void;
}) {
  const [chat, setChat] = useState<ConversationView | null>(null);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<AttachmentRef[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [latestActive, setLatestActive] = useState<boolean | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const last = chat?.turns.at(-1);
  const conversationId = id;

  useEffect(() => {
    if (!visible || !conversationId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!conversationId) return;
      try {
        const update = await readConversation(conversationId, controller.signal, channel?.id);
        if (!controller.signal.aborted) {
          setChat(update);
          setLoadError(null);
        }
      } catch (failure) {
        if (!controller.signal.aborted) setLoadError(errorText(failure));
      }
      if (!controller.signal.aborted) timer = setTimeout(() => { void refresh(); }, 800);
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [conversationId, channel?.id, visible]);

  const selectedMode = 'auto' as const;
  const working = Boolean(last?.planning) || (latestActive ?? sleepingTask(last));
  const busy = sending || retrying || stopping || uploading || Boolean(id && !chat);
  const setupNeeded = settings !== null && !settings.models.planner;

  async function addFiles(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    try {
      const uploaded = await Promise.all(Array.from(files).map((file) => uploadAttachment(file)));
      setAttachments((current) => [...current, ...uploaded]);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setUploading(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = draft.trim();
    if (!prompt || busy || working || setupNeeded || !channel?.canPost) return;
    setSending(true);
    setError(null);
    try {
      const next = await sendMessage(prompt, selectedMode, conversationId, channel.id, undefined, attachments);
      onConversation();
      setDraft('');
      setAttachments([]);
      setLatestActive(null);
      if (conversationId) setChat(next);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (!conversationId || busy) return;
    setStopping(true);
    setError(null);
    try {
      setChat(await cancelConversation(conversationId, channel?.id));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setStopping(false);
    }
  }

  async function retry() {
    if (!conversationId || busy) return;
    setRetrying(true);
    setError(null);
    try {
      const next = await retryConversation(conversationId, channel?.id);
      onConversation();
      setChat(next);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setRetrying(false);
    }
  }

  return <section className={`chat-layout${conversationId ? ' has-conversation' : ''}`} aria-label="项目主线入口">
    {visible && conversationId && <div className="conversation activity-feed">
      <div className="activity-heading"><span>输入记录</span></div>
      {loadError && <p className="notice notice-danger" role="alert">{loadError}</p>}
      {!chat && !loadError && <p className="chat-status"><LoaderCircle className="spin" size={15} /> 正在读取对话</p>}
      {chat?.turns.map((turn) => <article key={turn.id} className="turn activity-entry" aria-label="事务输入记录">
        <div className="user-message"><p>{turn.prompt}</p></div>
        {turn.attachments?.length ? <AttachmentList attachments={turn.attachments} /> : null}
        {turn.planning && <p className="chat-status" role="status"><LoaderCircle className="spin" size={17} />正在理解需求并制定任务计划</p>}
        {turn.reply && <div className={turn.reply.kind === 'error' ? 'request-failure' : undefined}>
          <p className={turn.reply.kind === 'error' ? 'notice notice-danger' : 'assistant-message'}>{turn.reply.text}</p>
          {turn.reply.retryable && turn.id === last?.id && channel?.canPost && !readOnly && <button type="button" className="button button-secondary request-retry" disabled={busy} onClick={() => { void retry(); }}>
            {retrying ? <LoaderCircle size={14} className="spin" /> : <RotateCcw size={14} />}立即重试
          </button>}
        </div>}
        {turn.plannerAttempts && turn.plannerAttempts.length > 0 && <details className="planner-attempts">
          <summary>规划尝试 · {turn.plannerAttempts.length}</summary>
          <ul>{turn.plannerAttempts.map((attempt) => <li key={attempt.id}><span>{plannerAttemptLabel(attempt.status)}</span><code>#{attempt.attemptNo} · {attempt.model}</code>{attempt.errorSummary && <small>{attempt.errorSummary}</small>}</li>)}</ul>
        </details>}
        {turn.plannerContext && <PlannerContextSurface surface={turn.plannerContext} />}
        {turn.task && <RunReply taskId={turn.task.id} chatId={chat.id} planner={turn.planner} activeChanged={turn.id === last?.id ? setLatestActive : undefined} />}
      </article>)}
    </div>}

    {channel?.canPost && !readOnly ? <div className="composer-area">
      {setupNeeded && <div className="settings-callout">
        <span>选择 Planner 模型后即可开始处理事务。</span>
        <Link className="text-link" to="/settings">配置服务商 <ArrowRight size={14} /></Link>
      </div>}
      <form className="composer" onSubmit={(event) => { void submit(event); }}>
        <label className="sr-only" htmlFor="chat-prompt">输入需求</label>
        <textarea id="chat-prompt" ref={input} value={draft} maxLength={8000} rows={3}
          placeholder={conversationId ? '补充这条请求…' : `向 #${channel.name} 提交需求…`}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) event.currentTarget.form?.requestSubmit();
          }} />
      <div className="composer-footer">
          <div className="composer-options">
            <label className="button button-secondary attachment-button" data-uploading={uploading || undefined}><Paperclip size={15} />{uploading ? '正在上传' : '添加文件'}
              <input type="file" multiple hidden onChange={(event) => { void addFiles(event.target.files); event.currentTarget.value = ''; }} />
            </label>
            {attachments.length > 0 && <span className="attachment-count">已附加 {attachments.length} 个文件</span>}
          </div>
          {working && conversationId && <button className="text-link" type="button" disabled={busy} onClick={() => { void stop(); }}><Square size={14} />停止本次请求</button>}
          <button type="submit" className="button button-primary send-button" aria-label="发送需求" disabled={!draft.trim() || busy || working || setupNeeded}>
              {sending ? <LoaderCircle size={15} className="spin" /> : <ArrowUp size={17} />}发送
            </button>
        </div>
      </form>
      {error && <p className="notice notice-danger" role="alert">{error}</p>}
      {attachments.length > 0 && <AttachmentList attachments={attachments} remove={(id) => setAttachments((current) => current.filter((item) => item.id !== id))} />}
    </div> : channel && <p className="channel-quiet">{readOnly ? '场景演示为只读，选择任务队列查看运行状态。' : '频道已归档，历史请求与交付仍可查看。'}</p>}
  </section>;
}

function PlannerContextSurface({ surface }: { surface: NonNullable<ConversationView['turns'][number]['plannerContext']> }) {
  return <details className="planner-context-surface">
    <summary><Layers size={14} />规划上下文 · {surface.tasks.length} 个任务 · {surface.contextPaths.length} 项资料</summary>
    <div className="planner-context-grid">
      <div><span>项目</span><code>{surface.project.id}</code></div>
      <div><span>基线</span><code title={surface.project.revision}>{surface.project.revision.slice(0, 12)}</code></div>
      <div><span>已有任务</span><strong>{surface.tasks.length}</strong></div>
      <div><span>Web 策略</span><strong>{surface.project.policy?.baseline ?? '默认'}</strong></div>
      <div><span>指导资料</span><strong>{surface.guidance.length}</strong></div>
      <div><span>附件</span><strong>{surface.attachments.length}</strong></div>
    </div>
    {surface.replyToTaskId && <p className="planner-context-link">关联任务 <code>{surface.replyToTaskId}</code></p>}
    {surface.tasks.length > 0 && <ul className="planner-context-list">{surface.tasks.map((task) => <li key={task.id}><code>{task.id}</code><span>{task.goal}</span><small>{task.status}</small></li>)}</ul>}
    {surface.guidance.length > 0 && <ul className="planner-context-list">{surface.guidance.map((guide) => <li key={guide.id}><code>{guide.id}</code><span>{guide.title}</span><small>{guide.source}</small></li>)}</ul>}
  </details>;
}

function AttachmentList({ attachments, remove }: { attachments: AttachmentRef[]; remove?: (id: string) => void }) {
  return <ul className="attachment-list" aria-label="已附加文件">
    {attachments.map((attachment) => <li key={attachment.id}>
      <span title={attachment.name}>{attachment.name}</span>
      {remove && <button type="button" aria-label={`移除 ${attachment.name}`} onClick={() => remove(attachment.id)}><Trash2 size={13} /></button>}
    </li>)}
  </ul>;
}

function RunReply({ taskId, chatId, planner, activeChanged }: {
  taskId: string; chatId: string; planner?: ConversationView['turns'][number]['planner']; activeChanged?: (active: boolean) => void;
}) {
  const { run, error, reconnecting } = useRun(taskId, false);
  useEffect(() => {
    if (run) activeChanged?.(run.runnerActive);
  }, [run, activeChanged]);
  if (error) return <p className="notice notice-danger">{error}</p>;
  if (!run) return <p className="chat-status"><LoaderCircle className="spin" size={15} />正在读取执行记录</p>;
  const finished = run.task.status === 'COMPLETED';
  const view = statusView(run.task.status, run.task.statusReason);
  const complete = run.tickets.filter(({ status }) => status === 'COMPLETED').length;
  const work = run.tickets.find(({ status }) => status === 'RUNNING' || status === 'VERIFYING');
  const detail = run.task.status === 'BLOCKED' ? interruptionDetail(run.events) : null;
  return <div className="assistant-turn">
    {finished ? <Delivery run={run} /> : <div className={`chat-status tone-${view.tone}`} role="status">
      {run.runnerActive && <LoaderCircle className="spin" size={15} />}
      <span>{run.runnerError ?? (reconnecting ? '正在重连运行记录' : detail ?? reasonText(run.task.statusReason, run.attempts) ?? work?.spec.objective ?? view.label)}</span>
    </div>}
    <Link className="run-receipt" to={`/runs/${taskId}?chat=${encodeURIComponent(chatId)}`}>
      <Workflow size={16} /><span>查看架构回放</span><small>{complete} / {run.tickets.length} 张票完成</small><ArrowRight size={15} />
    </Link>
    {planner && <details className="planner-receipt"><summary>规划模型</summary>
      <p><code>{planner.reportedModel ?? planner.model}</code> · {planner.totalTokens == null ? '用量未报告' : `${number.format(planner.totalTokens)} Token`}</p>
    </details>}
  </div>;
}

function Delivery({ run }: { run: DashboardRun }) {
  const [copy, setCopy] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const attempt = run.attempts.findLast(({ status, ticketId }) => status === 'SUCCEEDED' && ticketId === run.task.outputTicketId);
  const result = attempt?.result;
  if (!result) return null;
  const code = attempt.profile.runtime?.adapter === 'codex';
  const output = result.output || result.summary;
  return <div className="delivery">
    <article className="markdown-delivery"><Markdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>{output}</Markdown></article>
    {code && <details className="project-list">
      <summary><FolderCode size={16} />{number.format(result.artifacts.length)} 个项目文件</summary>
      <ul>{result.artifacts.map(({ uri }) => <li key={uri}><code>{uri}</code></li>)}</ul>
    </details>}
    <div className="delivery-actions">
      <a className="button button-secondary" href={downloadUrl(run.task.id)} download><Download size={15} />{code ? '下载项目 ZIP' : '下载 Markdown'}</a>
      {!code && <button type="button" className="button button-secondary" onClick={() => {
        void navigator.clipboard.writeText(output).then(() => { setCopy(true); setCopyError(false); }).catch(() => setCopyError(true));
      }}>{copy ? <Check size={15} /> : <Copy size={15} />}{copy ? '已复制' : '复制正文'}</button>}
      {copyError && <span role="status">无法访问剪贴板，可直接下载正文。</span>}
    </div>
  </div>;
}
