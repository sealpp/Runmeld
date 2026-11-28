import { Activity, ArrowDownToLine, ArrowRight, Bot, CheckCheck, CircleAlert, CornerUpRight, FlaskConical, Focus, GitBranch, Inbox, Layers, ListChecks, LoaderCircle, PencilLine, Radio, ScanLine, Workflow, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CLUSTER_HISTORY_LIMIT } from '../../src/shared/cluster.ts';
import type { ClusterItem, ClusterSnapshot } from '../../src/shared/cluster.ts';
import type { ProviderSettings } from '../../src/shared/dashboard.ts';
import { downloadUrl, errorText, startDemo } from './api.ts';
import type { useCluster } from './api.ts';
import { ChatWorkspace } from './chat.tsx';
import { clusterView, orderedWork, taskColor, workState } from './cluster-model.ts';
import type { WorkGroup } from './cluster-model.ts';
import { ClusterTopology } from './cluster-topology.tsx';
import { clock, reasonText, statusView } from './labels.ts';

const GROUPS = [ ['all', '全部'], ['active', '进行中'], ['attention', '需处理'], ['ended', '已结束'] ] as const;
const EMPTY: ClusterSnapshot = { observedAt: '', items: [], events: [] };

function sourceLabel(item: ClusterItem) {
  return item.kind === 'task' && item.simulated ? '本地模拟' : item.projectId ?? '工作区';
}

function runUrl(id: string, view = 'replay') {
  return `/runs/${encodeURIComponent(id)}?from=cluster&view=${view}`;
}

function Queue({ items, focus, selected, ready }: { items: ClusterItem[]; focus: (id: string) => void; selected?: string; ready: boolean }) {
  const [group, setGroup] = useState<WorkGroup | 'all'>('all');
  const visible = orderedWork(items).filter((item) => group === 'all' || workState(item).group === group);
  return <div className="cluster-queue">
    <div className="cluster-filters" role="group" aria-label="筛选任务状态">{GROUPS.map(([value, label]) => <button type="button" key={value}
      aria-pressed={group === value} onClick={() => setGroup(value)}>{label}</button>)}</div>
    {visible.length ? <ul className="cluster-rows" aria-label="工作区任务">{visible.map((item) => {
      const state = workState(item);
      return <li key={item.id}><button type="button" className={`cluster-row tone-${state.tone}`} aria-pressed={selected === item.id}
        onClick={() => focus(item.id)} title={item.goal}>
        <span className="task-beacon" aria-hidden="true" /><span className="cluster-row-main"><strong>{item.goal}</strong>
          <small><span>{state.label}</span><span>{item.kind === 'task' ? `${item.tickets.completed}/${item.tickets.total} 票` : '入口请求'}</span>
            {item.kind === 'task' && item.simulated && <span>模拟</span>}<code style={{ color: taskColor(item.id) }}>#{item.id.slice(-6)}</code></small>
        </span><Focus size={13} className="row-focus" /></button></li>;
    })}</ul> : <div className="cluster-empty"><Inbox size={24} /><p>{!ready ? '等待读取任务' : group === 'all' ? '等待首个请求' : '此状态下暂无任务'}</p></div>}
    <p className="cluster-queue-note">保留全部未结束任务及最近 {CLUSTER_HISTORY_LIMIT} 个结束任务</p>
  </div>;
}

