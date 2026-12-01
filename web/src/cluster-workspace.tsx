import { Activity, ArrowDownToLine, ArrowLeft, Ban, Bot, CheckCheck, CircleAlert, CircleCheck, CornerUpRight, Focus, FolderCode, GitBranch, Hash, Inbox, Layers, ListChecks, LoaderCircle, MessageCircle, Radio, RotateCcw, ScanLine, Settings2, UserRoundCheck, Workflow, X } from 'lucide-react';
import * as Tabs from '@radix-ui/react-tabs';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CLUSTER_HISTORY_LIMIT } from '../../src/shared/cluster.ts';
import type { ClusterItem, ClusterSnapshot } from '../../src/shared/cluster.ts';
import type { ExecutionResource } from '../../src/core/resources.ts';
import type { ChannelSummary, ProviderSettings } from '../../src/shared/dashboard.ts';
import { downloadUrl, errorText, retryConversation } from './api.ts';
import type { useCluster } from './api.ts';
import { ChatWorkspace } from './chat.tsx';
import { ChannelActivityList, channelUrl } from './channel-ui.tsx';
import { clusterView, orderedWork, taskColor, workState } from './cluster-model.ts';
import type { WorkGroup } from './cluster-model.ts';
import { ClusterTopology } from './cluster-topology.tsx';
import { ResourceDialog } from './resource-dialog.tsx';
import { clock, reasonText, statusView } from './labels.ts';

const GROUPS = [ ['all', '全部'], ['active', '进行中'], ['attention', '需处理'], ['ended', '已结束'] ] as const;
const EMPTY: ClusterSnapshot = { observedAt: '', items: [], events: [] };

function sourceLabel(item: ClusterItem) {
  return item.kind === 'task' && item.simulated ? '本地模拟' : item.projectId ?? '工作区';
}

function workIcon(item: ClusterItem) {
  if (item.kind === 'request') {
    if (item.status === 'PLANNING') return LoaderCircle;
    if (item.status === 'CLARIFY') return CircleAlert;
    if (item.status === 'RETRY_WAIT') return RotateCcw;
    if (item.status === 'REJECTED') return X;
    if (item.status === 'IGNORED') return Ban;
    if (item.status === 'ACCEPTED') return CircleCheck;
    if (item.status === 'FAILED') return X;
    if (item.status === 'CANCELLED') return Ban;
    return CircleCheck;
  }
  return statusView(item.status, item.reason).icon;
}

function runUrl(id: string, origin: string, view = 'replay') {
  return `${origin === 'examples' ? '/examples' : ''}/runs/${encodeURIComponent(id)}?${new URLSearchParams({ from: origin, view })}`;
}

