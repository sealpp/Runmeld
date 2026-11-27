import { Background, BaseEdge, Controls, ReactFlow, ViewportPortal } from '@xyflow/react';
import type { Node, NodeProps } from '@xyflow/react';
import { Archive, ArrowRight, BookOpen, Bot, Brain, Check, ChevronRight, CircleAlert, Cpu, Database, FileDiff, FileOutput, FolderCode, Layers, LayoutGrid, Library, ListChecks, ListTree, LogIn, MessageSquareText, Network, Package, PackageCheck, Plug, RotateCcw, Target, Ticket, Workflow, Wrench, X } from 'lucide-react';
import { useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { ExecutionResource } from '../../src/core/resources.ts';
import type { TaskStatus, TicketRecord } from '../../src/core/types.ts';
import type { PublicAttempt } from '../../src/shared/dashboard.ts';
import { WIDE_LAYOUT, assemblyResourcePath, dispatchPath, executorSlots, reportPath, resourcePath } from './architecture-layout.ts';
import type { Box, Module } from './architecture-layout.ts';
import { ExecutorAssembly } from './executor-assembly.tsx';
import { StatusIcon, TicketStatusKey } from './status-icon.tsx';
import { eventLabel, EVENTS, reasonText, statusView } from './labels.ts';
import { assemblySources, CONFIG_RETURN_DELAY_MS, executorFrames, FLOW_STAGES, isAssemblyStep, PACKET_TRAVEL_MS, resourceAccess } from './replay.ts';
import type { ReplayStep, TicketState } from './replay.ts';
import '@xyflow/react/dist/style.css';
import './architecture-flow.css';

const SYMBOL_LABELS = {
  port: { label: '输入 / 交付', icon: LogIn },
  module: { label: '处理模块', icon: Workflow },
  state: { label: '任务状态', icon: Archive },
  area: { label: '区域', icon: LayoutGrid },
  instance: { label: '执行实例', icon: Bot },
  storage: { label: '存储', icon: Database },
  library: { label: '资源库', icon: Library },
  service: { label: '模型服务', icon: Cpu },
  packet: { label: '数据包', icon: Package },
} as const;
type SymbolKind = keyof typeof SYMBOL_LABELS;

const MODULES = {
  input: { icon: LogIn, description: '接收请求', kind: 'port' },
  planner: { icon: Workflow, description: '拆分任务', kind: 'module' },
  context: { icon: Archive, description: '', kind: 'state' },
  controller: { icon: Network, description: '派发与验收', kind: 'module' },
  assembler: { icon: Layers, description: '为票据组装执行配置', kind: 'module' },
  delivery: { icon: PackageCheck, description: '交付产物', kind: 'port' },
} satisfies Record<Module, { icon: typeof Bot; description: string; kind: SymbolKind }>;

const RESOURCES = {
  workspace: { icon: FolderCode, label: '项目工作区', available: true, kind: 'storage' },
  models: { icon: Cpu, label: '模型提供方', available: true, kind: 'service' },
  tools: { icon: Wrench, label: '工具库', available: true, kind: 'library' },
  mcp: { icon: Plug, label: 'MCP 库', available: false, kind: 'library' },
  skills: { icon: BookOpen, label: 'Skill 库', available: true, kind: 'library' },
  agents: { icon: Bot, label: 'Agent 配置', available: true, kind: 'library' },
  memory: { icon: Brain, label: '记忆库', available: true, kind: 'storage' },
} satisfies Record<ExecutionResource, { icon: typeof Bot; label: string; available: boolean; kind: SymbolKind }>;

const PACKETS = {
  request: { icon: MessageSquareText, label: '请求内容' },
  goal: { icon: Target, label: 'Goal' },
  task: { icon: ListTree, label: 'Task' },
  ticket: { icon: Ticket, label: 'Ticket' },
  spec: { icon: Layers, label: '执行配置' },
  bundle: { icon: Library, label: '组装资源' },
  result: { icon: FileOutput, label: '执行回报' },
  verdict: { icon: Check, label: '验收通过' },
  state: { icon: ListChecks, label: '状态更新' },
  retry: { icon: RotateCcw, label: '重试请求' },
  delivery: { icon: PackageCheck, label: '交付产物' },
  change: { icon: FileDiff, label: '资源变更' },
  ...RESOURCES,
};

type Packet = { kind: keyof typeof PACKETS; detail?: string; count?: number };
type FlowTile = Node<{ content: ReactNode }, 'architecture'>;
type FlowRoute = {
  id: string;
  path: string;
  role?: 'return' | 'resource';
  packet?: Packet;
  tone: string;
  delay?: number;
  settled?: boolean;
  bidirectional?: boolean;
};

const FIT_OPTIONS = { padding: 22, maxZoom: 1.15 };
const MOTION_STYLE = { '--flow-travel-time': `${PACKET_TRAVEL_MS}ms` } as CSSProperties;
const CONTROL_LABELS = {
  'controls.ariaLabel': '画布缩放',
  'controls.zoomIn.ariaLabel': '放大画布',
  'controls.zoomOut.ariaLabel': '缩小画布',
  'controls.fitView.ariaLabel': '适应画布',
};

function DiagramLegend() {
  return <details className="architecture-key"><summary><Layers size={14} />图例</summary><ul className="architecture-legend" aria-label="架构图图例">
    {Object.entries(SYMBOL_LABELS).map(([kind, { label, icon: Icon }]) => <li key={kind}>
      <span className="flow-symbol flow-legend-symbol" data-flow-kind={kind} aria-hidden="true"><Icon size={12} /></span>{label}
    </li>)}
    <li><span className="flow-legend-return" aria-hidden="true" />回流 / 读写</li>
    <li><span className="flow-legend-transfer" aria-hidden="true" />传输中</li>
  </ul></details>;
}

function DataIcon({ packet }: { packet: Packet }) {
  const { icon: Icon, label } = PACKETS[packet.kind];
  const description = packet.detail ? `${label} · ${packet.detail}` : label;
  return <span className="flow-data-icon" role="img" aria-label={description} title={description}>
    <Icon size={14} aria-hidden="true" />
  </span>;
}

function RoutePacket({ route, animate }: { route: FlowRoute; animate: boolean }) {
  const { packet, path, tone, delay } = route;
  if (!packet) return null;
  const packetStyle = { offsetPath: `path('${path}')`, '--packet-delay': `${delay ?? 0}ms` } as CSSProperties;
  return <span style={packetStyle} data-packet={packet.kind} data-flow-kind="packet"
    className={`flow-symbol flow-packet flow-route-packet tone-${tone}${animate ? ' flow-packet-travel' : ''}`}>
    <DataIcon packet={packet} />{packet.count !== undefined && <strong aria-hidden="true">{packet.count}</strong>}
  </span>;
}

function PacketBadge({ packet, tone }: { packet: Packet; tone: string }) {
  const { icon: Icon, label } = PACKETS[packet.kind];
  const count = packet.count === undefined ? '' : ` · ${packet.count} ${packet.kind === 'bundle' ? '类' : '张票据'}`;
  return <span className={`flow-packet-badge tone-${tone}`} title={packet.detail}><Icon size={13} aria-hidden="true" />{label}{count}</span>;
}

function transferPacket(from: Module, to: Module, type: ReplayStep['event']['type']): Packet['kind'] {
  if (from === 'input') return 'request';
  if (from === 'assembler') return type === 'ASSEMBLY_BLOCKED' ? 'state' : 'spec';
  if (to === 'delivery') return 'delivery';
  if (from === 'controller' && to === 'context') {
    if (type === 'VERIFICATION_PASSED') return 'verdict';
    if (type === 'RETRY_REQUESTED') return 'retry';
    return 'state';
  }
  return 'ticket';
}

const ROUTE_COLORS: Record<string, string> = { inactive: '#71857b', neutral: '#4c6b5e', live: '#146e96', success: '#187454', warning: '#9b661c', danger: '#a3423b' };

function FlowCard({ data }: NodeProps<FlowTile>) {
  return data.content;
}

const NODE_TYPES = { architecture: FlowCard };

function tile(id: string, box: Box, content: ReactNode, zIndex = 2): FlowTile {
  return {
    id, type: 'architecture', position: { x: box.x, y: box.y }, width: box.width, height: box.height,
    zIndex, data: { content }, ...(zIndex <= 0 ? { style: { pointerEvents: 'none' } } : {}),
  };
}

function Routes({ routes, animationKey }: { routes: FlowRoute[]; animationKey?: number }) {
  const marker = useId();
  const ordered = [...routes.filter(({ packet, settled }) => !packet && !settled), ...routes.filter(({ packet, settled }) => packet || settled)];
  return <ViewportPortal>
    <svg className="flow-lines" aria-hidden="true">
      <defs>{Object.entries(ROUTE_COLORS).map(([name, color]) => <marker key={name} id={`${marker}-${name}`} orient="auto"
        markerUnits="userSpaceOnUse" markerWidth={9} markerHeight={9} refX={8} refY={4.5}>
        <path d="M 1.5 1 L 8 4.5 L 1.5 8" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      </marker>)}{Object.entries(ROUTE_COLORS).map(([name, color]) => <marker key={name} id={`${marker}-port-${name}`} markerUnits="userSpaceOnUse" markerWidth={8} markerHeight={8} refX={4} refY={4}>
        <circle cx={4} cy={4} r={2.6} fill="white" stroke={color} strokeWidth={1.4} />
      </marker>)}</defs>
      {ordered.map(({ id, path, packet, tone, settled, role, bidirectional, delay = 0 }) => {
        const color = packet || settled ? tone : 'inactive';
        return <g key={id} data-route={id} data-state={packet ? 'active' : settled ? 'settled' : 'idle'} data-role={role}>
          {packet && <BaseEdge className="flow-route-halo" path={path} style={{ stroke: ROUTE_COLORS[color] }} interactionWidth={0} />}
          <BaseEdge path={path} className="flow-route-line" style={{ stroke: ROUTE_COLORS[color] }}
            markerStart={`url(#${marker}-port-${color})`}
            markerEnd={bidirectional && !packet ? undefined : `url(#${marker}-${color})`} interactionWidth={0} />
          {packet && <BaseEdge key={animationKey ?? 'still'} path={path} className="flow-route-dashes" interactionWidth={0}
            style={{ stroke: ROUTE_COLORS[color], animationDelay: `${delay}ms` }} />}
        </g>;
      })}
    </svg>
    {routes.map((route) => <RoutePacket key={`${route.id}:${animationKey ?? 'still'}`} route={route} animate={animationKey !== undefined} />)}
  </ViewportPortal>;
}

type ContextProps = {
  goal: string;
  tickets: TicketRecord[];
  states: ReadonlyMap<string, TicketState>;
  currentTicketId?: string | null;
  inspectorId: string;
};

function TaskContext({ goal, tickets, states, currentTicketId, publishing, inspectorId }: ContextProps & {
  publishing: boolean;
}) {
  if (tickets.length === 0) return <p className="flow-module-description">等待计划发布</p>;
  const accepted = tickets.filter(({ id }) => states.get(id)?.status === 'COMPLETED').length;
  const current = tickets.find(({ id }) => id === currentTicketId);
  const state = current && states.get(current.id);
  return <div className={`flow-context-content${publishing ? ' flow-context-publish' : ''}`}>
    <div className="flow-context-goal"><DataIcon packet={{ kind: 'goal' }} /><strong title={goal}>{goal}</strong></div>
    <div className="flow-context-meter"><progress value={accepted} max={tickets.length} aria-label="已验收票据" /><small>{accepted} / {tickets.length} 已验收</small></div>
    <button type="button" className="flow-context-open nodrag nopan" popoverTarget={inspectorId} aria-haspopup="dialog" aria-label={`查看全部 ${tickets.length} 张票据`}
      aria-description={state && current ? `${current.spec.objective}，${statusView(state.status, state.reason).label}` : undefined}>
      {state ? <StatusIcon status={state.status} reason={state.reason} /> : <Ticket size={15} />}
      <span className="flow-context-objective" title={current?.spec.objective}>{current ? current.spec.objective : `查看全部 ${tickets.length} 张票据`}</span><ChevronRight size={15} />
    </button>
  </div>;
}

function TicketInspector({ goal, tickets, states, outputTicketId, currentTicketId, inspectorId }: ContextProps & { outputTicketId?: string }) {
  return <section id={inspectorId} popover="auto" role="dialog" aria-label="任务票据" className="flow-ticket-inspector">
    <header><h3>任务票据 <small>{tickets.length}</small></h3><button type="button" popoverTarget={inspectorId} popoverTargetAction="hide" aria-label="关闭票据详情"><X size={17} /></button></header>
    <p>{goal}</p>
    <ul aria-label="已发布的票据">
      {tickets.map(({ id, spec }) => {
        const state = states.get(id);
        return <li key={id} className="flow-context-ticket" aria-current={currentTicketId === id ? 'step' : undefined}>
          <StatusIcon status={state?.status ?? 'CREATED'} reason={state?.reason} />
          <span title={id}>{spec.objective}</span>
          {id === outputTicketId && <span className="ticket-delivery-mark" role="img" aria-label="交付票" title="交付票"><PackageCheck size={15} aria-hidden="true" /></span>}
        </li>;
      })}
    </ul>
    <TicketStatusKey />
  </section>;
}

function ExecutorCard({ attempt, number, slot, phase, animate, ticket, condensed }: ReturnType<typeof executorFrames>[number] & {
  animate: boolean;
  ticket: TicketRecord | undefined;
  condensed: boolean;
}) {
  const { runtime, mockAssembly, id } = attempt.profile;
  const configuration = runtime ? `${runtime.adapter === 'codex' ? 'Codex' : 'OpenAI 兼容'} · ${runtime.model}`
    : mockAssembly ? `${mockAssembly.agent.name} · ${mockAssembly.model.name}` : `Mock · ${id}`;
  const status = statusView(attempt.status);
  return <div className={`flow-symbol flow-executor tone-${status.tone}${animate && phase !== 'live' ? ` flow-executor-${phase}` : ''}`}
    data-flow-kind="instance" data-attempt-id={attempt.id} data-instance={number} data-slot={slot} data-condensed={condensed || undefined} data-phase={phase} role="group"
    aria-label={`Executor #${number}，${status.label}`} title={`${configuration} · ${ticket?.spec.objective ?? attempt.ticketId}`}>
    <strong><Bot size={16} />Executor #{number}<StatusIcon status={attempt.status} /></strong>
    <small className="flow-executor-task" title={ticket?.spec.objective}>{ticket?.spec.objective ?? attempt.ticketId}</small>
    <small title={configuration}>{configuration}</small>
  </div>;
}

export function ArchitectureFlow({ current, attempts, resolvedAttempt, assemblyDetail, tickets, states, goal, outputTicketId, request, resourceWrites, playing, live, status, reason, controls, guide }: {
  current: ReplayStep | undefined;
  attempts: PublicAttempt[];
  resolvedAttempt?: PublicAttempt;
  assemblyDetail?: string;
  tickets: TicketRecord[];
  states: ReadonlyMap<string, TicketState>;
  goal: string;
  outputTicketId?: string;
  request?: string;
  resourceWrites: ReadonlyMap<ExecutionResource, number>;
  playing: boolean;
  live: boolean;
  status: TaskStatus;
  reason: string | null;
  controls: ReactNode;
  guide?: ReactNode;
}) {
  const layout = WIDE_LAYOUT;
  const inspectorId = useId();
  const taskStatus = statusView(status, reason);
  const event = current?.event;
  const eventTone = event?.type === 'ATTEMPT_REPORTED' && event.payload.status === 'failed' ? 'danger' : event ? EVENTS[event.type].tone : 'neutral';
  const tone = event && eventTone === 'neutral' ? 'live' : eventTone;
  const publishing = event?.type === 'TASK_CREATED';
  const selectedTicket = tickets.find(({ id }) => id === current?.ticketId);
  const executor = executorFrames(attempts, current, true);
  const slots = executorSlots(layout, Math.max(0, ...executor.map(({ slot }) => slot)));
  const activeCount = executor.filter(({ phase }) => phase !== 'retire').length;
  const parallelCount = executor.filter(({ attempt }) => attempt.status === 'RUNNING').length;
  const stopped = status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED' || (status === 'BLOCKED' && event?.type === 'TASK_BLOCKED');
  const settled = stopped && !playing;
  const moving = playing || (live && !stopped);
  const animationKey = moving ? current?.position : undefined;
  const showingInstances = activeCount > 0 || (moving && executor.length > 0);
  const accepted = tickets.filter(({ id }) => states.get(id)?.status === 'COMPLETED').length;
  const currentExecutor = executor.find(({ attempt }) => attempt.id === event?.attemptId);
  const currentAttempt = attempts.find(({ id }) => id === event?.attemptId);
  const joining = isAssemblyStep(current);
  const legacyJoin = joining && currentAttempt && !currentAttempt.assembly;
  const assembling = resolvedAttempt ?? (legacyJoin ? currentAttempt : undefined);
  const sources = assembling ? assemblySources(selectedTicket, assembling) : new Map<ExecutionResource, string[]>();
  const access = resourceAccess(current);
  const changedResource = access && RESOURCES[access.resource];
  const targetBox = currentExecutor && slots[currentExecutor.slot - 1];
  const controllerStatus = current?.controllerStatus;
  const hasResourceBundle = !settled && Boolean(resolvedAttempt) && sources.size > 0;
  const nodes: FlowTile[] = (Object.keys(layout.modules) as Module[]).map((module) => {
    const { icon: Icon, description, kind } = MODULES[module];
    const active = !settled && current?.stage === module;
    const sending = !settled && current?.from === module;
    const delivered = module === 'delivery' && settled && status === 'COMPLETED';
    const combining = module === 'assembler' && hasResourceBundle && moving;
    const showingStatus = module === 'controller' && !settled && controllerStatus;
    const content = <div className={`flow-symbol flow-module tone-${tone}${active ? ' flow-module-current' : ''}${sending ? ' flow-module-source' : ''}${delivered ? ' flow-delivered' : ''}${combining ? ' flow-module-combining' : ''}`}
      data-stage={module} data-flow-kind={kind} aria-current={active ? 'step' : undefined}>
      <div className="flow-module-heading">
        <span className="flow-module-icon">{delivered ? <Check size={18} /> : <Icon size={18} />}</span>
        <div className="flow-module-copy"><strong className="flow-module-title">{FLOW_STAGES[module]}</strong>
          {module !== 'context' && <p className={showingStatus ? 'flow-controller-status' : 'flow-module-description'}>
            {showingStatus || (delivered ? '交付完成' : description)}
          </p>}
        </div>
      </div>
      {module === 'context' && <TaskContext goal={goal} tickets={tickets} states={states} inspectorId={inspectorId}
        currentTicketId={settled ? undefined : current?.ticketId} publishing={publishing && current?.from === 'planner' && moving} />}
      {module === 'input' && event?.type === 'INPUT_RECEIVED' && <span key={animationKey} data-packet="request" data-flow-kind="packet"
        className={`flow-symbol flow-packet flow-input-packet tone-live${moving ? ' flow-packet-enter' : ''}`}><DataIcon packet={{ kind: 'request', detail: request }} /></span>}
    </div>;
    return tile(module, layout.modules[module], content);
  });

  for (const entry of executor) {
    const box = slots[entry.slot - 1];
    if (!box || (!moving && entry.phase === 'retire')) continue;
    nodes.push(tile(entry.attempt.id, box, <ExecutorCard {...entry} animate={moving} condensed={box.height < 57}
      ticket={tickets.find(({ id }) => id === entry.attempt.ticketId)} />));
  }
  for (const resource of Object.keys(RESOURCES) as ExecutionResource[]) {
    const { icon: Icon, label, available, kind } = RESOURCES[resource];
    const direction = access?.resource === resource ? access.access : sources.has(resource) ? 'read' : undefined;
    const simulated = access?.resource === resource ? access.simulated : direction === 'read' && !assembling?.profile.runtime;
    const changes = resourceWrites.get(resource);
    const items = sources.get(resource) ?? [];
    const content = <div className={`flow-symbol flow-resource${available ? '' : ' flow-resource-planned'}`}
      data-resource={resource} data-flow-kind={kind} data-access={direction} title={[label, ...items, simulated ? '模拟' : !available ? '设计节点' : ''].filter(Boolean).join(' · ')}>
      <span className="flow-resource-icon"><Icon size={16} /></span><span>{label}</span>
      {items.length > 0 ? <small className="flow-resource-selection" aria-label={`已选 ${items.length} 项`}>{items.length} 项</small>
        : changes ? <small className="flow-resource-count" aria-label={`已记录 ${changes} 项更新`}>{changes} 项</small>
          : !available && <small>{simulated ? '模拟' : '设计'}</small>}
    </div>;
    nodes.push(tile(resource, layout.resources[resource], content));
  }

  const routes: FlowRoute[] = layout.routes.map(({ from, to, path }) => {
    const active = !settled && current?.from === from && current.stage === to;
    let packet: Packet | undefined;
    if (active && publishing) {
      packet = { kind: 'task', count: tickets.length, detail: `${goal} · ${tickets.length} 张票据` };
    } else if (active && event) {
      const kind = transferPacket(from, to, event.type);
      packet = { kind, detail: kind === 'request' ? request : selectedTicket?.spec.objective };
    }
    const delivered = settled && status === 'COMPLETED' && to === 'delivery';
    const returning = from === 'assembler' || (from === 'controller' && to === 'context');
    return { id: `${from}:${to}`, path, packet, tone: delivered ? 'success' : tone, settled: delivered,
      role: returning ? 'return' : undefined, delay: hasResourceBundle && from === 'assembler' ? CONFIG_RETURN_DELAY_MS : undefined };
  });

  for (const entry of executor.length ? executor : [undefined]) {
    const slot = entry && slots[entry.slot - 1];
    const currentSlot = entry && entry === currentExecutor && !settled;
    const suffix = entry && entry.slot !== 1 ? `:${entry.slot}` : '';
    routes.push({ id: `controller:dispatch${suffix}`, path: dispatchPath(layout, slot), tone,
      packet: currentSlot && joining ? { kind: legacyJoin ? 'ticket' : 'spec', detail: selectedTicket?.spec.objective } : undefined });
    routes.push({ id: `executor:controller${suffix}`, path: reportPath(layout, slot), role: 'return', tone,
      packet: currentSlot && current?.from === 'executor' && current.stage === 'controller'
        ? { kind: event?.type === 'ATTEMPT_REPORTED' ? 'result' : 'state', detail: selectedTicket?.spec.objective } : undefined });
  }
  const bundle = [...sources].map(([resource, items]) => `${RESOURCES[resource].label}${items.length ? `（${items.join('、')}）` : ''}`);
  const resourceBundle: Packet | undefined = sources.size > 0 ? { kind: 'bundle', count: sources.size, detail: bundle.join(' · ') } : undefined;
  routes.push({ id: 'resources:assembler', path: assemblyResourcePath(layout), role: 'resource', tone: 'live',
    packet: hasResourceBundle ? resourceBundle : undefined });
  const resourceDirection = access?.access ?? 'read';
  const resourcePacket: Packet | undefined = !settled && targetBox ? access
    ? { kind: resourceDirection === 'read' ? access.resource : 'change', detail: changedResource?.label }
    : legacyJoin ? resourceBundle : undefined : undefined;
  routes.push({ id: 'resources:executor', path: resourcePath(layout, resourcePacket ? targetBox : undefined, resourceDirection), role: 'resource',
    bidirectional: true, packet: resourcePacket, tone: resourceDirection === 'read' ? 'live' : 'success' });

  const poolStatus = parallelCount > 1 ? `并行运行 ×${parallelCount}` : activeCount > 0 ? `${activeCount} 个实例` : '释放中';
  nodes.unshift(tile('resource-area', layout.resourceArea, <div className="flow-symbol flow-area flow-resource-area" data-flow-kind="area">
    <div className="flow-area-heading"><Database size={16} /><strong>资源与存储</strong></div>
  </div>, -1), tile('execution-area', layout.execution, <div className="flow-symbol flow-area flow-execution-area" data-flow-kind="area" data-parallel={parallelCount > 1 || undefined}>
    <div className="flow-area-heading"><LayoutGrid size={16} /><strong>执行区</strong>
      {showingInstances && <span>{poolStatus}</span>}
    </div>
    {!showingInstances && <div className="flow-execution-empty"><Bot size={19} />{attempts.length > 0 ? '实例已释放' : stopped ? '无运行实例' : '等待派发'}</div>}
  </div>, -1));
  if (showingInstances) slots.forEach((box, index) => nodes.push(tile(`slot-${index + 1}`, box, <div className="flow-executor-slot" aria-hidden="true">空闲槽位</div>, 0)));

  let caption = current ? eventLabel(current.event) : '等待输入';
  if (current?.parallelMilestone === 'overlap') caption = '分支并行执行';
  else if (current?.parallelMilestone === 'join') caption = '汇合已验收的分支产物';
  else if (access && changedResource) caption = `${access.simulated ? '模拟' : ''}${access.access === 'read' ? '读取' : '更新'}${changedResource.label}`;
  else if (joining && currentExecutor) caption = `派发 Executor #${currentExecutor.number}`;
  else if (publishing) caption = `发布 ${tickets.length} 张 Ticket`;
  const atInput = event?.type === 'INPUT_RECEIVED' || event?.type === 'PLANNING_STARTED';
  const badge = event?.type === 'ASSEMBLY_STARTED' || event?.type === 'ASSEMBLY_RESOLVED' ? { tone: 'live', label: '组装中' } : taskStatus;
  const FinishIcon = status === 'COMPLETED' ? Check : CircleAlert;
  const transfer = current?.from && !settled ? <span className="architecture-caption-transfer">
    {current.from === 'executor' && currentExecutor ? `Executor #${currentExecutor.number}` : FLOW_STAGES[current.from]}
    <ArrowRight size={12} />
    {current.stage === 'executor' && currentExecutor ? `Executor #${currentExecutor.number}` : FLOW_STAGES[current.stage]}
  </span> : null;
  const captionPackets = routes.filter(({ packet }) => packet).sort(({ delay: first }, { delay: second }) => (first ?? 0) - (second ?? 0));

  return <section className="panel architecture-panel" data-motion={moving ? 'on' : undefined} aria-label="架构数据流" style={MOTION_STYLE}>
    <header className="panel-header">
      <div className="panel-heading"><Workflow size={18} /><h2>架构数据流</h2></div>
      <span className={`status-badge tone-${badge.tone}`}><span />{badge.label}</span>
      {controls}
      <DiagramLegend />
    </header>
    <div className="architecture-plot">
      <ReactFlow nodes={nodes} edges={[]} nodeTypes={NODE_TYPES} fitView fitViewOptions={FIT_OPTIONS} forceColorMode="light"
        minZoom={.22} maxZoom={1.8} nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} elementsSelectable={false}
        zoomOnScroll={false} zoomOnDoubleClick={false} preventScrolling={false} proOptions={{ hideAttribution: true }} ariaLabelConfig={CONTROL_LABELS}>
        <Background color="#d5e0da" gap={20} size={1} />
        <Controls aria-label="画布缩放" showInteractive={false} fitViewOptions={FIT_OPTIONS} position="bottom-right" orientation="horizontal" />
        <Routes routes={routes} animationKey={animationKey} />
      </ReactFlow>
    </div>
    <div className={`architecture-caption tone-${settled ? taskStatus.tone : tone}`} data-settled={settled || undefined} aria-live={playing ? 'off' : 'polite'}>
      <strong>{settled && <FinishIcon size={15} aria-hidden="true" />}{settled ? taskStatus.label : caption}</strong>
      {!access && transfer}
      {settled ? <span>{assemblyDetail ?? reasonText(reason, attempts) ?? `${accepted} / ${tickets.length} 张票据已验收`}</span>
        : atInput && request ? <span className="architecture-caption-detail" title={request}>{request}</span>
        : access && currentExecutor ? <span>
          {access.access === 'read' ? changedResource?.label : `Executor #${currentExecutor.number}`}
          <ArrowRight size={12} />
          {access.access === 'read' ? `Executor #${currentExecutor.number}` : changedResource?.label}
          {typeof current?.event.payload.count === 'number' && ` · ${current.event.payload.count} 项`}
        </span>
          : assemblyDetail ? <span>{assemblyDetail}</span>
          : currentAttempt?.result?.status === 'failed' ? <span>{currentAttempt.result.summary}</span>
          : event?.type === 'ASSEMBLY_STARTED' && typeof event.payload.project === 'string' ? <span>{event.payload.project} / {String(event.payload.directory ?? '.')}</span>
          : event?.type === 'ATTEMPT_REPORTED' && currentExecutor ? <span>回报后释放槽位</span>
          : selectedTicket && <span className="architecture-caption-detail" title={selectedTicket.spec.objective}>{selectedTicket.spec.objective}</span>}
      {captionPackets.length > 0 && <div className="architecture-caption-packets" aria-label="流转数据">
        {captionPackets.map(({ id, packet, tone: packetTone }) => packet && <PacketBadge key={id} packet={packet} tone={packetTone} />)}
      </div>}
    </div>
    {guide}
    <ExecutorAssembly attempts={attempts} resolvedAttempt={resolvedAttempt} currentAttemptId={currentAttempt?.id} position={current?.position} playing={playing} />
    <TicketInspector inspectorId={inspectorId} tickets={tickets} goal={goal} states={states} currentTicketId={settled ? undefined : current?.ticketId} outputTicketId={outputTicketId} />
  </section>;
}