function TaskInspector({ item, clear }: { item: ClusterItem; clear: () => void }) {
  const state = workState(item);
  return <section className="panel cluster-detail" aria-label="聚焦详情">
    <header><span className="panel-heading"><Focus size={16} /><h2>当前聚焦</h2></span><button type="button" onClick={clear} className="icon-control" aria-label="清除任务聚焦"><X size={16} /></button></header>
    <div className="cluster-focus-heading"><h3>{item.goal}</h3><span className={`status-badge tone-${state.tone}`}>{state.label}</span></div>
    <div className="cluster-meta"><span title={sourceLabel(item)}>{sourceLabel(item)}</span><code>#{item.id.slice(-6)}</code><time>{clock.format(new Date(item.updatedAt))}</time></div>
    {item.kind === 'task' ? <>
      <div className="cluster-progress"><progress aria-label="票据验收进度" value={item.tickets.completed} max={Math.max(item.tickets.total, 1)} /><span>{item.tickets.completed} / {item.tickets.total} 已验收</span></div>
      {item.reason && <p className="cluster-reason">{reasonText(item.reason)}</p>}
      <div className="cluster-links"><Link to={runUrl(item.id)}><Workflow size={14} />架构回放</Link>
        <Link to={runUrl(item.id, 'list')}><ListChecks size={14} />票据清单</Link>
        <Link to={runUrl(item.id, 'graph')}><GitBranch size={14} />依赖图</Link>
        {item.status === 'COMPLETED' && <a href={downloadUrl(item.id)} download><ArrowDownToLine size={14} />下载交付物</a>}</div>
    </> : <div className="cluster-links"><Link to={`/chats/${encodeURIComponent(item.conversationId)}?panel=input&focus=${encodeURIComponent(item.id)}`}><PencilLine size={14} />查看请求与反馈</Link></div>}
  </section>;
}

