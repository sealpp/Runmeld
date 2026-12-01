import { Ban, Check, CircleAlert, CircleDashed, CirclePause, CirclePlay, Clock3, Hourglass, LoaderCircle, Pause, RotateCcw, ScanSearch, Send, UserRoundCheck, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AttemptStatus, EventRecord, EventType, TaskStatus, TicketStatus } from '../../src/core/types.ts';
import type { PublicAttempt } from '../../src/shared/dashboard.ts';

export type RunStatus = TaskStatus | TicketStatus | AttemptStatus;

export const EVENT_ACTOR_LABELS = {
  user: '用户', planner: 'Planner', controller: 'Controller', assembler: 'Assembler',
  executor: 'Executor', verifier: 'Verifier', system: '系统', external: '外部',
} as const;

const STATUSES: Record<RunStatus, { label: string; tone: string; icon: LucideIcon }> = {
  PENDING: { label: '待启动', tone: 'neutral', icon: Clock3 },
  CREATED: { label: '待调度', tone: 'neutral', icon: CircleDashed },
  READY: { label: '待执行', tone: 'neutral', icon: CirclePlay },
  ASSIGNED: { label: '已分配', tone: 'live', icon: Send },
  RUNNING: { label: '运行中', tone: 'live', icon: LoaderCircle },
  VERIFYING: { label: '验收中', tone: 'live', icon: ScanSearch },
  WAITING_INPUT: { label: '等待输入', tone: 'warning', icon: CircleAlert },
  WAITING_REVIEW: { label: '等待审核', tone: 'warning', icon: UserRoundCheck },
  PAUSE_REQUESTED: { label: '正在暂停', tone: 'warning', icon: Pause },
  PAUSED: { label: '已暂停', tone: 'warning', icon: Pause },
  COMPLETED: { label: '已完成', tone: 'success', icon: Check },
  SUCCEEDED: { label: '执行成功', tone: 'success', icon: Check },
  BLOCKED: { label: '已阻塞', tone: 'warning', icon: CirclePause },
  FAILED: { label: '已失败', tone: 'danger', icon: X },
  INTERRUPTED: { label: '已中断', tone: 'warning', icon: CircleAlert },
  CANCELLED: { label: '已取消', tone: 'neutral', icon: Ban },
};

export function statusView(status: RunStatus, reason?: string | null) {
  if (status === 'BLOCKED' && reason === 'dependencies_pending') return { label: '等待依赖', tone: 'neutral', icon: Hourglass };
  if (status === 'READY' && reason === 'retry_requested') return { label: '等待重试', tone: 'warning', icon: RotateCcw };
  return STATUSES[status];
}

export const EVENTS: Record<EventType, { label: string; tone: string; key?: boolean }> = {
  INPUT_RECEIVED: { label: '收到用户输入', tone: 'neutral', key: true },
  PLANNING_STARTED: { label: '开始拆分需求', tone: 'live', key: true },
  REQUEST_ROUTED: { label: 'Request 已路由', tone: 'neutral', key: true },
  PLAN_CORRECTION_REQUESTED: { label: '计划校验后重新拆分', tone: 'warning', key: true },
  TASK_CREATED: { label: '任务已创建', tone: 'neutral', key: true },
  TICKET_READY: { label: 'Ticket 已就绪', tone: 'neutral' },
  TICKET_BLOCKED: { label: 'Ticket 等待条件', tone: 'warning' },
  TICKET_FAILED: { label: 'Ticket 已失败', tone: 'danger', key: true },
  DECISION_RECORDED: { label: 'Controller 记录调度决策', tone: 'neutral' },
  ASSEMBLY_STARTED: { label: '开始组装执行配置', tone: 'live', key: true },
  ASSEMBLY_RESOLVED: { label: '组装配置已就绪', tone: 'live', key: true },
  ASSEMBLY_BLOCKED: { label: '组装受阻', tone: 'warning', key: true },
  ATTEMPT_ASSIGNED: { label: '尝试已分配', tone: 'live' },
  ATTEMPT_STARTED: { label: '开始执行', tone: 'live', key: true },
  AGENT_ACTIVITY: { label: 'Agent 活动', tone: 'live', key: true },
  ATTEMPT_REPORTED: { label: '收到执行报告', tone: 'neutral' },
  ATTEMPT_RECOVERED: { label: '恢复待派发的尝试', tone: 'live', key: true },
  ATTEMPT_INTERRUPTED: { label: '执行结果无法确认', tone: 'warning', key: true },
  REPORT_IGNORED: { label: '执行报告已忽略', tone: 'neutral' },
  VERIFICATION_STARTED: { label: '开始验收', tone: 'live' },
  VERIFICATION_PASSED: { label: '验收通过', tone: 'success', key: true },
  VERIFICATION_FAILED: { label: '验收未通过', tone: 'danger', key: true },
  VERIFICATION_UNKNOWN: { label: '验收结果未知', tone: 'warning', key: true },
  HUMAN_REVIEW_REQUESTED: { label: '等待用户审核', tone: 'warning', key: true },
  HUMAN_REVIEW_RESOLVED: { label: '用户审核已处理', tone: 'success', key: true },
  HUMAN_INPUT_REQUESTED: { label: '等待用户输入', tone: 'warning', key: true },
  HUMAN_INPUT_RESOLVED: { label: '用户输入已收到', tone: 'success', key: true },
  RETRY_REQUESTED: { label: '进入重试队列', tone: 'warning', key: true },
  TASK_BLOCKED: { label: '任务已阻塞', tone: 'warning', key: true },
  TASK_FAILED: { label: '任务已失败', tone: 'danger', key: true },
  TASK_COMPLETED: { label: '任务已完成', tone: 'success', key: true },
  CANCEL_REQUESTED: { label: '收到取消请求', tone: 'warning', key: true },
  TASK_CANCELLED: { label: '任务已取消', tone: 'neutral', key: true },
  CANCEL_PROPAGATED: { label: '执行器已确认取消', tone: 'neutral', key: true },
  CANCEL_PROPAGATION_FAILED: { label: '执行器取消未确认', tone: 'warning', key: true },
  PAUSE_REQUESTED: { label: '收到暂停请求', tone: 'warning', key: true },
  PAUSE_PROPAGATED: { label: '执行器已暂停', tone: 'neutral' },
  PAUSE_PROPAGATION_FAILED: { label: '暂停未完全确认', tone: 'warning', key: true },
  CHECKPOINT_CREATED: { label: '已保存暂停检查点', tone: 'neutral' },
  TASK_PAUSED: { label: '任务已暂停', tone: 'warning', key: true },
  TASK_RESUMED: { label: '任务已恢复', tone: 'live', key: true },
};

