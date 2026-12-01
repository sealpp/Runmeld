import type { ExecutionResource } from './resources.ts';
import type {
  ArtifactRef,
  AttachmentRef,
  AttemptRecord,
  AttemptResult,
  AttemptResultInput,
  Candidate,
  DecisionProposal,
  DeliverySource,
  Profile,
  ProjectBinding,
  TicketSpec,
  WebPlatformPolicy,
} from './types.ts';

export interface Handoff {
  ticketId: string;
  attemptId: string;
  summary: string;
  artifacts: ArtifactRef[];
  unresolvedIssues: string[];
  output?: string;
}

export interface ContextPacket {
  goal: string;
  request?: string;
  attachments?: AttachmentRef[];
  handoffs: Handoff[];
  previousDeliveryText?: string;
  baseDelivery?: DeliverySource;
  documents?: ContextDocument[];
}

export interface ContextReference {
  path: string;
  sha256: string;
  kind: 'instruction' | 'knowledge' | 'memory' | 'skill' | 'web-guidance';
  selection: 'directory' | 'ticket' | 'search' | 'guidance';
  source?: string;
}

export interface ContextDocument extends ContextReference {
  content: string;
}

export interface WorkspaceBinding {
  project?: ProjectBinding;
  directory: string;
  baseDelivery?: DeliverySource;
  revision: string;
}

export interface AssemblySnapshot {
  resources: Partial<Record<ExecutionResource, string[]>>;
  workspace?: WorkspaceBinding;
  documents: ContextReference[];
  webPlatformPolicy?: WebPlatformPolicy;
  surface: ContextSurface;
}

export interface ContextSurface {
  version: 1;
  task: {
    id: string;
    goal: string;
    status: string;
    channelId?: string;
    projectId?: string;
  };
  ticket: {
    id: string;
    objective: string;
    status: string;
    dependencies: string[];
    acceptance: string[];
  };
  handoffs: Array<Pick<Handoff, 'ticketId' | 'attemptId' | 'summary' | 'artifacts' | 'unresolvedIssues'>>;
  documents: ContextReference[];
  resources: Partial<Record<ExecutionResource, string[]>>;
  webPlatformPolicy?: WebPlatformPolicy;
}

export interface ExecutionSpec {
  taskId: string;
  attemptId: string;
  attemptNo: number;
  sessionId: string;
  ticket: TicketSpec;
  profile: Profile;
  context: ContextPacket;
  assembly?: AssemblySnapshot;
}

export interface Executor {
  run(spec: ExecutionSpec, signal: AbortSignal, recordActivity?: (activity: AgentActivity) => void): Promise<AttemptResultInput>;
  cancel(attemptId: string): Promise<void>;
}

export type AgentActivity = { summary: string } & (
  | { kind: 'request' | 'response' | 'session' | 'command' | 'files'; sessionId?: string; model?: string; exitCode?: number }
  | { kind: 'resource'; resource: ExecutionResource; access: 'read' | 'write'; count?: number; simulated?: true }
);

export interface DecisionInput {
  taskId: string;
  stateVersion: number;
  candidates: readonly Candidate[];
}

export interface DecisionEngine {
  decide(input: DecisionInput, signal: AbortSignal): Promise<DecisionProposal>;
}

export interface Verification {
  outcome: 'passed' | 'failed' | 'unknown';
  reasons: string[];
}

export interface Verifier {
  verify(ticket: TicketSpec, result: AttemptResult, signal: AbortSignal, attempt: AttemptRecord): Promise<Verification>;
}
