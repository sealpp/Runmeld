import { ArrowRight, ArrowUp, Check, Code2, Copy, Download, FileText, FolderCode, LoaderCircle, Paperclip, Square, Trash2, Workflow } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link } from 'react-router-dom';
import type { AttachmentRef, ChannelSummary, ConversationSummary, ConversationView, DashboardRun, ProviderSettings } from '../../src/shared/dashboard.ts';
import { isTerminalTask } from '../../src/core/state-machine.ts';
import { cancelConversation, downloadUrl, errorText, listChannels, readConversation, sendMessage, uploadAttachment, useRun } from './api.ts';
import { interruptionDetail, number, reasonText, statusView } from './labels.ts';

const SUGGESTIONS = [
  { icon: FileText, title: '整理一份项目方案', prompt: '整理一份可直接交给团队使用的项目方案，明确目标、范围、执行步骤和验收条件。' },
  { icon: Code2, title: '实现一个网页功能', prompt: '实现一个可直接在浏览器打开的网页功能，并完成必要的测试和交付说明。' },
] as const;

function sleepingTask(turn: ConversationView['turns'][number] | undefined): boolean {
  return !!turn?.task && !isTerminalTask(turn.task.status) && turn.task.status !== 'BLOCKED';
}

export function ChatWorkspace({ id, settings, onConversation }: {
  id?: string; settings: ProviderSettings | null; onConversation: (conversation: ConversationSummary) => void;
}) {
  const [chat, setChat] = useState<ConversationView | null>(null);
  const [draft, setDraft] = useState('');
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [attachments, setAttachments] = useState<AttachmentRef[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [latestActive, setLatestActive] = useState<boolean | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const last = chat?.turns.at(-1);
  const conversationId = id ?? chat?.id;

  useEffect(() => {
    if (!conversationId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!conversationId) return;
      try {
        const update = await readConversation(conversationId, controller.signal);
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
  }, [conversationId]);

  const selectedMode = 'auto' as const;
  const recentChannel = chat?.turns.findLast(({ channelId: value }) => value)?.channelId;
  const selectedChannel = recentChannel ?? channels[0]?.id ?? '';
  const busy = sending || Boolean(last?.planning) || (latestActive ?? sleepingTask(last));
  const setupNeeded = settings !== null && !settings.models.planner;

  useEffect(() => {
    const controller = new AbortController();
    void listChannels(controller.signal).then(({ channels: next }) => {
      if (!controller.signal.aborted) setChannels(next);
    }, (failure) => {
      if (!controller.signal.aborted) setError(errorText(failure));
    });
    return () => controller.abort();
  }, [id, recentChannel]);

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
    if (!prompt || busy || setupNeeded) return;
    setSending(true);
    setError(null);
    try {
      const next = await sendMessage(prompt, selectedMode, conversationId, selectedChannel || null, undefined, attachments);
      onConversation(next);
      setDraft('');
      setAttachments([]);
      setLatestActive(null);
      setChat(next);
      requestAnimationFrame(() => end.current?.scrollIntoView({ block: 'end' }));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (!conversationId) return;
    setError(null);
    try {
      setChat(await cancelConversation(conversationId));
    } catch (failure) {
      setError(errorText(failure));
    }
  }

  return <section className={`chat-layout${conversationId ? ' has-conversation' : ''}`} aria-label="项目主线入口">
    {!conversationId && <div className="welcome">
      <div className="welcome-symbol"><FolderCode size={27} strokeWidth={1.65} /></div>
      <h1>你想处理什么？</h1>
      <p>描述项目里的事务，Runmeld 会判断是新建、继续还是修改，并在对应频道中推进。</p>
      <div className="suggestions">
        {SUGGESTIONS.map(({ title, prompt, icon: Icon }) => <button type="button" key={title} onClick={() => {
          setDraft(prompt);
          input.current?.focus();
        }}><Icon size={18} />{title}<ArrowRight size={15} /></button>)}
      </div>
    </div>}

    {conversationId && <div className="conversation activity-feed">
      <div className="activity-heading"><span>主线活动</span><small>{chat?.title ?? '统一入口'}</small></div>
      {loadError && <p className="notice notice-danger" role="alert">{loadError}</p>}
      {!chat && !loadError && <p className="chat-status"><LoaderCircle className="spin" size={15} /> 正在读取对话</p>}
      {chat?.turns.map((turn) => <article key={turn.id} className="turn activity-entry" aria-label="事务输入记录">
        {turn.channelId && <p className="chat-project"><FolderCode size={14} />频道 · {channels.find(({ id: value }) => value === turn.channelId)?.name ?? turn.channelId}</p>}
        <div className="user-message"><p>{turn.prompt}</p></div>
        {turn.attachments?.length ? <AttachmentList attachments={turn.attachments} /> : null}
        {turn.planning && <p className="chat-status" role="status"><LoaderCircle className="spin" size={17} />正在理解需求并制定任务计划</p>}
        {turn.reply && <p className={turn.reply.kind === 'error' ? 'notice notice-danger' : 'assistant-message'}>{turn.reply.text}</p>}
        {turn.task && <RunReply taskId={turn.task.id} chatId={chat.id} planner={turn.planner} activeChanged={turn.id === last?.id ? setLatestActive : undefined} />}
      </article>)}
      <div ref={end} />
    </div>}

    <div className="composer-area">
      {setupNeeded && <div className="settings-callout">
        <span>选择 Planner 模型后即可开始处理事务。</span>
        <Link className="text-link" to="/settings">配置服务商 <ArrowRight size={14} /></Link>
      </div>}
      <form className="composer" onSubmit={(event) => { void submit(event); }}>
        <label className="sr-only" htmlFor="chat-prompt">输入需求</label>
        <textarea id="chat-prompt" ref={input} value={draft} maxLength={8000} rows={3}
          placeholder={conversationId ? '补充要求，或提出修改…' : '描述你想处理的事情…'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) event.currentTarget.form?.requestSubmit();
          }} />
      <div className="composer-footer">
          <div className="composer-options">
            <span className="entry-context">自动判断任务、项目和执行方式</span>
            <label className="button button-secondary attachment-button" data-uploading={uploading || undefined}><Paperclip size={15} />{uploading ? '正在上传' : '添加文件'}
              <input type="file" multiple hidden onChange={(event) => { void addFiles(event.target.files); event.currentTarget.value = ''; }} />
            </label>
            {attachments.length > 0 && <span className="attachment-count">已附加 {attachments.length} 个文件</span>}
          </div>
          {busy && conversationId ? <button className="button button-secondary" type="button" onClick={() => { void stop(); }}><Square size={14} />停止</button>
            : <button type="submit" className="button button-primary send-button" aria-label="发送需求" disabled={!draft.trim() || busy || setupNeeded}>
              {sending ? <LoaderCircle size={15} className="spin" /> : <ArrowUp size={17} />}发送
            </button>}
        </div>
      </form>
      {error && <p className="notice notice-danger" role="alert">{error}</p>}
      {attachments.length > 0 && <AttachmentList attachments={attachments} remove={(id) => setAttachments((current) => current.filter((item) => item.id !== id))} />}
    </div>
  </section>;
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