function Queue({ items, focus, selected, ready, channels }: { items: ClusterItem[]; focus: (id: string) => void; selected?: string; ready: boolean; channels?: ChannelSummary[] }) {
  const [group, setGroup] = useState<WorkGroup | 'all'>('all');
  const visible = orderedWork(items).filter((item) => group === 'all' || workState(item).group === group);
  return <div className="cluster-queue">
    <div className="cluster-filters" role="group" aria-label="筛选任务状态">{GROUPS.map(([value, label]) => <button type="button" key={value}
      aria-pressed={group === value} onClick={() => setGroup(value)}>{label}</button>)}</div>
    {visible.length ? <ul className="cluster-rows" aria-label="工作区任务">{visible.map((item) => {
      const state = workState(item);
      return <li key={item.id}><button type="button" className={`cluster-row tone-${state.tone}`} aria-pressed={selected === item.id}
        onClick={() => focus(item.id)} title={item.goal}>
        {(() => { const Icon = workIcon(item); const spinning = item.kind === 'request' ? item.status === 'PLANNING' : item.status === 'RUNNING'; return <span className={`cluster-status-glyph${state.group === 'active' ? ' is-live' : ''}${spinning ? ' is-spinning' : ''}`} role="img" aria-label={state.label} title={state.label}><Icon size={15} /></span>; })()}<span className="cluster-row-main"><strong>{item.goal}</strong>
          <small><span>{item.kind === 'task' ? `${item.tickets.completed}/${item.tickets.total} 票` : '入口请求'}</span>
            {item.channelId && channels && <span className="queue-channel"># {channels.find(({ id }) => id === item.channelId)?.name ?? item.projectId}</span>}<code style={{ color: taskColor(item.id) }}>#{item.id.slice(-6)}</code></small>
        </span><Focus size={13} className="row-focus" /></button></li>;
    })}</ul> : <div className="cluster-empty"><Inbox size={24} /><p>{!ready ? '等待读取任务' : group === 'all' ? '等待首个请求' : '此状态下暂无任务'}</p></div>}
    <p className="cluster-queue-note">保留全部未结束任务及最近 {CLUSTER_HISTORY_LIMIT} 个结束任务</p>
  </div>;
}

function TaskInspector({ item, origin, clear, refresh }: { item: ClusterItem; origin: string; clear: () => void; refresh: () => void }) {
  const state = workState(item);
  const waitingForUser = item.kind === 'task' && (item.status === 'WAITING_INPUT' || item.status === 'WAITING_REVIEW');
  const needsResume = item.kind === 'task' && !item.runnerActive && (item.status === 'BLOCKED' || item.status === 'PAUSED' || item.status === 'PENDING' || item.tickets.ready > 0);
  const requestCanRetry = item.kind === 'request' && item.status === 'RETRY_WAIT';
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  async function retryRequest() {
    if (item.kind !== 'request' || retrying) return;
    setRetrying(true);
    setRetryError(null);
    try { await retryConversation(item.conversationId, item.channelId ?? undefined); refresh(); }
    catch (failure) { setRetryError(errorText(failure)); }
    finally { setRetrying(false); }
  }
  return <section className="panel cluster-detail" aria-label="任务详情">
    <header><span className="panel-heading"><Focus size={16} /><h2>任务详情</h2></span><button type="button" onClick={clear} className="icon-control" aria-label="退出任务跟踪"><X size={16} /></button></header>
    <div className="cluster-focus-heading"><h3>{item.goal}</h3><span className={`status-badge tone-${state.tone}`}>{state.label}</span></div>
    <div className="cluster-meta"><span title={sourceLabel(item)}>{sourceLabel(item)}</span><code>#{item.id.slice(-6)}</code><time>{clock.format(new Date(item.updatedAt))}</time></div>
    {retryError && <p className="notice notice-danger" role="alert">{retryError}</p>}
    {item.kind === 'task' ? <>
      <div className="cluster-progress"><progress aria-label="票据验收进度" value={item.tickets.completed} max={Math.max(item.tickets.total, 1)} /><span>{item.tickets.completed} / {item.tickets.total} 已验收</span></div>
      {item.reason && <p className="cluster-reason">{reasonText(item.reason)}</p>}
      <div className="cluster-links">{waitingForUser && <Link className="cluster-action-link" to={runUrl(item.id, origin, 'list')}><UserRoundCheck size={14} />打开处理入口</Link>}{needsResume && <Link className="cluster-action-link" to={runUrl(item.id, origin)}><RotateCcw size={14} />打开并继续</Link>}<Link to={runUrl(item.id, origin)}><Workflow size={14} />架构回放</Link>
        <Link to={runUrl(item.id, origin, 'list')}><ListChecks size={14} />票据清单</Link>
        <Link to={runUrl(item.id, origin, 'graph')}><GitBranch size={14} />依赖图</Link>
        {origin === 'cluster' && item.channelId && <Link to={channelUrl(item.channelId, { highlight: item.id })}><Hash size={14} />进入所属频道</Link>}
        {item.status === 'COMPLETED' && <a href={downloadUrl(item.id)} download><ArrowDownToLine size={14} />下载交付物</a>}</div>
  </> : <div className="cluster-links">{requestCanRetry && <button type="button" className="cluster-action-link" disabled={retrying} onClick={() => { void retryRequest(); }}>{retrying ? <LoaderCircle size={14} className="spin" /> : <RotateCcw size={14} />}立即重试</button>}<Link className={item.status === 'CLARIFY' ? 'cluster-action-link' : undefined} to={item.channelId ? channelUrl(item.channelId, { thread: item.conversationId, highlight: item.id }) : `/chats/${encodeURIComponent(item.conversationId)}`}><MessageCircle size={14} />{item.status === 'CLARIFY' ? '打开并回复' : '查看请求与反馈'}</Link></div>}
  </section>;
}

export function ClusterWorkspace({ settings, feed, channel, channels, examples = false, onEdit }: {
  settings?: ProviderSettings | null; feed: ReturnType<typeof useCluster>; channel?: ChannelSummary; channels?: ChannelSummary[]; examples?: boolean; onEdit?: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const [wide, setWide] = useState(false);
  const [resource, setResource] = useState<ExecutionResource | null>(null);
  const { snapshot, error, refresh } = feed;
  const data = snapshot ?? EMPTY;
  const requestedId = params.get('highlight') ?? params.get('focus');
  const focused = data.items.find(({ id }) => id === requestedId);
  const conversationId = params.get('thread') ?? undefined;
  const panel = channel && params.get('panel') !== 'tasks' ? 'activity' : 'tasks';
  const origin = examples ? 'examples' : channel?.id ?? 'cluster';
  const overview = clusterView(data);
  const current = overview;
  const change = (key: string, value: string | null) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });
  const focus = (id: string | null) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    if (id) next.set('highlight', id); else next.delete('highlight');
    next.delete('focus');
    return next;
  }, { replace: true });
  const metrics = [
    { label: '规划', value: overview.planning, icon: ScanLine, style: 'plan' },
    { label: '运行', value: overview.running, icon: Activity, style: 'run' },
    { label: '执行器', value: overview.workers.length, icon: Bot, style: 'worker' },
    { label: '待处理', value: overview.attention, icon: CircleAlert, style: 'hold' },
  ];
  const delivered = orderedWork(data.items.filter((item) => item.kind === 'task' && item.status === 'COMPLETED')).slice(0, 3);
  return <div className="main-content cluster-page">
    {examples && <Link className="text-link page-back" to="/examples"><ArrowLeft size={15} />返回场景演示</Link>}
    <header className="cluster-page-heading"><div><h1>{channel ? <><Hash size={25} />{channel.name}</> : '集群总览'}</h1>
      {channel ? <p className="channel-project"><FolderCode size={14} /><code>data/projects/{channel.project.id}</code>{channel.archived && <span>已归档</span>}</p>
        : <p>查看各项目频道正在推进的任务。在左侧进入频道即可提交需求。</p>}
      {channel?.description && <p>{channel.description}</p>}</div>
      {channel && onEdit && <button className="button button-secondary" type="button" onClick={onEdit}><Settings2 size={15} />频道设置</button>}</header>
    {error && <p className="notice notice-danger" role="alert">{error} {snapshot && '显示上次读取的状态。'}</p>}
    <dl className="cluster-metrics" aria-label="当前范围的运行指标">{metrics.map(({ label, value, icon: Icon, style }) => <div key={label} data-metric={style} data-active={value > 0 || undefined}>
      <dt title={label}><Icon size={16} /><span className="cluster-visually-hidden">{label}</span></dt>
      <dd title={`${label}: ${snapshot ? value : '—'}`}>{snapshot ? value : '—'}</dd></div>)}</dl>
    <div className="cluster-layout" data-wide={wide || undefined}><div className="cluster-primary">
      {focused && (() => { const state = workState(focused); const StateIcon = workIcon(focused); return <div className="cluster-focus-strip"><Focus size={14} /><span>任务跟踪</span><strong>{focused.goal}</strong><span className={`cluster-focus-state tone-${state.tone}`} title={state.label}><StateIcon size={14} /></span><small>{focused.kind === 'task' ? `${focused.tickets.completed}/${focused.tickets.total} 票 · ${state.label}` : state.label}</small><button type="button" onClick={() => focus(null)} aria-label="退出任务跟踪"><X size={14} /></button></div>; })()}
      {requestedId && snapshot && !focused && <div className="cluster-focus-strip" role="status"><span>该记录已移出近期队列，仍可查看任务详情。</span><button type="button" onClick={() => focus(null)} aria-label="关闭任务跟踪提示"><X size={14} /></button></div>}
      <ClusterTopology view={current} scope={channel ? '本频道任务' : examples ? '演示任务' : '所有频道'} connected={Boolean(snapshot && !error)} focused={focused} focus={focus} wide={wide} toggleWidth={() => setWide(!wide)} onResource={setResource} />
      {current.workers.length > 0 && <section className="panel cluster-deliveries" aria-label="活跃票据">
        <header className="panel-header"><div className="panel-heading"><Bot size={17} /><h2>执行中的票据</h2></div><span className="panel-meta">{current.workers.length} 个实例</span></header>
        <ul>{current.workers.map((worker) => <li key={`${worker.taskId}:${worker.id}`}><button type="button" onClick={() => focus(worker.taskId)}
          title={`${worker.goal} · ${worker.profile} · ${statusView(worker.status).label}`}><code style={{ color: taskColor(worker.taskId) }}>#{worker.taskId.slice(-6)}</code>
          <strong>{worker.objective}</strong><small>{worker.profile}</small><Focus size={14} /></button></li>)}</ul>
      </section>}
      {focused ? <TaskInspector item={focused} origin={origin} clear={() => focus(null)} refresh={refresh} /> : <section className="panel cluster-deliveries" aria-label="最近结果">
        <header className="panel-header"><div className="panel-heading"><CheckCheck size={17} /><h2>最近结果</h2></div>
          <span className="panel-meta">{snapshot && <><Radio size={12} /> 更新于 {clock.format(new Date(snapshot.observedAt))}</>}</span></header>
        {delivered.length ? <ul>{delivered.map((item) => <li key={item.id}><button type="button" onClick={() => focus(item.id)}>
          <span className="cluster-done"><CheckCheck size={16} /></span><strong>{item.goal}</strong><small title={sourceLabel(item)}>{sourceLabel(item)}</small>
          <code style={{ color: taskColor(item.id) }}>#{item.id.slice(-6)}</code><CornerUpRight size={14} /></button></li>)}</ul>
          : <p className="cluster-no-delivery">{snapshot ? '任务完成后会显示在这里。' : '正在读取任务结果。'}</p>}
      </section>}
    </div><aside className="panel cluster-inspect" aria-label="工作面板">
      {channel ? <Tabs.Root className="cluster-rail-tabs" value={panel} onValueChange={(value) => change('panel', value === 'activity' ? null : 'tasks')}>
        <Tabs.List aria-label="频道面板"><Tabs.Trigger value="activity"><MessageCircle size={16} />频道动态</Tabs.Trigger><Tabs.Trigger value="tasks"><Layers size={16} />任务队列</Tabs.Trigger></Tabs.List>
      </Tabs.Root>
        : <header className="panel-header"><div className="panel-heading"><Layers size={16} /><h2>任务队列</h2></div></header>}
      <div hidden={panel !== 'tasks'}><Queue items={data.items} selected={focused?.id} focus={focus} ready={!!snapshot} channels={channel ? undefined : channels} /></div>
      {channel && <div hidden={panel !== 'activity'}>
        {conversationId && <button type="button" className="text-link channel-back" onClick={() => change('thread', null)}><ArrowLeft size={14} />返回频道动态</button>}
        <ChatWorkspace key={conversationId ?? 'main'} id={conversationId} channel={channel} visible={panel === 'activity'} settings={settings ?? null} readOnly={examples} onConversation={refresh} />
        {!conversationId && snapshot && <ChannelActivityList entries={data.activity ?? []} channel={channel} readOnly={examples} />}</div>}
      {!snapshot && !error && <p className="chat-status" role="status"><LoaderCircle size={14} className="spin" />读取集群状态</p>}
    </aside></div>
    {resource && <ResourceDialog resource={resource} channel={examples ? undefined : channel} settings={settings} close={() => setResource(null)} />}
  </div>;
}
