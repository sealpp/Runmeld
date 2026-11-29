import { Position, getSmoothStepPath } from '@xyflow/react';
import { EXECUTION_RESOURCES } from '../../src/core/resources.ts';
import type { ExecutionResource } from '../../src/core/resources.ts';
import type { FlowStage } from './replay.ts';

export type Box = { x: number; y: number; width: number; height: number };
export type Module = Exclude<FlowStage, 'executor'>;
type Point = { x: number; y: number; side: Position };
type Route = { from: Module; to: Module; path: string };

export interface Layout {
  modules: Record<Module, Box>;
  resources: Record<ExecutionResource, Box>;
  execution: Box;
  resourceArea: Box;
  routes: Route[];
}

function port(box: Box, side: Position, fraction = .5): Point {
  const clearance = 0;
  if (side === Position.Left || side === Position.Right) {
    return { x: side === Position.Left ? box.x - clearance : box.x + box.width + clearance, y: box.y + box.height * fraction, side };
  }
  return { x: box.x + box.width * fraction, y: side === Position.Top ? box.y - clearance : box.y + box.height + clearance, side };
}

function route(source: Point, target: Point, center: { centerX?: number; centerY?: number } = {}): string {
  return getSmoothStepPath({
    sourceX: source.x, sourceY: source.y, sourcePosition: source.side,
    targetX: target.x, targetY: target.y, targetPosition: target.side,
    borderRadius: 12, offset: 13, ...center,
  })[0];
}

const modules = {
  input: { x: 0, y: 43, width: 132, height: 74 },
  planner: { x: 170, y: 43, width: 154, height: 74 },
  context: { x: 370, y: 0, width: 304, height: 160 },
  controller: { x: 726, y: 43, width: 177, height: 74 },
} satisfies Partial<Record<Module, Box>>;

const assembler: Box = { x: 370, y: 234, width: 304, height: 74 };
const resourceArea: Box = { x: 0, y: 234, width: 324, height: 202 };
const execution: Box = { x: 726, y: 234, width: 394, height: 138 };

function makeLayout(context: Box, contextReturnFraction: number): Layout {
  const moduleLayout = { ...modules, context, assembler } as Record<Module, Box>;
  const resources = Object.fromEntries(EXECUTION_RESOURCES.map((resource, index) => [resource, {
    x: resourceArea.x + 12 + (index % 2) * 154,
    y: resourceArea.y + 40 + Math.floor(index / 2) * 38,
    width: 146, height: 34,
  }])) as Record<ExecutionResource, Box>;
  return {
    modules: moduleLayout,
    execution,
    resourceArea,
    resources,
    routes: [
      { from: 'input', to: 'planner', path: route(port(moduleLayout.input, Position.Right), port(moduleLayout.planner, Position.Left)) },
      { from: 'planner', to: 'context', path: route(port(moduleLayout.planner, Position.Right), port(moduleLayout.context, Position.Left)) },
      { from: 'context', to: 'controller', path: route(port(moduleLayout.context, Position.Right), port(moduleLayout.controller, Position.Left)) },
      { from: 'controller', to: 'context', path: route(port(moduleLayout.controller, Position.Left, 58 / 74), port(moduleLayout.context, Position.Right, contextReturnFraction)) },
      { from: 'controller', to: 'assembler', path: route(port(moduleLayout.controller, Position.Bottom, .15), port(assembler, Position.Top, .55), { centerY: 182 }) },
      { from: 'assembler', to: 'controller', path: route(port(assembler, Position.Top, .72), port(moduleLayout.controller, Position.Bottom, .3), { centerY: 204 }) },
    ],
  };
}

export const WIDE_LAYOUT: Layout = makeLayout({ x: 370, y: 0, width: 304, height: 160 }, 101 / 160);
export const CLUSTER_LAYOUT: Layout = makeLayout({ x: 370, y: 36, width: 304, height: 88 }, 65 / 88);

export function executorSlots(layout: Layout, count: number): Box[] {
  const { x, y, width, height } = layout.execution;
  const columns = 2;
  const rows = Math.max(1, Math.ceil(count / columns));
  const cardWidth = (width - 30) / columns;
  const cardHeight = (height - 50 - (rows - 1) * 6) / rows;
  return Array.from({ length: columns * rows }, (_, index) => ({
    x: x + 10 + (index % columns) * (cardWidth + 10),
    y: y + 40 + Math.floor(index / columns) * (cardHeight + 6),
    width: cardWidth, height: cardHeight,
  }));
}

function executionPorts(layout: Layout, executor: Box | undefined, fraction: number) {
  const home = port(executorSlots(layout, 1)[0]!, Position.Top, fraction);
  const controller = { ...port(layout.modules.controller, Position.Bottom), x: home.x };
  const instance = executor ? port(executor, Position.Top, fraction) : { ...port(layout.execution, Position.Top), x: home.x };
  return { controller, instance };
}

export function dispatchPath(layout: Layout, executor?: Box): string {
  const { controller, instance } = executionPorts(layout, executor, .5);
  return route(controller, instance, { centerY: 207 });
}

export function reportPath(layout: Layout, executor?: Box): string {
  const { controller, instance } = executionPorts(layout, executor, .76);
  return route(instance, controller, { centerY: 174 });
}

export function assemblyResourcePath(layout: Layout): string {
  const target = layout.modules.assembler;
  const fraction = (target.y + target.height / 2 - layout.resourceArea.y) / layout.resourceArea.height;
  return route(port(layout.resourceArea, Position.Right, fraction), port(target, Position.Left));
}

export function resourcePath(layout: Layout, executor: Box | undefined, access: 'read' | 'write'): string {
  const corridorY = layout.execution.y + layout.execution.height + 24;
  const source = port(layout.resourceArea, Position.Right, (corridorY - layout.resourceArea.y) / layout.resourceArea.height);
  const target = port(executor ?? layout.execution, Position.Bottom, executor ? .5 : .26);
  return access === 'read' ? route(source, target) : route(target, source);
}
