import { Archive, ArchiveRestore, ArrowLeft, ArrowRight, ChevronRight, FolderCode, Hash, LoaderCircle, MessageCircle, Paperclip, Reply, Sparkles, Ticket, Users } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { ChannelActivity } from '../../src/shared/cluster.ts';
import type { ChannelSummary } from '../../src/shared/dashboard.ts';
import { errorText, saveChannel, suggestChannel } from './api.ts';
import { clock, statusView } from './labels.ts';
import { WorkspaceDialog } from './ui/workspace-dialog.tsx';

export function channelUrl(id: string, params?: Record<string, string>) {
  const query = new URLSearchParams(params).toString();
  return `/channels/${encodeURIComponent(id)}${query ? `?${query}` : ''}`;
}

export function ChannelDialog({ channel, close, saved }: { channel?: ChannelSummary; close: () => void; saved: (channel: ChannelSummary) => void }) {
  const [name, setName] = useState(channel?.name ?? '');
  const [description, setDescription] = useState(channel?.description ?? '');
  const [projectId, setProjectId] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent, archived?: boolean) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setError('');
    try {
      const details = archived === undefined ? { name: name.trim(), description: description.trim(), projectId: !channel && projectId.trim() || undefined } : { archived };
      saved(await saveChannel(details, channel?.id));
    } catch (failure) { setError(errorText(failure)); } finally { setSaving(false); }
  }
  return <WorkspaceDialog open onOpenChange={(open) => { if (!open && !saving) close(); }} title={channel ? '频道设置' : '创建项目频道'} kicker="CHANNEL" className="channel-dialog">
    <form onSubmit={(event) => void save(event)}>
      <label>频道名称<input autoFocus required maxLength={64} value={name} placeholder="例如，读书会网站" onChange={(event) => setName(event.target.value)} /></label>
      <label>频道说明<textarea rows={2} maxLength={300} value={description} placeholder="这个项目要完成什么？" onChange={(event) => setDescription(event.target.value)} /></label>
      {channel ? <div className="channel-facts"><div><FolderCode size={15} />项目目录<code>data/projects/{channel.project.id}</code></div>
        <div><Users size={15} />成员<span>本地维护者（你）</span></div><p>{channel.archived ? '归档期间可以查阅请求和交付。' : '归档会停止接收新请求，已提交的任务继续运行。'}</p></div>
        : <label>项目目录名 <small>可选，留空自动分配</small><input value={projectId} maxLength={56} pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" placeholder="reading-club" onChange={(event) => setProjectId(event.target.value)} />
          <small>在 data/projects/ 下创建。已有项目的频道可从侧栏进入。</small></label>}
      {error && <p className="notice notice-danger" role="alert">{error}</p>}
      <footer>{channel && <button type="button" className="text-link" disabled={saving} onClick={(event) => void save(event, !channel.archived)}>{channel.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}{channel.archived ? '恢复频道' : '归档频道'}</button>}
        <button type="button" className="button button-secondary" disabled={saving} onClick={close}>取消</button><button className="button button-primary" disabled={saving || !name.trim()}>{channel ? '保存' : '创建频道'}</button></footer>
    </form>
  </WorkspaceDialog>;
}

