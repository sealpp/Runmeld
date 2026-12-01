import { createHash } from 'node:crypto';
import { RunmeldError } from './errors.ts';
import type { AssemblySnapshot, ContextDocument, ContextPacket, ContextSurface, ExecutionSpec, WorkspaceBinding } from './ports.ts';
import { eligibleProfiles } from './profiles.ts';
import type { DeliverySource, Profile, TaskRecord, TaskState, TicketSpec } from './types.ts';

export function selectExecutionProfile(ticket: TicketSpec, profiles: readonly Profile[], attemptNo: number): Profile | undefined {
  const eligible = eligibleProfiles(ticket, profiles);
  return eligible[Math.min(attemptNo - 1, eligible.length - 1)];
}

type WorkspaceResolver = (task: TaskRecord, ticket: TicketSpec, baseDelivery?: DeliverySource) => {
  workspace: WorkspaceBinding;
  documents: ContextDocument[];
  previousDeliveryText?: string;
};

type AttemptBinding = Pick<ExecutionSpec, 'attemptId' | 'attemptNo' | 'sessionId' | 'profile'>;

export function executionContext(state: TaskState, ticket: TicketSpec, profile: Profile): ContextPacket {
  const completed = new Set(state.tickets.filter(({ status }) => status === 'COMPLETED').map(({ id }) => id));
  const handoffs = ticket.dependencies.map((ticketId) => {
    const previous = state.attempts.findLast((attempt) => attempt.ticketId === ticketId && attempt.status === 'SUCCEEDED');
    if (!completed.has(ticketId) || !previous?.result) throw new RunmeldError(`缺少前置票据 ${ticketId} 的验收产物。`);
    const { summary, artifacts, unresolvedIssues, output } = previous.result;
    return { ticketId, attemptId: previous.id, summary, artifacts, unresolvedIssues, output };
  });
  const dependencies = new Set(ticket.dependencies);
  const pending = [...dependencies];
  while (pending.length > 0) {
    const dependencyId = pending.pop();
    const upstream = state.tickets.find(({ id }) => id === dependencyId);
    for (const id of upstream?.spec.dependencies ?? []) {
      if (dependencies.has(id)) continue;
      dependencies.add(id);
      pending.push(id);
    }
  }
  const upstreamCode = profile.runtime?.adapter === 'codex' ? state.attempts.findLast((attempt) => (
    dependencies.has(attempt.ticketId) && completed.has(attempt.ticketId)
    && attempt.status === 'SUCCEEDED' && attempt.profile.runtime?.adapter === 'codex'
  )) : undefined;
  return {
    goal: state.task.goal, request: state.task.request, attachments: state.task.attachments, handoffs,
    baseDelivery: upstreamCode ? { taskId: upstreamCode.taskId, attemptId: upstreamCode.id } : state.task.baseDelivery,
  };
}

export class ExecutionAssembler {
  readonly #resolveWorkspace?: WorkspaceResolver;

  constructor(resolveWorkspace?: WorkspaceResolver) {
    this.#resolveWorkspace = resolveWorkspace;
  }

  assemble(state: TaskState, ticket: TicketSpec, binding: AttemptBinding): ExecutionSpec & { assembly: AssemblySnapshot } {
    const { profile } = binding;
    const context = executionContext(state, ticket, profile);
    const resources: AssemblySnapshot['resources'] = {};
    const { runtime, mockAssembly, capabilities } = profile;
    if (runtime) {
      resources.agents = [runtime.adapter === 'codex' ? 'Codex SDK' : 'OpenAI 兼容'];
      resources.models = [runtime.model];
      if (runtime.tools.length) resources.tools = runtime.tools;
    } else {
      if (mockAssembly) {
        resources.agents = [mockAssembly.agent.name];
        resources.models = [mockAssembly.model.name];
        Object.assign(resources, mockAssembly.resources);
      }
      for (const resource of ticket.mock?.resources?.reads ?? (mockAssembly || capabilities.length === 0 ? [] : ['tools'] as const)) {
        resources[resource] ??= [];
      }
    }

    const resolved = this.#resolveWorkspace && (runtime?.adapter === 'codex' || state.task.project)
      ? this.#resolveWorkspace(state.task, ticket, context.baseDelivery) : undefined;
    const guidance = ticket.guidance?.map((document) => ({
      path: `web-guidance/${document.id}.md`, sha256: contentHash(document.content), kind: 'web-guidance' as const,
      selection: 'guidance' as const, source: document.source, content: document.content,
    })) ?? [];
    if (guidance.length) resources['web-guidance'] = guidance.map(({ path }) => path.replace(/^web-guidance\//, '').replace(/\.md$/u, ''));
    if (resolved) {
      const { workspace, documents } = resolved;
      resources.workspace = [workspace.project ? `${workspace.project.id} / ${workspace.directory}` : workspace.directory];
      const memory = documents.filter(({ kind }) => kind === 'memory').map(({ path }) => path);
      const skills = documents.filter(({ kind }) => kind === 'skill').map(({ path }) => path);
      if (memory.length > 0) resources.memory = memory;
      if (skills.length > 0) resources.skills = skills;
      context.documents = [...documents, ...guidance];
      if (resolved.previousDeliveryText) context.previousDeliveryText = resolved.previousDeliveryText;
    } else if (runtime?.adapter === 'codex') {
      resources.workspace = [];
    }
    if (!resolved && guidance.length) context.documents = guidance;
    const documents = [
      ...(resolved?.documents.map(({ content: _content, ...reference }) => reference) ?? []),
      ...guidance.map(({ content: _content, ...reference }) => reference),
    ];
    const taskTicket = state.tickets.find(({ id }) => id === ticket.id);
    const surface: ContextSurface = {
      version: 1,
      task: {
        id: state.task.id,
        goal: state.task.goal,
        status: state.task.status,
        ...(state.task.channelId ? { channelId: state.task.channelId } : {}),
        ...(state.task.project?.id ? { projectId: state.task.project.id } : {}),
      },
      ticket: {
        id: ticket.id,
        objective: ticket.objective,
        status: taskTicket?.status ?? 'RUNNING',
        dependencies: [...ticket.dependencies],
        acceptance: ticket.acceptance.map(({ description }) => description),
      },
      handoffs: context.handoffs.map(({ output: _output, ...handoff }) => handoff),
      documents,
      resources,
      ...(state.task.project?.webPlatformPolicy ? { webPlatformPolicy: state.task.project.webPlatformPolicy } : {}),
    };
    return {
      ...binding, taskId: state.task.id, ticket, context,
      assembly: {
        resources, workspace: resolved?.workspace,
        webPlatformPolicy: state.task.project?.webPlatformPolicy,
        documents,
        surface,
      },
    };
  }
}

function contentHash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}
