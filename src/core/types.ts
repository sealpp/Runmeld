import { z } from 'zod';
import type { AssemblySnapshot, ContextPacket } from './ports.ts';
import { EXECUTION_RESOURCES } from './resources.ts';

export const IdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'must be 1-64 characters: letters, digits, ".", "_" or "-"');

export const ProjectPathSchema = z.string().max(240).refine((path) => path === '.' || path.split('/').every((segment) => (
  segment.length > 0 && segment !== '.' && segment !== '..' && !/[\\:*?"<>|\u0000-\u001f]|[. ]$/.test(segment)
  && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment)
)), 'must be a project-relative path with forward slashes');

export const ProjectBindingSchema = z.strictObject({
  id: IdSchema,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  webPlatformPolicy: z.lazy(() => WebPlatformPolicySchema).optional(),
});
export type ProjectBinding = z.infer<typeof ProjectBindingSchema>;

export const WEB_BASELINE_TARGETS = ['widely', 'newly', 'limited'] as const;
export const WEB_BROWSERS = ['chrome', 'edge', 'firefox', 'safari'] as const;
export const WebPlatformPolicySchema = z.strictObject({
  baseline: z.enum(WEB_BASELINE_TARGETS).default('widely'),
  allowOriginTrials: z.boolean().default(false),
  allowVolatileFeatures: z.boolean().default(false),
  browsers: z.array(z.enum(WEB_BROWSERS)).min(1).max(WEB_BROWSERS.length).default([...WEB_BROWSERS]),
});
export type WebPlatformPolicy = z.infer<typeof WebPlatformPolicySchema>;

export function defaultWebPlatformPolicy(): WebPlatformPolicy {
  return WebPlatformPolicySchema.parse({});
}

export const AttachmentRefSchema = z.strictObject({
  id: IdSchema,
  name: z.string().trim().min(1).max(512),
  mime: z.string().trim().min(1).max(160),
  size: z.number().int().nonnegative().max(100 * 1024 * 1024),
  uri: z.string().trim().min(1).max(2048),
});
export type AttachmentRef = z.infer<typeof AttachmentRefSchema>;

export const ROUTE_ACTIONS = ['create_task', 'continue_task', 'change_task', 'attach_ticket', 'ask_clarification', 'stop_task', 'pause_task', 'ignore_request'] as const;
export const RouteDecisionSchema = z.strictObject({
  action: z.enum(ROUTE_ACTIONS),
  targetTaskId: IdSchema.optional(),
  targetTicketId: IdSchema.optional(),
  reason: z.string().trim().min(1).max(600),
  confidence: z.number().min(0).max(1).optional(),
});
export type RouteDecision = z.infer<typeof RouteDecisionSchema>;

export const REQUEST_MODES = ['create', 'continue', 'change', 'attach', 'clarify', 'stop', 'pause', 'ignore'] as const;
export const RequestModeSchema = z.enum(REQUEST_MODES);
export type RequestMode = (typeof REQUEST_MODES)[number];

