import type { AttemptRecord, AttachmentRef as CoreAttachmentRef, ProjectBinding, RequestMode, RequestStatus, RouteDecision, TaskRecord, TaskSnapshot } from '../core/types.ts';

export const LOCAL_MEMBER_ID = 'member-local';

export interface TeamMember {
  id: string;
  name: string;
  role: 'owner' | 'member' | 'viewer';
}

export interface ChannelSummary {
  id: string;
  name: string;
  teamId: string;
  project: Pick<ProjectBinding, 'id'>;
  description: string;
  archived: boolean;
  memberIds: string[];
  canPost: boolean;
}

export const DEMO_CHANNEL: ChannelSummary = {
  id: 'channel-demo-scenarios', name: '场景演示', teamId: 'team-local', project: { id: 'demo-scenarios' },
  description: '只读的本地场景数据，用于观察 Request、Task、Ticket 和执行器的真实流转。',
  archived: false, memberIds: [LOCAL_MEMBER_ID], canPost: false,
};

export type ChannelDetails = Pick<ChannelSummary, 'name' | 'description' | 'archived'>;

export interface ProjectStateSummary {
  channel: ChannelSummary;
  activeTasks: TaskRecord[];
  recentTasks: TaskRecord[];
}

export const DEMO_SCENARIOS = [
  { id: 'workshop', category: '需求开发 · 并行准备', label: '周末工作坊活动页', deliverable: '可离线打开的网页与验收记录（ZIP）',
    request: '帮社区做一张周末工作坊活动页。列出各场的剩余名额，让读者能只看还有位置的场次。满员和超额预约都要算满员。',
    variants: [{ id: 'weekend', label: '三场活动的预约表' }] },
  { id: 'research', category: '深度调研 · 并行检索', label: '巡展登记系统的数据库选型', deliverable: '带来源、选型建议和待验证问题的报告（Markdown）',
    request: '巡展现场只有一台离线笔记本，总部却有多位同事同时更正登记。请比较 SQLite 和 PostgreSQL，说明两处各适合什么方案，并给出依据。',
    variants: [{ id: 'full', label: '完整调研 · 5 次执行额度' }, { id: 'limited', label: '会前速查 · 3 次执行额度' }] },
  { id: 'invoices', category: '采购运营', label: '核对展会物料的采购发票', deliverable: '供财务复核的明细表（Markdown）',
    request: '请把本次展会的采购单、收货单和发票逐笔核对。列明数量、金额与单据号，有未能核实的款项就暂缓提交整批复核清单。',
    variants: [{ id: 'partial', label: '现场资料 · 缺一张收货单' }, { id: 'complete', label: '补齐收货单后的资料' }] },
] as const;

export type DemoScenario = (typeof DEMO_SCENARIOS)[number]['id'];
export type PublicAttempt = Omit<AttemptRecord, 'leaseOwner' | 'leaseToken' | 'context'>;

export interface DashboardRun extends Omit<TaskSnapshot, 'attempts'> {
  attempts: PublicAttempt[];
  runnerActive: boolean;
  runnerError: string | null;
}

export interface CreatedRun {
  task: TaskRecord;
}

export type ChatMode = 'auto' | 'content' | 'code';
export type AttachmentRef = CoreAttachmentRef;
export type InputAttachment = AttachmentRef;

export type PlannerAttemptStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED_RETRYABLE' | 'FAILED_PERMANENT' | 'CANCELLED';
export interface PlannerAttempt {
  id: string;
  attemptNo: number;
  model: string;
  status: PlannerAttemptStatus;
  startedAt: string;
  endedAt?: string;
  errorCode?: string;
  errorClass?: 'transient' | 'permanent' | 'cancelled';
  errorSummary?: string;
}

export interface PlannerContextSurface {
  version: 1;
  requestId: string;
  channelId: string;
  project: {
    id: string;
    revision: string;
    policy?: {
      baseline: string;
      browsers: string[];
      allowOriginTrials: boolean;
      allowVolatileFeatures: boolean;
    };
  };
  replyToTaskId?: string;
  tasks: Array<{ id: string; goal: string; status: string }>;
  contextPaths: string[];
  contextIndex: Array<{ path: string; title?: string }>;
  guidance: Array<{ id: string; title: string; source: string; featureIds: string[] }>;
  attachments: Array<Pick<InputAttachment, 'id' | 'name' | 'mime' | 'size'>>;
}

export interface ChatTurn {
  id: string;
  requestId: string;
  threadId?: string;
  kind?: 'request';
  requestMode?: RequestMode;
  prompt: string;
  mode: ChatMode;
  channelId?: string;
  taskId?: string;
  requestedBy: string;
  attachments?: InputAttachment[];
  project?: ProjectBinding;
  createdAt: string;
  requestStatus?: RequestStatus;
  plannerAttempts?: PlannerAttempt[];
  plannerContext?: PlannerContextSurface;
  planner?: { model: string; reportedModel?: string; totalTokens: number | null };
  route?: RouteDecision;
  reply?: { kind: 'clarify' | 'error' | 'cancelled'; text: string; retryable?: boolean; errorCode?: string; attemptId?: string };
}

export interface Conversation {
  id: string;
  title: string;
  channelId?: string;
  updatedAt: string;
  turns: ChatTurn[];
}

export type ConversationSummary = Omit<Conversation, 'turns'>;
export interface ConversationView extends Omit<Conversation, 'turns'> {
  turns: (ChatTurn & { task: TaskRecord | null; planning: boolean })[];
}

export const MODEL_ROLES = ['planner', 'writer', 'reviewer', 'codex'] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export interface ModelBinding {
  upstreamId: string;
  model: string;
}

export type ModelBindings = Record<ModelRole, ModelBinding | null>;

export function bindingFor(models: ModelBindings, role: ModelRole): ModelBinding | null {
  if (role === 'writer') return models.writer ?? models.planner;
  if (role === 'reviewer') return models.reviewer ?? models.writer ?? models.planner;
  return models[role];
}

export interface UpstreamConnection {
  id: string;
  baseUrl: string;
  apiKey?: string;
}

export const MAX_TEXT_TIMEOUT_SECONDS = 300;

export interface UpstreamInput extends UpstreamConnection {
  name: string;
  textTimeoutSeconds?: number;
  agentTimeoutSeconds?: number;
}

export interface ModelConnection extends UpstreamConnection {
  model: string;
}

export interface UpstreamSettings extends Omit<UpstreamInput, 'apiKey'> {
  hasApiKey: boolean;
}

export interface ProviderSettingsInput {
  upstreams: UpstreamInput[];
  models: ModelBindings;
}

export interface ProviderSettings {
  upstreams: UpstreamSettings[];
  models: ModelBindings;
}

export interface RoutedRequest {
  route: RouteDecision;
  channelId?: string;
  project?: ProjectBinding;
}
