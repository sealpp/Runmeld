import { Background, BaseEdge, Controls, MarkerType, Position, ReactFlow } from '@xyflow/react';
import type { Edge, EdgeProps, Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { TicketRecord } from '../../src/core/types.ts';
import { statusView } from './labels.ts';
import type { TicketState } from './replay.ts';
import { StatusIcon } from './status-icon.tsx';

const EDGE_COLOR = '#5f786c';
const HANDOFF_COLOR = '#087760';
const NODE_WIDTH = 215;
const COLUMN_GAP = 252;

type BypassEdge = Edge<{ laneX: number }, 'bypass'>;

function BypassDependency({ sourceX, sourceY, targetX, targetY, data, markerEnd, style }: EdgeProps<BypassEdge>) {
  if (!data) return null;
  const exitY = sourceY + 12;
  const entryY = targetY - 12;
  const path = `M ${sourceX} ${sourceY} V ${exitY} H ${data.laneX} V ${entryY} H ${targetX} V ${targetY}`;
  return <BaseEdge path={path} markerEnd={markerEnd} style={style} />;
}

const EDGE_TYPES = { bypass: BypassDependency };

export function TaskGraph({ tickets, states, selected, select, vertical = false, active, handoffs, attemptCounts, outputTicketId, live = false }: {
  tickets: TicketRecord[];
  states: ReadonlyMap<string, TicketState>;
  selected: string | undefined;
  select: (ticketId: string) => void;
  vertical?: boolean;
  active?: string | null;
  handoffs?: readonly string[];
  attemptCounts?: ReadonlyMap<string, number>;
  outputTicketId?: string;
  live?: boolean;
}) {
  const tiers = new Map<string, number>();
  const rows = new Map<number, number>();
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  function tier(id: string): number {
    const previous = tiers.get(id);
    if (previous !== undefined) return previous;
    const dependencies = byId.get(id)?.spec.dependencies ?? [];
    const level = dependencies.length ? Math.max(...dependencies.map(tier)) + 1 : 0;
    tiers.set(id, level);
    return level;
  }

  const nodes: Node[] = tickets.map((ticket) => {
    const level = tier(ticket.id);
    const row = rows.get(level) ?? 0;
    rows.set(level, row + 1);
    const state = states.get(ticket.id);
    const status = state?.status ?? 'CREATED';
    const { label, tone } = statusView(status, state?.reason);
    const current = ticket.id === active;
    const resultTicket = ticket.id === outputTicketId;
    const attemptCount = attemptCounts?.get(ticket.id) ?? 0;
    return {
      id: ticket.id, position: vertical ? { x: row * COLUMN_GAP, y: level * 134 } : { x: level * 270, y: row * 110 },
      sourcePosition: vertical ? Position.Bottom : Position.Right, targetPosition: vertical ? Position.Top : Position.Left,
      className: `ticket-graph-node tone-${tone}${selected === ticket.id ? ' is-selected' : ''}${current ? ' is-current' : ''}`,
      ariaLabel: `${ticket.spec.objective} ${label}${current ? '，当前事件' : ''}${resultTicket ? '，结果票' : ''}`,
      ariaRole: 'button',
      domAttributes: { 'aria-pressed': selected === ticket.id },
      data: { label: <div className="graph-node-text">
        <div className="graph-node-heading"><StatusIcon status={status} reason={state?.reason} /><strong title={ticket.spec.objective}>{ticket.spec.objective}</strong></div>
        <div className="graph-node-badges">
          {current && <span className="graph-node-current">当前事件</span>}{resultTicket && <span className="graph-node-result">结果票</span>}
          {attemptCounts && <small>尝试 {attemptCount} / {ticket.spec.maxAttempts}</small>}
        </div>
      </div> },
    };
  });
  const rightEdge = nodes.reduce((right, node) => Math.max(right, node.position.x + NODE_WIDTH), 0);
  let bypassCount = 0;
  const edges: Edge[] = tickets.flatMap((ticket) => ticket.spec.dependencies.map((dependency) => {
    const transferring = ticket.id === active && handoffs?.includes(dependency);
    const color = transferring ? HANDOFF_COLOR : EDGE_COLOR;
    const bypass = vertical && tier(ticket.id) - tier(dependency) > 1;
    const data = bypass ? { laneX: rightEdge + 30 + (bypassCount++ % 4) * 12 } : undefined;
    return {
      id: `${dependency}:${ticket.id}`, source: dependency, target: ticket.id, type: bypass ? 'bypass' : 'smoothstep', data,
      className: transferring ? 'is-handoff' : undefined, zIndex: transferring ? 1 : 0,
      animated: Boolean(transferring && live),
      markerEnd: { type: MarkerType.ArrowClosed, color }, style: { stroke: color, strokeWidth: transferring ? 2.8 : 1.5 },
    };
  }));
  return <div className="task-graph" aria-label="Ticket 依赖图" onKeyDownCapture={(event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const id = (event.target as HTMLElement).closest('.react-flow__node')?.getAttribute('data-id');
    if (!id) return;
    event.preventDefault();
    event.stopPropagation();
    select(id);
  }}>
    <ReactFlow nodes={nodes} edges={edges} edgeTypes={EDGE_TYPES} forceColorMode="light" fitView fitViewOptions={{ padding: 0.2, maxZoom: 1.05 }}
      nodesDraggable={false} nodesConnectable={false} minZoom={0.18} maxZoom={1.6} proOptions={{ hideAttribution: true }}
      onNodeClick={(_event, node) => select(node.id)}>
      <Background color="#d9e5de" gap={18} />
      <Controls showInteractive={false} position="bottom-right" />
    </ReactFlow>
  </div>;
}
