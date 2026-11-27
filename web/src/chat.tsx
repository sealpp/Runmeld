import { ArrowRight, ArrowUp, Check, Code2, Copy, Download, FileText, FolderCode, LoaderCircle, Square, Workflow } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link, useNavigate } from 'react-router-dom';
import type { ChannelSummary, ChatMode, ConversationSummary, ConversationView, DashboardRun, ProviderSettings } from '../../src/shared/dashboard.ts';
import { isTerminalTask } from '../../src/core/state-machine.ts';
import { cancelConversation, downloadUrl, errorText, listChannels, readConversation, sendMessage, useRun } from './api.ts';
import { interruptionDetail, number, reasonText, statusView } from './labels.ts';

const SUGGESTIONS = [
  { mode: 'content', icon: FileText, title: '撰写主题文章', prompt: '写一篇可直接发给团队的短文，主题是如何在日常协作中写出好读、可复用的项目文档。列出三个具体做法。' },
  { mode: 'code', icon: Code2, title: '生成网页项目', prompt: '做一个可直接在浏览器打开的待办事项网页，支持添加、勾选、删除和本地保存，使用原生 HTML、CSS 和 JavaScript。' },
] as const;

function sleepingTask(turn: ConversationView['turns'][number] | undefined): boolean {
  return !!turn?.task && !isTerminalTask(turn.task.status) && turn.task.status !== 'BLOCKED';
}

export function ChatWorkspace({ id, settings, onConversation }: {
  id?: string; settings: ProviderSettings | null; onConversation: (conversation: ConversationSummary) => void;
}) {
  const [chat, setChat] = useState<ConversationView | null>(null);
  const [mode, setMode] = useState<ChatMode | null>(null);
  const [draft, setDraft] = useState('');
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [channelSelection, setChannelSelection] = useState<string>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [latestActive, setLatestActive] = useState<boolean | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const last = chat?.turns.at(-1);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!id) return;
      try {
        const update = await readConversation(id, controller.signal);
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
  }, [id]);

  const selectedMode = mode ?? last?.mode ?? 'content';
  const recentChannel = chat?.turns.findLast(({ channelId: value }) => value)?.channelId;
  const selectedChannel = channelSelection ?? recentChannel ?? channels[0]?.id ?? '';
  const busy = sending || Boolean(last?.planning) || (latestActive ?? sleepingTask(last));
  const setupNeeded = settings !== null && (!settings.models.planner || (selectedMode === 'code' && !settings.models.codex));

  useEffect(() => {
    const controller = new AbortController();
    void listChannels(controller.signal).then(({ channels: next }) => {
      if (!controller.signal.aborted) setChannels(next);
    }, (failure) => {
      if (!controller.signal.aborted) setError(errorText(failure));
    });
    return () => controller.abort();
  }, [id, recentChannel]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = draft.trim();
    if (!prompt || busy || setupNeeded) return;
    setSending(true);
    setError(null);
    try {
      const next = await sendMessage(prompt, selectedMode, id, selectedChannel || null);
      onConversation(next);
      setDraft('');
      setChannelSelection(undefined);
      if (!id) navigate(`/chats/${next.id}`);
      else {
        setLatestActive(null);
        setChat(next);
        requestAnimationFrame(() => end.current?.scrollIntoView({ block: 'end' }));
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (!id) return;
    setError(null);
    try {
      setChat(await cancelConversation(id));
    } catch (failure) {
      setError(errorText(failure));
    }
  }

  return <section className={`chat-layout${id ? ' has-conversation' : ''}`} aria-label="项目主线入口">
    {!id && <div className="welcome">
      <div className="welcome-symbol"><FolderCode size={27} strokeWidth={1.65} /></div>
      <h1>你想处理什么？</h1>
      <p>描述项目里的事务，Runmeld 会判断是新建、继续还是修改，并在对应频道中推进。</p>
      <div className="suggestions">
        {SUGGESTIONS.map(({ mode: nextMode, title, prompt, icon: Icon }) => <button type="button" key={title} onClick={() => {
          setMode(nextMode);
          setDraft(prompt);
          input.current?.focus();
        }}><Icon size={18} />{title}<ArrowRight size={15} /></button>)}
      </div>
    </div>}

    {id && <div className="conversation">
      <h1 className="conversation-title">{chat?.title ?? '对话'}</h1>
      {loadError && <p className="notice notice-danger" role="alert">{loadError}</p>}
      {!chat && !loadError && <p className="chat-status"><LoaderCircle className="spin" size={15} /> 正在读取对话</p>}
      {chat?.turns.map((turn) => <article key={turn.id} className="turn" aria-label="对话消息">
        {turn.channelId && <p className="chat-project"><FolderCode size={14} />频道 · {channels.find(({ id: value }) => value === turn.channelId)?.name ?? turn.channelId}</p>}
        <div className="user-message"><p>{turn.prompt}</p></div>
        {turn.planning && <p className="chat-status" role="status"><LoaderCircle className="spin" size={17} />正在理解需求并制定任务计划</p>}
        {turn.reply && <p className={turn.reply.kind === 'error' ? 'notice notice-danger' : 'assistant-message'}>{turn.reply.text}</p>}
        {turn.task && <RunReply taskId={turn.task.id} chatId={chat.id} planner={turn.planner} activeChanged={turn.id === last?.id ? setLatestActive : undefined} />}
      </article>)}
      <div ref={end} />
    </div>}

    <div className="composer-area">
      {setupNeeded && <div className="settings-callout">
        <span>{selectedMode === 'code' ? '选择 Planner 和 Codex 模型后可运行代码项目。' : '选择 Planner 模型后可运行主题任务。'}</span>
        <Link className="text-link" to="/settings">配置服务商 <ArrowRight size={14} /></Link>
      </div>}
      <form className="composer" onSubmit={(event) => { void submit(event); }}>
        <label className="sr-only" htmlFor="chat-prompt">输入需求</label>
        <textarea id="chat-prompt" ref={input} value={draft} maxLength={8000} rows={3}
          placeholder={id ? '补充要求，或提出修改…' : '描述你想处理的事情…'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) event.currentTarget.form?.requestSubmit();
          }} />
        <div className="composer-footer">
          <div className="composer-options">
            <label className="mode-select"><span>交付类型</span><select value={selectedMode} onChange={(event) => setMode(event.target.value as ChatMode)}>
              <option value="content">主题内容 · Markdown</option><option value="code">代码项目 · Codex / ZIP</option>
            </select></label>
            <label className="mode-select"><span>频道 / 项目</span><select aria-label="频道 / 项目" value={selectedChannel}
              onChange={(event) => setChannelSelection(event.target.value)}>
              {channels.map((channel) => <option key={channel.id} value={channel.id}>{channel.name}</option>)}
            </select></label>
          </div>
          {busy && id ? <button className="button button-secondary" type="button" onClick={() => { void stop(); }}><Square size={14} />停止</button>
            : <button type="submit" className="button button-primary send-button" aria-label="发送需求" disabled={!draft.trim() || busy || setupNeeded}>
              {sending ? <LoaderCircle size={15} className="spin" /> : <ArrowUp size={17} />}发送
            </button>}
        </div>
      </form>
      {error && <p className="notice notice-danger" role="alert">{error}</p>}
    </div>
  </section>;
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