export function eventLabel(event: EventRecord): string {
  if (event.type === 'PLANNING_STARTED' && event.payload.route && typeof event.payload.route === 'object') return '入口已判定任务去向';
  if (event.type === 'TASK_CREATED' && typeof event.payload.plannerModel === 'string') return '发布有效计划';
  return event.type === 'AGENT_ACTIVITY' && typeof event.payload.summary === 'string' ? event.payload.summary : EVENTS[event.type].label;
}

const REASONS: Record<string, string> = {
  attempt_budget_exhausted: '尝试次数已达上限。',
  token_budget_exhausted: '剩余 Token 预算不足以启动下一次尝试。',
  token_budget_exceeded: '已报告用量超出 Token 预算。',
  deadline_exceeded: '任务已超过截止时间。',
  execution_unconfirmed: '上一次派发的结果未知，需要人工检查。',
  verification_unknown: '验收结果无法确认，需要人工检查。',
  no_runnable_tickets: '当前没有满足调度条件的 Ticket。',
  no_eligible_profile: '没有满足能力要求的执行配置。',
  assembly_blocked: '执行组装受阻，请查看票据与项目配置。',
  dependencies_pending: '上游 Ticket 尚未通过验收。',
  ticket_attempt_budget_exhausted: '此 Ticket 的重试次数已用完。',
  cancel_requested: '运行已收到取消请求。',
  mock_failure: '模拟执行器报告失败。',
  provider_request_failed: '模型请求失败。',
  provider_timeout: '文本模型响应超时。',
  project_deliverable_missing: '缺少通过文件检查的项目产物。',
  text_deliverable_missing: '没有可交付的文本。',
  retry_requested: '等待下一次执行尝试。',
  human_intervention_required: '等待用户介入。',
  paused_by_user: '用户主动暂停了任务。',
  pause_unconfirmed: '暂停时仍有执行结果未确认。',
  human_retry_requested: '用户选择重新执行。',
};

export function reasonText(reason: string | null, attempts?: readonly PublicAttempt[]): string | null {
  if (!reason) return null;
  const [kind, reference] = reason.split(':', 2);
  if (kind === 'ticket_failed') {
    const attempt = attempts?.findLast(({ ticketId }) => ticketId === reference);
    if (attempt?.result?.status === 'failed') {
      const elapsed = attempt.startedAt && attempt.endedAt ? `，耗时 ${duration(attempt.startedAt, attempt.endedAt)}` : '';
      return `票据 ${reference} 第 ${attempt.attemptNo} 次尝试失败${elapsed}。${attempt.result.summary}`;
    }
    return `Ticket ${reference} 已失败，后续执行停止。`;
  }
  if (kind === 'missing_evidence') return `缺少验收证据（${reference}）。`;
  if (kind === 'criterion_failed') return `验收条件未通过（${reference}）。`;
  return REASONS[reason] ?? reason;
}

export function interruptionDetail(events: EventRecord[]): string | null {
  const detail = events.findLast(({ type }) => type === 'ATTEMPT_INTERRUPTED' || type === 'ASSEMBLY_BLOCKED')?.payload.detail;
  return typeof detail === 'string' && detail !== 'dispatch_unconfirmed_after_restart' ? detail : null;
}

export const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export const number = new Intl.NumberFormat('zh-CN');

export function duration(start: string | null, end: string | null): string {
  if (start === null || end === null) return '—';
  const milliseconds = Math.max(0, Date.parse(end) - Date.parse(start));
  return milliseconds < 1000 ? `${milliseconds} ms` : `${(milliseconds / 1000).toFixed(1)} s`;
}