export const REQUEST_STATUSES = ['RECEIVED', 'ROUTING', 'RETRY_WAIT', 'ACCEPTED', 'CLARIFICATION_NEEDED', 'IGNORED', 'REJECTED', 'CANCELLED'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export interface RequestRecord {
  id: string;
  threadId?: string;
  actorId?: string;
  channelId?: string;
  projectId?: string;
  text: string;
  mode?: RequestMode;
  status: RequestStatus;
  targetTaskId?: string;
  targetTicketId?: string;
  createdAt: string;
  resolvedAt?: string;
}

export const INTERVENTION_POLICIES = ['automatic', 'human_on_failure', 'human_on_uncertainty', 'human_required'] as const;
export const InterventionPolicySchema = z.enum(INTERVENTION_POLICIES);
export type InterventionPolicy = (typeof INTERVENTION_POLICIES)[number];

export const TASK_STATUSES = [
  'PENDING', 'RUNNING', 'WAITING_INPUT', 'WAITING_REVIEW', 'PAUSE_REQUESTED', 'PAUSED',
  'BLOCKED', 'COMPLETED', 'FAILED', 'CANCELLED',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TICKET_STATUSES = [
  'CREATED', 'READY', 'RUNNING', 'VERIFYING', 'WAITING_INPUT', 'WAITING_REVIEW',
  'PAUSE_REQUESTED', 'PAUSED', 'BLOCKED', 'COMPLETED', 'FAILED', 'CANCELLED',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const ATTEMPT_STATUSES = ['ASSIGNED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'INTERRUPTED', 'PAUSED', 'CANCELLED'] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export const HUMAN_ASSIGNMENT_STATUSES = ['PENDING', 'ANSWERED', 'DECLINED', 'EXPIRED'] as const;
export type HumanAssignmentStatus = (typeof HUMAN_ASSIGNMENT_STATUSES)[number];

export const HumanAssignmentSchema = z.strictObject({
  id: IdSchema,
  taskId: IdSchema,
  ticketId: IdSchema,
  kind: z.enum(['review', 'input']),
  status: z.enum(HUMAN_ASSIGNMENT_STATUSES).default('PENDING'),
  question: z.string().trim().min(1).max(4_000),
  options: z.array(z.string().trim().min(1).max(120)).max(8).optional(),
  requestedBy: z.enum(['planner', 'executor', 'verifier']),
  createdAt: z.iso.datetime({ offset: true }),
  answeredAt: z.iso.datetime({ offset: true }).nullable().default(null),
  response: z.string().max(8_000).nullable().default(null),
});
export type HumanAssignment = z.infer<typeof HumanAssignmentSchema>;

export interface PauseCheckpoint {
  createdAt: string;
  reason: 'user_requested' | 'dependency_blocked' | 'system_shutdown';
  attemptIds: string[];
  ticketIds: string[];
  workspaceRevisions: Record<string, string>;
  pendingEffects: string[];
}

export const CriterionSchema = z.strictObject({
  id: IdSchema,
  description: z.string().trim().min(1),
});
export type Criterion = z.infer<typeof CriterionSchema>;

export const RuntimeSchema = z.strictObject({
  adapter: z.enum(['openai', 'codex']),
  role: z.enum(['writing', 'review', 'coding']),
  model: z.string().min(1),
  baseUrl: z.string().min(1),
  upstreamId: IdSchema.optional(),
  tools: z.array(z.string()),
  sandboxMode: z.literal('workspace-write').optional(),
});
export type Runtime = z.infer<typeof RuntimeSchema>;

const MockAssemblySchema = z.strictObject({
  agent: z.strictObject({
    name: z.string().min(1),
    integration: z.string().min(1),
    workspaceAccess: z.enum(['read-only', 'workspace-write']),
  }),
  model: z.strictObject({
    provider: z.string().min(1),
    name: z.string().min(1),
    reasoningEffort: z.enum(['low', 'medium', 'high']),
    contextWindowTokens: z.number().int().positive(),
    compaction: z.strictObject({
      triggerTokens: z.number().int().positive(),
      model: z.string().min(1),
    }),
  }).refine(({ contextWindowTokens, compaction }) => compaction.triggerTokens <= contextWindowTokens, {
    path: ['compaction', 'triggerTokens'], message: 'must not exceed the context window',
  }),
  resources: z.strictObject({
    tools: z.array(z.string().min(1)),
    mcp: z.array(z.string().min(1)),
    skills: z.array(z.string().min(1)),
  }),
});
export type MockAssembly = z.infer<typeof MockAssemblySchema>;

export const ProfileSchema = z.strictObject({
  id: IdSchema,
  tier: z.enum(['cheap', 'standard', 'strong']),
  capabilities: z.array(z.string().trim().min(1)).default([]),
  runtime: RuntimeSchema.optional(),
  mockAssembly: MockAssemblySchema.optional(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const MockOutcomeSchema = z.enum(['success', 'failure', 'no-evidence', 'partial-evidence']);
export type MockOutcome = z.infer<typeof MockOutcomeSchema>;

export const DEFAULT_MOCK_TOKENS = 1000;

export const MockScriptSchema = z.strictObject({
  outcomes: z.array(MockOutcomeSchema).min(1).default(['success']),
  fixture: z.strictObject({ step: IdSchema, variant: IdSchema, waitForEvidence: z.literal(true).optional() }).optional(),
  parallelReadOnly: z.literal(true).optional(),
  tokensPerAttempt: z.number().int().nonnegative().default(DEFAULT_MOCK_TOKENS),
  delayMs: z.number().int().min(0).max(60_000).default(0),
  resources: z.strictObject({
    reads: z.array(z.enum(EXECUTION_RESOURCES)).max(EXECUTION_RESOURCES.length),
    writes: z.array(z.enum(['workspace', 'tools', 'memory'])).max(3),
  }).optional(),
}).refine((script) => !script.parallelReadOnly || !script.resources?.writes.length, {
  path: ['resources', 'writes'], message: 'parallel reads cannot declare resource writes',
});
export type MockScript = z.infer<typeof MockScriptSchema>;

export const GuidanceDocumentSchema = z.strictObject({
  id: IdSchema,
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().max(600).default(''),
  content: z.string().max(16_000),
  source: z.string().trim().min(1).max(240),
  version: z.string().trim().max(120).optional(),
  license: z.string().trim().max(120).optional(),
  featureIds: z.array(z.string().trim().min(1).max(160)).max(32).default([]),
});
export type GuidanceDocument = z.infer<typeof GuidanceDocumentSchema>;

export const TicketSpecSchema = z.strictObject({
  id: IdSchema,
  objective: z.string().trim().min(1),
  dependencies: z.array(IdSchema).default([]),
  acceptance: z.array(CriterionSchema).min(1),
  requiredCapabilities: z.array(z.string().trim().min(1)).default([]),
  profiles: z.array(IdSchema).min(1).optional(),
  directory: ProjectPathSchema.optional(),
  contextRefs: z.array(ProjectPathSchema).max(8).optional(),
  interventionPolicy: InterventionPolicySchema.default('automatic'),
  maxAttempts: z.number().int().positive().default(2),
  guidance: z.array(GuidanceDocumentSchema).max(4).optional(),
  mock: MockScriptSchema.optional(),
});
export type TicketSpec = z.infer<typeof TicketSpecSchema>;

export const BudgetSchema = z.strictObject({
  maxAttempts: z.number().int().positive().default(20),
  maxTokens: z.number().int().positive().optional(),
});
export type Budget = z.infer<typeof BudgetSchema>;

const DeliverySourceSchema = z.strictObject({ taskId: IdSchema, attemptId: IdSchema });
export type DeliverySource = z.infer<typeof DeliverySourceSchema>;

export const TaskSpecSchema = z.strictObject({
  id: IdSchema.optional(),
  goal: z.string().trim().min(1),
  request: z.string().max(64_000).optional(),
  requestId: IdSchema.optional(),
  threadId: IdSchema.optional(),
  requestMode: RequestModeSchema.optional(),
  channelId: IdSchema.optional(),
  requestedBy: IdSchema.optional(),
  parentTaskId: IdSchema.optional(),
  interventionPolicy: InterventionPolicySchema.default('automatic'),
  attachments: z.array(AttachmentRefSchema).max(12).optional(),
  budget: BudgetSchema.default({ maxAttempts: 20 }),
  deadline: z.iso.datetime({ offset: true }).optional(),
  profiles: z.array(ProfileSchema).min(1).optional(),
  outputTicketId: IdSchema.optional(),
  project: ProjectBindingSchema.optional(),
  baseDelivery: DeliverySourceSchema.optional(),
  tickets: z.array(TicketSpecSchema).min(1),
});
export type TaskSpec = z.infer<typeof TaskSpecSchema>;
export type TaskSpecInput = z.input<typeof TaskSpecSchema>;

export const ArtifactRefSchema = z.object({
  kind: z.string().min(1),
  uri: z.string().min(1),
  hash: z.string().min(1).optional(),
});
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;

export const EvidenceSchema = z.object({
  criterionId: IdSchema,
  passed: z.boolean(),
  detail: z.string().optional(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const UsageSchema = z.object({
  totalTokens: z.number().int().nonnegative().nullable(),
  estimated: z.boolean(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const AttemptResultSchema = z.object({
  status: z.enum(['succeeded', 'failed']),
  summary: z.string(),
  artifacts: z.array(ArtifactRefSchema).default([]),
  evidence: z.array(EvidenceSchema).default([]),
  unresolvedIssues: z.array(z.string()).default([]),
  usage: UsageSchema.default({ totalTokens: null, estimated: false }),
  errorCode: z.string().min(1).nullable().default(null),
  output: z.string().max(32_000).optional(),
  reportedModel: z.string().optional(),
  nativeSessionId: z.string().optional(),
});
export type AttemptResult = z.infer<typeof AttemptResultSchema>;
export type AttemptResultInput = z.input<typeof AttemptResultSchema>;

export const DecisionProposalSchema = z.object({
  candidateId: z.string(),
  confidence: z.number().min(0).max(1).optional(),
  probabilities: z.record(z.string(), z.number().min(0).max(1)).optional(),
  engine: z.string().min(1),
  engineVersion: z.string().min(1),
});
export type DecisionProposal = z.infer<typeof DecisionProposalSchema>;

export interface Candidate {
  id: string;
  action: 'RUN_TICKET';
  ticketId: string;
  attemptNo: number;
  profileId: string;
}

export const EVENT_TYPES = [
  'INPUT_RECEIVED',
  'PLANNING_STARTED',
  'REQUEST_ROUTED',
  'PLAN_CORRECTION_REQUESTED',
  'TASK_CREATED',
  'TICKET_READY',
  'TICKET_BLOCKED',
  'TICKET_FAILED',
  'DECISION_RECORDED',
  'ASSEMBLY_STARTED',
  'ASSEMBLY_RESOLVED',
  'ASSEMBLY_BLOCKED',
  'ATTEMPT_ASSIGNED',
  'ATTEMPT_STARTED',
  'AGENT_ACTIVITY',
  'ATTEMPT_REPORTED',
  'ATTEMPT_RECOVERED',
  'ATTEMPT_INTERRUPTED',
  'REPORT_IGNORED',
  'VERIFICATION_STARTED',
  'VERIFICATION_PASSED',
  'VERIFICATION_FAILED',
  'VERIFICATION_UNKNOWN',
  'HUMAN_REVIEW_REQUESTED',
  'HUMAN_REVIEW_RESOLVED',
  'HUMAN_INPUT_REQUESTED',
  'HUMAN_INPUT_RESOLVED',
  'RETRY_REQUESTED',
  'TASK_BLOCKED',
  'TASK_FAILED',
  'TASK_COMPLETED',
  'CANCEL_REQUESTED',
  'TASK_CANCELLED',
  'CANCEL_PROPAGATED',
  'CANCEL_PROPAGATION_FAILED',
  'PAUSE_REQUESTED',
  'PAUSE_PROPAGATED',
  'PAUSE_PROPAGATION_FAILED',
  'CHECKPOINT_CREATED',
  'TASK_PAUSED',
  'TASK_RESUMED',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_ACTORS = ['user', 'planner', 'controller', 'assembler', 'executor', 'verifier', 'system', 'external'] as const;
export type EventActor = (typeof EVENT_ACTORS)[number];

export interface TaskRecord {
  id: string;
  goal: string;
  request?: string;
  requestId?: string;
  threadId?: string;
  requestMode?: RequestMode;
  channelId?: string;
  requestedBy?: string;
  parentTaskId?: string;
  interventionPolicy: InterventionPolicy;
  attachments?: AttachmentRef[];
  demo?: { scenario: string; variant: string };
  status: TaskStatus;
  statusReason: string | null;
  budget: Budget;
  deadline: string | null;
  outputTicketId?: string;
  project?: ProjectBinding;
  baseDelivery?: DeliverySource;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface TicketRecord {
  taskId: string;
  id: string;
  seq: number;
  spec: TicketSpec;
  status: TicketStatus;
  statusReason: string | null;
  version: number;
  updatedAt: string;
}

export interface AttemptRecord {
  id: string;
  taskId: string;
  ticketId: string;
  attemptNo: number;
  slot?: number;
  profile: Profile;
  sessionId: string;
  leaseOwner: string;
  leaseToken: string;
  reservedTokens: number;
  assembly?: AssemblySnapshot;
  context?: ContextPacket;
  status: AttemptStatus;
  startedAt: string | null;
  endedAt: string | null;
  usage: Usage | null;
  errorCode: string | null;
  result: AttemptResult | null;
}

export interface ArtifactRecord extends ArtifactRef {
  id: string;
  taskId: string;
  ticketId: string;
  attemptId: string;
  createdAt: string;
}

export interface DecisionRecord {
  id: string;
  taskId: string;
  stateVersion: number;
  candidates: Candidate[];
  proposal: DecisionProposal | null;
  approvedCandidateId: string | null;
  outcome: 'accepted' | 'fallback';
  reason: string | null;
  createdAt: string;
}

export interface EventRecord {
  seq: number;
  id: string;
  taskId: string;
  ticketId: string | null;
  attemptId: string | null;
  type: EventType;
  actor: EventActor;
  source: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ExecutionEffect {
  attemptId: string;
  status: 'PENDING' | 'DISPATCHED' | 'SETTLED' | 'UNKNOWN';
}

export interface TaskState {
  task: TaskRecord;
  requests: RequestRecord[];
  tickets: TicketRecord[];
  profiles: Profile[];
  attempts: AttemptRecord[];
  artifacts: ArtifactRecord[];
  decisions: DecisionRecord[];
  effects: ExecutionEffect[];
  humanAssignments: HumanAssignment[];
  pauseRequested: boolean;
  pauseCheckpoint: PauseCheckpoint | null;
  cancelRequested: boolean;
}

export interface TaskSnapshot extends TaskState {
  events: EventRecord[];
}