export function ChannelCreatePage({ created }: { created: (channel: ChannelSummary) => void }) {
  const [prompt, setPrompt] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [stage, setStage] = useState<'prompt' | 'card'>('prompt');
  const [source, setSource] = useState<'model' | 'local' | 'manual'>('manual');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function generate(event: FormEvent) {
    event.preventDefault();
    if (!prompt.trim() || busy) return;
    setBusy(true); setError('');
    try {
      const suggestion = await suggestChannel(prompt.trim());
      setName(suggestion.name); setDescription(suggestion.description); setSource(suggestion.source); setStage('card');
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true); setError('');
    try { created(await saveChannel({ name: name.trim(), description: description.trim() })); }
    catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  return <div className="main-content channel-create-page"><Link className="text-link page-back" to="/"><ArrowLeft size={15} />返回最近频道</Link>
    <section className="channel-create-hero"><span className="channel-create-mark"><Hash size={28} /></span><span className="resource-dialog-kicker">NEW CHANNEL</span><h1>创建一个项目频道</h1><p>先确定这个频道要长期处理什么。频道确认后，再从频道内部提交具体任务。</p></section>
    {stage === 'prompt' ? <form className="channel-intent-form" onSubmit={(event) => { void generate(event); }}>
      <label htmlFor="channel-intent">你准备长期处理什么？</label><textarea id="channel-intent" autoFocus rows={5} maxLength={8000} value={prompt} placeholder="例如：持续推进社区活动报名网站，包括页面、数据和后续迭代。" onChange={(event) => setPrompt(event.target.value)} />
      <div className="channel-create-actions"><button type="button" className="button button-secondary" onClick={() => { setStage('card'); setSource('manual'); }}><Hash size={15} />手动填写空频道</button><button type="submit" className="button button-primary" disabled={!prompt.trim() || busy}>{busy ? '正在生成' : '生成频道信息'}{busy ? <LoaderCircle size={15} className="spin" /> : <ArrowRight size={15} />}</button></div>
    </form> : <form className="channel-card-form" onSubmit={(event) => { void create(event); }}>
      <div className="channel-card-source"><Sparkles size={15} />{source === 'model' ? '根据你的描述生成' : source === 'local' ? '根据本地规则生成' : '手动填写'}<button type="button" className="text-link" onClick={() => setStage('prompt')}>重新描述</button></div>
      <label>频道名称<input autoFocus required maxLength={64} value={name} placeholder="例如：社区活动报名" onChange={(event) => setName(event.target.value)} /></label>
      <label>频道说明<textarea rows={3} maxLength={300} value={description} placeholder="这个频道长期负责什么？" onChange={(event) => setDescription(event.target.value)} /></label>
      <div className="channel-card-boundary"><Hash size={15} /><span>只创建频道入口，不初始化项目目录，也不会自动创建任务。</span></div>
      <div className="channel-create-actions"><button type="button" className="button button-secondary" onClick={() => { setStage('prompt'); setName(''); setDescription(''); }}>返回输入</button><button type="submit" className="button button-primary" disabled={!name.trim() || busy}>{busy ? '正在创建' : '确认创建频道'}<ArrowRight size={15} /></button></div>
    </form>}
    {error && <p className="notice notice-danger channel-create-error" role="alert">{error}</p>}
  </div>;
}

export function ChannelActivityList({ entries, channel, readOnly = false }: { entries: ChannelActivity[]; channel: ChannelSummary; readOnly?: boolean }) {
  return <section className="channel-activity" aria-label="频道输入流"><h3><MessageCircle size={15} />输入流</h3>
    {!entries.length ? <p className="channel-quiet">{readOnly ? '场景任务记录会显示在任务队列和结果面板中。' : '在此提交第一项需求，进度与交付会出现在这里。'}</p> : <ol>{entries.map((entry) => {
      const intakeStates = { PLANNING: { label: '规划中', tone: 'live' }, CLARIFY: { label: '待澄清', tone: 'warning' }, RETRY_WAIT: { label: '待重试', tone: 'warning' }, ANSWERED: { label: '已回复', tone: 'neutral' } };
      const state = entry.status === 'PLANNING' || entry.status === 'CLARIFY' || entry.status === 'RETRY_WAIT' || entry.status === 'ANSWERED' ? intakeStates[entry.status] : entry.status === 'ACCEPTED' ? { label: '已接收', tone: 'neutral' } : entry.status === 'REJECTED' ? { label: '未处理', tone: 'danger' } : entry.status === 'IGNORED' ? { label: '已忽略', tone: 'neutral' } : statusView(entry.status);
      const taskUrl = channelUrl(channel.id, { highlight: entry.taskId ?? entry.id, panel: 'tasks' });
      return <li key={entry.id}><header><strong>本地维护者</strong><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} {clock.format(new Date(entry.createdAt))}</time></header>
        <p>{entry.prompt}</p><div className="channel-entry-meta"><span className={`status-badge tone-${state.tone}`}>{state.label}</span>
          {entry.attachmentCount > 0 && <small><Paperclip size={12} />{entry.attachmentCount}</small>}</div>
        {entry.reply && <blockquote>{entry.reply.text}</blockquote>}
        <div className="channel-entry-links">{entry.taskId && <Link to={taskUrl}>关联任务<ChevronRight size={13} /></Link>}
          {entry.taskStatus && <span className="channel-task-relation"><Ticket size={13} />任务 · {statusView(entry.taskStatus, null).label}</span>}
          {entry.targetTicketId && <span className="channel-task-relation"><Ticket size={13} />Ticket · {entry.targetTicketId}</span>}
          <Link to={channelUrl(channel.id, { thread: entry.conversationId })}><Reply size={13} />{entry.status === 'CLARIFY' && entry.latest && channel.canPost ? '回复澄清' : '查看输入'}</Link></div>
      </li>;
    })}</ol>}
  </section>;
}
