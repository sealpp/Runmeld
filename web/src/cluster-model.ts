import type { ClusterItem, ClusterSnapshot } from '../../src/shared/cluster.ts';
import { isTerminalTask } from '../../src/core/state-machine.ts';
import { statusView } from './labels.ts';
import { clusterTransfer } from './replay.ts';

export type WorkGroup = 'active' | 'attention' | 'ended';

export function workState(item: ClusterItem): { group: WorkGroup; label: string; tone: string } {
  if (item.kind === 'request') {
    if (item.status === 'PLANNING') return { group: 'active', label: '规划中', tone: 'live' };
    if (item.status === 'CLARIFY') return { group: 'attention', label: '待澄清', tone: 'warning' };
    if (item.status === 'RETRY_WAIT') return { group: 'attention', label: '待重试', tone: 'warning' };
    if (item.status === 'REJECTED') return { group: 'attention', label: '未处理', tone: 'danger' };
    if (item.status === 'IGNORED') return { group: 'ended', label: '已忽略', tone: 'neutral' };
    if (item.status === 'ACCEPTED') return { group: 'ended', label: '已接收', tone: 'neutral' };
    return { group: item.status === 'FAILED' ? 'attention' : 'ended', ...statusView(item.status) };
  }
  if (item.status === 'PAUSED' || item.status === 'PAUSE_REQUESTED' || item.status === 'WAITING_INPUT' || item.status === 'WAITING_REVIEW') {
    return { group: 'attention', ...statusView(item.status, item.reason) };
  }
  if (!isTerminalTask(item.status) && item.status !== 'BLOCKED') {
    if (item.runnerActive) return { group: 'active', ...statusView(item.status) };
    return { group: 'attention', label: '待恢复', tone: 'warning' };
  }
  return { group: item.status === 'FAILED' || item.status === 'BLOCKED' ? 'attention' : 'ended', ...statusView(item.status) };
}

export function orderedWork(items: ClusterItem[]): ClusterItem[] {
  const priority = { active: 0, attention: 1, ended: 2 };
  return [...items].sort((left, right) => priority[workState(left).group] - priority[workState(right).group]
    || right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
}

const TASK_COLORS = ['#09694e', '#465a9e', '#976018', '#086d82', '#89508e', '#985446'];

export function taskColor(id: string): string {
  const hash = [...id].reduce((value, character) => (Math.imul(value, 31) + character.charCodeAt(0)) >>> 0, 0);
  return TASK_COLORS[hash % TASK_COLORS.length]!;
}

export function clusterView(snapshot: ClusterSnapshot, highlightId?: string | null) {
  const items = highlightId ? snapshot.items.filter(({ id }) => id === highlightId) : snapshot.items;
  const tasks = items.filter((item) => item.kind === 'task');
  const active = tasks.filter((task) => workState(task).group === 'active');
  const planning = items.filter((item) => item.status === 'PLANNING').length;
  const workers = active.flatMap((task) => task.executors.map((worker) => ({ ...worker, taskId: task.id, goal: task.goal, simulated: task.simulated })));
  const contextTasks = tasks.filter((task) => workState(task).group !== 'ended')
    .sort((left, right) => Number(right.runnerActive) - Number(left.runnerActive) || right.updatedAt.localeCompare(left.updatedAt));
  const ids = new Set(tasks.map(({ id }) => id));
  const events = snapshot.events.filter((event) => ids.has(event.taskId));
  const recent = events.filter((event) => Date.parse(snapshot.observedAt) - Date.parse(event.createdAt) <= 2500);
  const routes = new Map<string, { key: string; taskId: string; createdAt: string }[]>();
  function record(route: string, key: string, taskId: string, createdAt: string) {
    const packets = routes.get(route) ?? [];
    packets.push({ key, taskId, createdAt });
    routes.set(route, packets);
  }
  for (const item of items) {
    if (item.status === 'PLANNING' && Date.parse(snapshot.observedAt) - Date.parse(item.updatedAt) <= 2500) record('input:planner', item.id, item.id, item.updatedAt);
  }
  for (const { seq, taskId, type, access, createdAt } of recent) {
    const { from, stage } = clusterTransfer(type);
    const add = (route: string) => record(route, String(seq), taskId, createdAt);
    if (from) add(`${from}:${stage}`);
    if (type === 'ASSEMBLY_RESOLVED') add('resources:assembler');
    if (access === 'read') add('resources:executor');
    if (access === 'write') add('executor:resources');
  }
  return {
    planning, running: active.length, workers, tasks: contextTasks, attention: items.filter((item) => workState(item).group === 'attention').length,
    ready: active.reduce((total, task) => total + task.tickets.ready, 0), verifying: active.reduce((total, task) => total + task.tickets.verifying, 0),
    completed: tasks.filter(({ status }) => status === 'COMPLETED').length, taskCount: tasks.length,
    routes, recent, lastEvent: events[0], observedAt: snapshot.observedAt,
  };
}
