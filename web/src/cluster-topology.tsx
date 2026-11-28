import { Bot, CornerUpLeft, Database, Focus, Layers, Maximize2, Minimize2, Radio, Workflow } from 'lucide-react';
import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import type { ClusterItem } from '../../src/shared/cluster.ts';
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
  const [delay] = useState(() => -Math.max(0, age));
  return <circle className="cluster-packet" r={4.5} fill={taskColor(taskId)} stroke="white" strokeWidth={1.5}
    style={{ offsetPath: `path('${path}')`, animationDelay: `${delay}ms` }}><title>任务 #{taskId.slice(-6)}</title></circle>;
}

export function ClusterTopology({ view, focused, focus, connected, wide, toggleWidth, scope }: {
  view: ReturnType<typeof clusterView>; focused?: ClusterItem; focus: (id: string | null) => void; connected: boolean;
  wide: boolean; toggleWidth: () => void; scope: string;
}) {
  const marker = useId();
  const count = view.workers.length;
  const descriptions: Record<Module, string> = {
    input: '接收频道请求', planner: view.planning ? `${view.planning} 项规划中` : '意图与拆票',
    context: focused ? focused.goal : `${view.taskCount} 个任务记录`, controller: view.verifying ? `${view.verifying} 张票在验收` : `${view.ready} 张票待派发`,
    assembler: '按票据选配资源', delivery: `${view.completed} 项已交付`,
  };
  const activeEdges = connected ? view.routes : new Map<string, never[]>();
  const resources = new Set(connected ? view.recent.map((event) => event.resource) : []);
  const visibleWorkers = view.workers.slice(0, 4);
  const poolHeight = Math.max(layout.execution.height, 64 + visibleWorkers.length * 34);
  const poolBox = { ...layout.execution, height: poolHeight };
  return <section className="panel cluster-topology" aria-label="共享架构">
    <header className="panel-header"><div className="panel-heading"><Workflow size={17} /><h2>共享架构</h2></div>
      <div className="cluster-map-actions">{focused ? <button className="scope-reset" type="button" onClick={() => focus(null)}><CornerUpLeft size={13} />返回全部任务</button>
        : <span className="cluster-scope"><Layers size={13} />{scope}</span>}
        <button type="button" className="icon-control cluster-resize" aria-pressed={wide} title={wide ? '恢复并排布局' : '展开画布'} aria-label={wide ? '恢复并排布局' : '展开画布'} onClick={toggleWidth}>
          {wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button></div>
    </header>
    <div className="cluster-plot">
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
          <div className="cluster-resource-grid">{Object.entries(RESOURCES).map(([key, { icon: Icon, label, available }]) => <span key={key}
            title={available ? label : `${label}（设计节点）`} data-live={[...resources].some((resource) => resource === key) || undefined}>
            <Icon size={16} />{label}{!available && <small>设计</small>}</span>)}</div>
        </div></Tile>
        <Tile box={poolBox}><div className="cluster-pool" data-live={connected && count > 0 || undefined}>
          <strong><Bot size={20} />执行器池 <b>{count}</b></strong>
          {count ? <div className="cluster-worker-list">{visibleWorkers.map((worker) => <button key={`${worker.taskId}:${worker.id}`} type="button" data-task-id={worker.taskId}
            onClick={() => focus(worker.taskId)} title={`${worker.goal} · ${worker.objective} · ${worker.profile}`}>
            <i aria-hidden="true" style={{ backgroundColor: taskColor(worker.taskId) }} /><span>{worker.goal}</span><code>#{worker.taskId.slice(-6)} · {worker.ticketId}</code><Focus size={14} />
          </button>)}{count > visibleWorkers.length && <small>另有 {count - visibleWorkers.length} 个实例</small>}</div>
            : <p>等待票据派发</p>}
        </div></Tile>
      </svg>
    </div>
    <footer className="cluster-map-footer"><span><Radio size={14} />最近流转</span>{view.lastEvent
      ? <><time>{clock.format(new Date(view.lastEvent.createdAt))}</time><button type="button" onClick={() => focus(view.lastEvent!.taskId)}><code style={{ color: taskColor(view.lastEvent.taskId) }}>#{view.lastEvent.taskId.slice(-6)}</code> {EVENTS[view.lastEvent.type].label}{view.lastEvent.ticketId && ` · ${view.lastEvent.ticketId}`}</button></>
      : <small>等待任务事件</small>}</footer>
  </section>;
}
