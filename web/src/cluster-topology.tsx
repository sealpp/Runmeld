import { Bot, CircleAlert, CirclePause, CornerUpLeft, Database, Focus, Layers, LoaderCircle, Maximize2, Minimize2, Radio, Workflow, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { ClusterItem } from '../../src/shared/cluster.ts';
import type { ExecutionResource } from '../../src/core/resources.ts';
import { WIDE_LAYOUT, assemblyResourcePath, dispatchPath, reportPath, resourcePath } from './architecture-layout.ts';
import type { Box, Module } from './architecture-layout.ts';
import type { clusterView } from './cluster-model.ts';
import { taskColor } from './cluster-model.ts';
import { MODULES, RESOURCES } from './flow-symbols.ts';
import { FLOW_STAGES } from './replay.ts';
import { EVENTS, clock } from './labels.ts';

const layout = WIDE_LAYOUT;
const edges = [
  ...layout.routes.map(({ from, to, path }) => ({ key: `${from}:${to}`, path, returning: from === 'assembler' || to === 'context' && from === 'controller' })),
  { key: 'controller:executor', path: dispatchPath(layout), returning: false },
  { key: 'executor:controller', path: reportPath(layout), returning: true },
  { key: 'resources:assembler', path: assemblyResourcePath(layout), returning: true },
  { key: 'resources:executor', path: resourcePath(layout, undefined, 'read'), returning: true },
  { key: 'executor:resources', path: resourcePath(layout, undefined, 'write'), returning: true },
];

function Tile({ box, children }: { box: Box; children: ReactNode }) {
  return <foreignObject x={box.x} y={box.y} width={box.width} height={box.height}>{children}</foreignObject>;
}

function LivePacket({ path, taskId, age }: { path: string; taskId: string; age: number }) {
  const [delay] = useState(() => -Math.min(1600, Math.max(0, age)));
  return <circle className="cluster-packet" r={4.5} fill={taskColor(taskId)} stroke="white" strokeWidth={1.5}>
    <title>{`任务 #${taskId.slice(-6)}`}</title>
    <animateMotion path={path} dur="1.6s" begin={`${delay}ms`} repeatCount="indefinite" />
  </circle>;
}

function workerIcon(status: 'ASSIGNED' | 'RUNNING') {
  return status === 'RUNNING' ? LoaderCircle : CirclePause;
}

export function ClusterTopology({ view, focused, focus, connected, wide, toggleWidth, scope, onResource }: {
  view: ReturnType<typeof clusterView>; focused?: ClusterItem; focus: (id: string | null) => void; connected: boolean;
  wide: boolean; toggleWidth: () => void; scope: string; onResource: (resource: ExecutionResource) => void;
}) {
  const marker = useId();
  const count = view.workers.length;
  const descriptions: Record<Module, string> = {
    input: '在线入口', planner: view.planning ? `${view.planning} 项规划中` : '待命',
    context: focused ? focused.goal : `${view.taskCount} 项任务`, controller: view.verifying ? `${view.verifying} 张票验收中` : `${view.ready} 张票待派发`,
    assembler: '配置生成', delivery: `${view.completed} 项完成`,
  };
  const activeEdges = connected ? view.routes : new Map<string, never[]>();
  const resources = new Set(connected ? view.recent.map((event) => event.resource) : []);
  const poolBox = layout.execution;
  const [poolOpen, setPoolOpen] = useState(false);
  useEffect(() => {
    if (!poolOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setPoolOpen(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [poolOpen]);
  return <section className="panel cluster-topology" aria-label="共享架构">
    <header className="panel-header"><div className="panel-heading"><Workflow size={17} /><h2>共享架构</h2></div>
      <div className="cluster-map-actions">{focused ? <button className="scope-reset" type="button" onClick={() => focus(null)}><CornerUpLeft size={13} />返回全部任务</button>
        : <span className="cluster-scope"><Layers size={13} />{scope}</span>}
        <button type="button" className="icon-control cluster-resize" aria-pressed={wide} title={wide ? '恢复并排布局' : '展开画布'} aria-label={wide ? '恢复并排布局' : '展开画布'} onClick={toggleWidth}>
          {wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button></div>
    </header>
    <div className="cluster-plot">
      <div className="cluster-map-stage">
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
            {packets.map((packet) => <LivePacket key={packet.key} path={path} taskId={packet.taskId}
              age={Date.parse(view.observedAt) - Date.parse(packet.createdAt)} />)}</g>;
        })}
        {(Object.keys(MODULES) as Module[]).map((key) => {
          const { icon: Icon, kind } = MODULES[key];
          const lit = connected && (key === 'planner' && view.planning > 0 || [...activeEdges.keys()].some((edge) => edge.endsWith(`:${key}`)));
          return <Tile key={key} box={layout.modules[key]}><div className="cluster-node" data-kind={kind} data-live={lit || undefined}>
            <div className="cluster-node-name"><Icon size={20} />{FLOW_STAGES[key]}</div>
            <p title={descriptions[key]}>{descriptions[key]}</p>
            {key === 'context' && <small>{focused ? '已聚焦' : '独立任务与票据'} · {view.ready} 张就绪</small>}
          </div></Tile>;
        })}
        <Tile box={layout.resourceArea}><div className="cluster-resources"><strong><Database size={19} />资源与存储</strong>
          <div className="cluster-resource-grid">{Object.entries(RESOURCES).map(([key, { icon: Icon, label }]) => <button type="button" className="cluster-resource-item" key={key}
            title={label} data-live={[...resources].some((resource) => resource === key) || undefined} onClick={() => onResource(key as ExecutionResource)}>
            <Icon size={16} />{label}</button>)}</div>
        </div></Tile>
        <Tile box={poolBox}><div className="cluster-pool" data-live={connected && count > 0 || undefined}>
          <button type="button" className="cluster-pool-trigger" aria-expanded={poolOpen} aria-controls="cluster-worker-popover"
            onClick={() => setPoolOpen((open) => !open)} onContextMenu={(event) => { event.preventDefault(); setPoolOpen(true); }}>
            <span className="cluster-pool-title"><Bot size={20} />执行器池</span><b>{count}</b>{count > 0 && <span className="cluster-pool-orbit" aria-hidden="true"><i /><i /><i /></span>}
          </button>
          <p className="cluster-pool-summary">{count ? '正在承载票据执行' : '等待票据派发'}</p>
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
      </div>
    </div>
    <footer className="cluster-map-footer"><span><Radio size={14} />最近流转</span>{view.lastEvent
      ? <><time>{clock.format(new Date(view.lastEvent.createdAt))}</time><button type="button" onClick={() => focus(view.lastEvent!.taskId)}><code style={{ color: taskColor(view.lastEvent.taskId) }}>#{view.lastEvent.taskId.slice(-6)}</code> {EVENTS[view.lastEvent.type].label}{view.lastEvent.ticketId && ` · ${view.lastEvent.ticketId}`}</button></>
      : <small>等待任务事件</small>}</footer>
  </section>;
}
