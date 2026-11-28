import { Archive, ArchiveRestore, ChevronRight, FolderCode, Hash, MessageCircle, Paperclip, Reply, Users, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { ChannelActivity } from '../../src/shared/cluster.ts';
import type { ChannelSummary } from '../../src/shared/dashboard.ts';
import { downloadUrl, errorText, saveChannel } from './api.ts';
import { clock, statusView } from './labels.ts';

export function channelUrl(id: string, params?: Record<string, string>) {
  const query = new URLSearchParams(params).toString();
  return `/channels/${encodeURIComponent(id)}${query ? `?${query}` : ''}`;
}

export function ChannelDialog({ channel, close, saved }: { channel?: ChannelSummary; close: () => void; saved: (channel: ChannelSummary) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(channel?.name ?? '');
  const [description, setDescription] = useState(channel?.description ?? '');
  const [projectId, setProjectId] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close(); }, []);

  async function save(event: FormEvent, archived?: boolean) {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setError('');
    try {
      const details = archived === undefined ? { name: name.trim(), description: description.trim(), projectId: !channel && projectId.trim() || undefined } : { archived };
      saved(await saveChannel(details, channel?.id));
    } catch (failure) { setError(errorText(failure)); } finally { setSaving(false); }
  }
  return <dialog className="channel-dialog" ref={dialog} aria-labelledby="channel-title" onCancel={(event) => { event.preventDefault(); if (!saving) close(); }}>
    <form onSubmit={(event) => void save(event)}><header><Hash size={20} /><h2 id="channel-title">{channel ? '频道设置' : '创建项目频道'}</h2><button type="button" disabled={saving} className="icon-control" aria-label="关闭频道设置" onClick={close}><X size={18} /></button></header>
      <label>频道名称<input autoFocus required maxLength={64} value={name} placeholder="例如，读书会网站" onChange={(event) => setName(event.target.value)} /></label>
      <label>频道说明<textarea rows={2} maxLength={300} value={description} placeholder="这个项目要完成什么？" onChange={(event) => setDescription(event.target.value)} /></label>
      {channel ? <div className="channel-facts"><div><FolderCode size={15} />项目目录<code>data/projects/{channel.project.id}</code></div>
        <div><Users size={15} />成员<span>本地维护者（你）</span></div><p>{channel.archived ? '归档期间可以查阅请求和交付。' : '归档会停止接收新请求，已提交的任务继续运行。'}</p></div>
        : <label>项目目录名 <small>可选，留空自动分配</small><input value={projectId} maxLength={56} pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" placeholder="reading-club" onChange={(event) => setProjectId(event.target.value)} />
          <small>在 data/projects/ 下创建。已有项目的频道可从侧栏进入。</small></label>}
      {error && <p className="notice notice-danger" role="alert">{error}</p>}
      <footer>{channel && <button type="button" className="text-link" disabled={saving} onClick={(event) => void save(event, !channel.archived)}>{channel.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}{channel.archived ? '恢复频道' : '归档频道'}</button>}
        <button type="button" className="button button-secondary" disabled={saving} onClick={close}>取消</button><button className="button button-primary" disabled={saving || !name.trim()}>{channel ? '保存' : '创建频道'}</button></footer>
    </form></dialog>;
}

export function ChannelActivityList({ entries, channel }: { entries: ChannelActivity[]; channel: ChannelSummary }) {
  return <section className="channel-activity" aria-label="频道活动"><h3><MessageCircle size={15} />近期请求</h3>
    {!entries.length ? <p className="channel-quiet">在此提交第一项需求，进度与交付会出现在这里。</p> : <ol>{entries.map((entry) => {
      const intakeStates = { PLANNING: { label: '规划中', tone: 'live' }, CLARIFY: { label: '待澄清', tone: 'warning' }, ANSWERED: { label: '已回复', tone: 'neutral' } };
      const state = entry.status === 'PLANNING' || entry.status === 'CLARIFY' || entry.status === 'ANSWERED' ? intakeStates[entry.status] : statusView(entry.status);
      const taskUrl = channelUrl(channel.id, { focus: entry.taskId ?? entry.id, panel: 'tasks' });
      return <li key={entry.id}><header><strong>本地维护者</strong><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} {clock.format(new Date(entry.createdAt))}</time></header>
        <p>{entry.prompt}</p><div className="channel-entry-meta"><span className={`status-badge tone-${state.tone}`}>{state.label}</span>
          {entry.attachmentCount > 0 && <small><Paperclip size={12} />{entry.attachmentCount}</small>}</div>
        {entry.reply && <blockquote>{entry.reply.text}</blockquote>}
        <div className="channel-entry-links">{entry.taskId && <Link to={taskUrl}>查看任务<ChevronRight size={13} /></Link>}
          {entry.status === 'COMPLETED' && entry.taskId && <a href={downloadUrl(entry.taskId)} download>下载交付物</a>}
          <Link to={channelUrl(channel.id, { thread: entry.conversationId })}><Reply size={13} />{entry.status === 'CLARIFY' && entry.latest && channel.canPost ? '回复澄清' : '查看请求'}</Link></div>
      </li>;
    })}</ol>}
  </section>;
}