export function ClusterWorkspace({ settings, feed }: { settings: ProviderSettings | null; feed: ReturnType<typeof useCluster> }) {
  const { id: conversationId } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [wide, setWide] = useState(false);
  const { snapshot, error, refresh } = feed;
  const [launching, setLaunching] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const data = snapshot ?? EMPTY;
  const requestedId = params.get('focus');
  const focused = data.items.find(({ id }) => id === requestedId);
  const panel = params.get('panel') ?? (conversationId ? 'input' : 'tasks');
  const overview = clusterView(data);
  const current = focused ? clusterView(data, focused.id) : overview;
  const change = (key: string, value: string | null) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });
  const focus = (id: string | null) => change('focus', id);
  async function parallelDemo() {
    setLaunching(true); setDemoError(null);
    try {
      const results = await Promise.allSettled([startDemo('research', 'full'), startDemo('workshop', 'weekend')]);
      const failure = results.find((result) => result.status === 'rejected');
      if (failure) setDemoError(`演示启动异常。${errorText(failure.reason)}`);
      setParams({ panel: 'tasks' }, { replace: true });
      refresh();
    } finally { setLaunching(false); }
  }
  const metrics = [
    { label: '正在规划', value: overview.planning, unit: '项请求', icon: ScanLine, style: 'plan' },
    { label: '正在运行', value: overview.running, unit: '个任务', icon: Activity, style: 'run' },
    { label: '活跃执行器', value: overview.workers.length, unit: '个实例', icon: Bot, style: 'worker' },
    { label: '需要处理', value: overview.attention, unit: '项', icon: CircleAlert, style: 'hold' },
  ];
  const delivered = orderedWork(data.items.filter((item) => item.kind === 'task' && item.status === 'COMPLETED')).slice(0, 3);
  return <div className="main-content cluster-page">
    <header className="cluster-page-heading"><div><h1>集群总览</h1><p>查看各任务如何经过规划、派发、执行与交付。</p></div>
      <button type="button" className="button button-secondary" disabled={launching || !!error} onClick={() => void parallelDemo()}
        title="同时运行工作坊和调研两个本地模拟任务"><FlaskConical size={15} />{launching ? '正在启动' : '并行演示'}</button></header>
    {(error || demoError) && <p className="notice notice-danger" role="alert">{demoError ?? `${error} ${snapshot ? '显示上次读取的状态。' : ''}`}</p>}
    <dl className="cluster-metrics" aria-label="整个工作区的运行指标">{metrics.map(({ label, value, unit, icon: Icon, style }) => <div key={label} data-metric={style}>
      <dt><Icon size={16} />{label}</dt><dd>{snapshot ? value : '—'} <small>{unit}</small></dd></div>)}</dl>
    <div className="cluster-layout" data-wide={wide || undefined}><div className="cluster-primary">
      {focused && <div className="cluster-focus-strip"><Focus size={14} /><span>聚焦</span><strong>{focused.goal}</strong><button type="button" onClick={() => focus(null)} aria-label="显示全部任务"><X size={14} /></button></div>}
      {requestedId && snapshot && !focused && <div className="cluster-focus-strip" role="status"><span>该记录已移出近期队列，正在显示整个集群。</span><button type="button" onClick={() => focus(null)} aria-label="关闭提示"><X size={14} /></button></div>}
      <ClusterTopology view={current} connected={Boolean(snapshot && !error)} focused={focused} focus={focus} wide={wide} toggleWidth={() => setWide(!wide)} />
      {current.workers.length > 0 && <section className="panel cluster-deliveries" aria-label="活跃票据">
        <header className="panel-header"><div className="panel-heading"><Bot size={17} /><h2>执行中的票据</h2></div><span className="panel-meta">{current.workers.length} 个实例</span></header>
        <ul>{current.workers.map((worker) => <li key={`${worker.taskId}:${worker.id}`}><button type="button" onClick={() => focus(worker.taskId)}
          title={`${worker.goal} · ${worker.profile} · ${statusView(worker.status).label}`}><code style={{ color: taskColor(worker.taskId) }}>#{worker.taskId.slice(-6)}</code>
          <strong>{worker.objective}</strong><small>{worker.profile}</small><Focus size={14} /></button></li>)}</ul>
      </section>}
      {focused ? <TaskInspector item={focused} clear={() => focus(null)} /> : <section className="panel cluster-deliveries" aria-label="最近交付">
        <header className="panel-header"><div className="panel-heading"><CheckCheck size={17} /><h2>最近交付</h2></div>
          <span className="panel-meta">{snapshot && <><Radio size={12} /> 更新于 {clock.format(new Date(snapshot.observedAt))}</>}</span></header>
        {delivered.length ? <ul>{delivered.map((item) => <li key={item.id}><button type="button" onClick={() => focus(item.id)}>
          <span className="cluster-done"><CheckCheck size={16} /></span><strong>{item.goal}</strong><small title={sourceLabel(item)}>{sourceLabel(item)}</small>
          <code style={{ color: taskColor(item.id) }}>#{item.id.slice(-6)}</code><CornerUpRight size={14} /></button></li>)}</ul>
          : <p className="cluster-no-delivery">{snapshot ? '交付通过验收后会显示在这里。' : '正在读取交付记录。'}</p>}
      </section>}
    </div><aside className="panel cluster-inspect" aria-label="任务与输入">
      <div className="cluster-rail-tabs" role="group" aria-label="工作面板">
        <button type="button" aria-pressed={panel !== 'input'} onClick={() => change('panel', 'tasks')}><Layers size={16} />任务队列</button>
        <button type="button" aria-pressed={panel === 'input'} onClick={() => change('panel', 'input')}><PencilLine size={16} />统一输入</button></div>
      <div hidden={panel === 'input'}><Queue items={data.items} selected={focused?.id} focus={focus} ready={!!snapshot} /></div>
      <div hidden={panel !== 'input'}><ChatWorkspace key={conversationId ?? 'main'} id={conversationId} visible={panel === 'input'} settings={settings} onConversation={(next) => {
        refresh();
        if (conversationId && next.id !== conversationId) navigate(`/chats/${encodeURIComponent(next.id)}?panel=input`, { replace: true });
      }} /></div>
      {!snapshot && !error && <p className="chat-status" role="status"><LoaderCircle size={14} className="spin" />读取集群状态</p>}
      {panel !== 'input' && <button className="cluster-compose" type="button" onClick={() => change('panel', 'input')}><PencilLine size={16} />输入新需求<ArrowRight size={15} /></button>}
    </aside></div>
  </div>;
}
