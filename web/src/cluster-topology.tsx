import { Bot, CheckCircle2, ChevronRight, CircleAlert, CircleDashed, CirclePause, CornerUpLeft, Database, Focus, Layers, ListChecks, LoaderCircle, Maximize2, Minimize2, Radio, ScanSearch, Send, Ticket, Workflow, X } from 'lucide-react';
import * as ContextMenu from '@radix-ui/react-context-menu';
import { useEffect, useId, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import type { ClusterItem, ClusterTask } from '../../src/shared/cluster.ts';
import type { ExecutionResource } from '../../src/core/resources.ts';
import { CLUSTER_LAYOUT, assemblyResourcePath, dispatchPath, reportPath, resourcePath } from './architecture-layout.ts';
import type { Box, Module } from './architecture-layout.ts';
import type { clusterView } from './cluster-model.ts';
import { taskColor } from './cluster-model.ts';
import { MODULES, RESOURCES } from './flow-symbols.ts';
import { FLOW_STAGES } from './replay.ts';
import { EVENTS, clock } from './labels.ts';
import { statusView } from './labels.ts';

const layout = CLUSTER_LAYOUT;
const edges = [
  ...layout.routes.map(({ from, to, path }) => ({ key: `${from}:${to}`, path, returning: from === 'assembler' || to === 'context' && from === 'controller' })),
  { key: 'controller:executor', path: dispatchPath(layout), returning: false },
  { key: 'executor:controller', path: reportPath(layout), returning: true },
  { key: 'resources:assembler', path: assemblyResourcePath(layout), returning: true },
  { key: 'resources:executor', path: resourcePath(layout, undefined, 'read'), returning: true },
  { key: 'executor:resources', path: resourcePath(layout, undefined, 'write'), returning: true },
];

function NodeCount({ icon: Icon, value, label, tone = 'neutral', active = false }: {
  icon: LucideIcon; value: number; label: string; tone?: string; active?: boolean;
}) {
  return <span className={`cluster-node-stat tone-${tone}${active ? ' is-live' : ''}`} role="img" aria-label={`${label}: ${value}`} title={`${label}: ${value}`}>
    <Icon size={16} aria-hidden="true" /><strong>{value}</strong>
  </span>;
}

function NodeState({ icon: Icon, label, tone = 'neutral', active = false }: {
  icon: LucideIcon; label: string; tone?: string; active?: boolean;
}) {
  return <span className={`cluster-node-state tone-${tone}${active ? ' is-live' : ''}`} role="img" aria-label={label} title={label}>
    <Icon size={18} aria-hidden="true" />
  </span>;
}

function Tile({ box, children }: { box: Box; children: ReactNode }) {
  return <foreignObject x={box.x} y={box.y} width={box.width} height={box.height}>{children}</foreignObject>;
}

function LivePacket({ path, taskId, age, focused }: { path: string; taskId: string; age: number; focused?: boolean }) {
  const [delay] = useState(() => -Math.min(1600, Math.max(0, age)));
  return <circle className="cluster-packet" data-focused={focused === undefined ? undefined : focused} r={4.5} fill={taskColor(taskId)} stroke="white" strokeWidth={1.5}>
    <title>{`任务 #${taskId.slice(-6)}`}</title>
    <animateMotion path={path} dur="1.6s" begin={`${delay}ms`} repeatCount="indefinite" />
  </circle>;
}

function workerIcon(status: 'ASSIGNED' | 'RUNNING') {
  return status === 'RUNNING' ? LoaderCircle : CirclePause;
}

function TaskContextPopover({ tasks, focus, focusId, close }: { tasks: ClusterTask[]; focus: (id: string) => void; focusId?: string; close: () => void }) {
  const ordered = [...tasks].sort((left, right) => Number(right.id === focusId) - Number(left.id === focusId));
  return <div id="cluster-task-context-popover" className="cluster-popover cluster-context-popover" role="dialog" aria-label="任务上下文详情">
    <header><div><span className="cluster-popover-kicker">TASK CONTEXT</span><h3>任务上下文</h3></div><button type="button" className="icon-control" aria-label="关闭任务上下文" onClick={close}><X size={16} /></button></header>
    {tasks.length ? <ul>{ordered.slice(0, 3).map((task) => {
      const state = statusView(task.status, task.reason);
      const StateIcon = state.icon;
      return <li key={task.id} className={`task-context-entry${task.id === focusId ? ' is-focused' : ''}`}>
        <button type="button" className="task-context-heading" onClick={() => { focus(task.id); close(); }} title={task.goal}>
          <span className={`task-context-state tone-${state.tone}`}><StateIcon size={15} className={task.runnerActive ? 'spin' : undefined} /></span>
          <span><strong>{task.goal}</strong><small>{task.tickets.completed}/{task.tickets.total} 张 Ticket · #{task.id.slice(-6)}</small></span><ChevronRight size={14} />
        </button>
        <div className="task-context-tickets">{task.ticketDetails.slice(0, 4).map((ticket) => {
          const ticketState = statusView(ticket.status, ticket.reason);
          const TicketIcon = ticketState.icon;
          return <div key={ticket.id} className="task-context-ticket"><TicketIcon size={13} className={`tone-${ticketState.tone}`} /><span><strong>{ticket.objective}</strong>{ticket.feedback && <small>{ticket.feedback}</small>}</span><code>{ticket.id}</code></div>;
        })}{task.ticketDetails.length > 4 && <small className="task-context-more">还有 {task.ticketDetails.length - 4} 张 Ticket</small>}</div>
        {task.feedback && <p className="task-context-feedback"><CheckCircle2 size={13} />{task.feedback}</p>}
      </li>;
    })}</ul> : <div className="cluster-popover-empty"><CircleDashed size={18} /><span>当前没有活跃任务</span></div>}
    {tasks.length > 3 && <footer><span>当前显示 3 项</span><small>还有 {tasks.length - 3} 项任务，可从任务队列查看</small></footer>}
  </div>;
}

export function ClusterTopology({ view, focused, focus, connected, wide, toggleWidth, scope, onResource }: {
  view: ReturnType<typeof clusterView>; focused?: ClusterItem; focus: (id: string | null) => void; connected: boolean;
  wide: boolean; toggleWidth: () => void; scope: string; onResource: (resource: ExecutionResource) => void;
}) {
  const marker = useId();
  const count = view.workers.length;
  const contextActive = view.tasks.some((task) => task.runnerActive);
  const assemblyActive = connected && view.recent.some(({ type }) => type === 'ASSEMBLY_STARTED');
  const activeEdges = connected ? view.routes : new Map<string, never[]>();
  const resources = new Set(connected ? view.recent.map((event) => event.resource) : []);
  const poolBox = layout.execution;
  const [poolOpen, setPoolOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  useEffect(() => {
    if (!poolOpen && !contextOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setPoolOpen(false); setContextOpen(false); } };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [poolOpen, contextOpen]);
  return <section className="panel cluster-topology" aria-label="共享架构">
    <header className="panel-header"><div className="panel-heading"><Workflow size={17} /><h2>共享架构</h2></div>
      <div className="cluster-map-actions">{focused ? <button className="scope-reset" type="button" onClick={() => focus(null)}><CornerUpLeft size={13} />清除高亮</button>
        : <span className="cluster-scope"><Layers size={13} />{scope}</span>}
        <button type="button" className="icon-control cluster-resize" aria-pressed={wide} title={wide ? '恢复并排布局' : '展开画布'} aria-label={wide ? '恢复并排布局' : '展开画布'} onClick={toggleWidth}>
          {wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button></div>
    </header>
    <div className="cluster-plot">
      <div className="cluster-map-stage" data-focused={focused?.id}>
      <svg viewBox="-14 -12 1148 462" className="cluster-map" aria-label="工作集群拓扑" role="group">
        <defs>{['idle', 'live'].map((state) => <marker key={state} id={`${marker}-${state}`} viewBox="0 0 8 8" markerWidth="5" markerHeight="5" refX="7" refY="4" orient="auto">
          <path d="M1 1L7 4L1 7" fill="none" stroke={state === 'live' ? '#0b8065' : '#83998c'} strokeWidth="1.4" />
        </marker>)}</defs>
        {edges.map((edge) => {
          const packets = activeEdges.get(edge.key) ?? [];
          const lit = packets.length > 0;
          if (edge.key === 'executor:resources' && !lit) return null;
          const path = edge.key.endsWith(':resources') || edge.key === 'resources:executor'
            ? resourcePath({ ...layout, execution: poolBox }, undefined, edge.key.endsWith(':resources') ? 'write' : 'read') : edge.path;
          return <g key={edge.key}><path d={path} className="cluster-edge" data-live={lit || undefined} data-return={edge.returning || undefined}
            markerEnd={`url(#${marker}-${lit ? 'live' : 'idle'})`} />
            {packets.map((packet) => <LivePacket key={packet.key} path={path} taskId={packet.taskId} focused={focused ? packet.taskId === focused.id : undefined}
              age={Date.parse(view.observedAt) - Date.parse(packet.createdAt)} />)}</g>;
        })}
        {(Object.keys(MODULES) as Module[]).map((key) => {
          const { icon: Icon, kind } = MODULES[key];
          const lit = connected && (key === 'planner' && view.planning > 0 || [...activeEdges.keys()].some((edge) => edge.endsWith(`:${key}`)));
          return <Tile key={key} box={layout.modules[key]}>{key === 'context' ? <button type="button" className="cluster-node cluster-context-trigger" data-kind={kind} data-live={lit || undefined}
            aria-expanded={contextOpen} aria-controls="cluster-task-context-popover" onClick={() => { setContextOpen((open) => !open); setPoolOpen(false); }}>
            <span className="cluster-node-name"><Icon size={20} />{FLOW_STAGES[key]}</span>
            <span className="cluster-node-stats cluster-context-stats">
              <NodeCount icon={ListChecks} value={view.tasks.length} label="任务" tone={contextActive ? 'live' : 'neutral'} active={contextActive} />
              <NodeCount icon={Ticket} value={view.ready} label="待派发 Ticket" tone={view.ready > 0 ? 'live' : 'neutral'} active={view.ready > 0} />
            </span>
          </button> : <div className="cluster-node" data-kind={kind} data-live={lit || undefined}>
            <div className="cluster-node-name"><Icon size={20} />{FLOW_STAGES[key]}</div>
            {key === 'input' && <NodeState icon={connected ? Radio : CircleDashed} label={connected ? '入口在线' : '入口离线'} tone={connected ? 'success' : 'neutral'} active={connected} />}
            {key === 'planner' && <NodeCount icon={view.planning > 0 ? LoaderCircle : CircleDashed} value={view.planning} label="规划中" tone={view.planning > 0 ? 'live' : 'neutral'} active={view.planning > 0} />}
            {key === 'controller' && <span className="cluster-node-stats">
              <NodeCount icon={Send} value={view.ready} label="待派发 Ticket" tone={view.ready > 0 ? 'live' : 'neutral'} active={view.ready > 0} />
              <NodeCount icon={ScanSearch} value={view.verifying} label="验收中 Ticket" tone={view.verifying > 0 ? 'live' : 'neutral'} active={view.verifying > 0} />
            </span>}
            {key === 'assembler' && <NodeState icon={assemblyActive ? LoaderCircle : Layers} label={assemblyActive ? '执行配置组装中' : '执行配置待命'} tone={assemblyActive ? 'live' : 'neutral'} active={assemblyActive} />}
          </div>}</Tile>;
        })}
        <Tile box={layout.resourceArea}><div className="cluster-resources"><strong><Database size={19} />资源与存储</strong>
          <div className="cluster-resource-grid">{Object.entries(RESOURCES).map(([key, { icon: Icon, label }]) => <button type="button" className="cluster-resource-item" key={key}
            title={label} data-live={[...resources].some((resource) => resource === key) || undefined} onClick={() => onResource(key as ExecutionResource)}>
            <Icon size={16} />{label}</button>)}</div>
        </div></Tile>
        <Tile box={poolBox}><div className="cluster-pool" data-live={connected && count > 0 || undefined}>
          <ContextMenu.Root><ContextMenu.Trigger asChild><button type="button" className="cluster-pool-trigger" aria-expanded={poolOpen} aria-controls="cluster-worker-popover"
            onClick={() => setPoolOpen((open) => !open)}>
            <span className="cluster-pool-title"><Bot size={20} />执行器池</span><b>{count}</b>{count > 0 && <span className="cluster-pool-orbit" aria-hidden="true"><i /><i /><i /></span>}
          </button></ContextMenu.Trigger>
          <ContextMenu.Portal><ContextMenu.Content className="cluster-context-menu"><ContextMenu.Item className="cluster-context-menu-item" onSelect={() => setPoolOpen(true)}>查看执行器列表</ContextMenu.Item></ContextMenu.Content></ContextMenu.Portal></ContextMenu.Root>
          <p className={`cluster-pool-summary${count > 0 ? ' is-live' : ''}`} role="img" aria-label={count ? '正在承载 Ticket 执行' : '等待 Ticket 派发'} title={count ? '正在承载 Ticket 执行' : '等待 Ticket 派发'}>
            {count > 0 ? <LoaderCircle size={17} aria-hidden="true" className="spin" /> : <CircleDashed size={17} aria-hidden="true" />}
            <span className="cluster-visually-hidden">{count ? '正在承载 Ticket 执行' : '等待 Ticket 派发'}</span>
          </p>
        </div></Tile>
      </svg>
      {poolOpen && <div id="cluster-worker-popover" className="cluster-popover cluster-worker-popover" role="dialog" aria-label="活跃执行器">
        <header><div><span className="cluster-popover-kicker">LIVE EXECUTION</span><h3>活跃执行器</h3></div><button type="button" className="icon-control" aria-label="关闭执行器面板" onClick={() => setPoolOpen(false)}><X size={16} /></button></header>
        {count ? <ul>{view.workers.map((worker) => { const Icon = workerIcon(worker.status); return <li key={`${worker.taskId}:${worker.id}`}>
          <button type="button" onClick={() => { focus(worker.taskId); setPoolOpen(false); }} title={`${worker.goal} · ${worker.objective} · ${worker.profile}`}>
            <span className="cluster-popover-worker-icon" style={{ '--task-color': taskColor(worker.taskId) } as CSSProperties}><Icon size={15} className={worker.status === 'RUNNING' ? 'spin' : undefined} /></span>
            <span className="cluster-popover-worker-copy"><strong>{worker.objective}</strong><small>{worker.goal}</small></span>
            <code>#{worker.taskId.slice(-6)}</code><Focus size={14} />
          </button>
        </li>; })}</ul> : <div className="cluster-popover-empty"><CircleAlert size={18} /><span>当前没有活跃执行器</span></div>}
        <footer><span><LoaderCircle size={13} className="spin" />实时状态</span><small>每次状态更新都会重新计算</small></footer>
      </div>}
      {contextOpen && <TaskContextPopover tasks={view.tasks} focus={focus} focusId={focused?.id} close={() => setContextOpen(false)} />}
      </div>
    </div>
    <footer className="cluster-map-footer"><span><Radio size={14} />最近流转</span>{view.lastEvent
      ? <><time>{clock.format(new Date(view.lastEvent.createdAt))}</time><button type="button" onClick={() => focus(view.lastEvent!.taskId)}><code style={{ color: taskColor(view.lastEvent.taskId) }}>#{view.lastEvent.taskId.slice(-6)}</code> {EVENTS[view.lastEvent.type].label}{view.lastEvent.ticketId && ` · ${view.lastEvent.ticketId}`}</button></>
      : <small>等待任务事件</small>}</footer>
  </section>;
}
