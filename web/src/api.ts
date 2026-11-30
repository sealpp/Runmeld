import { useEffect, useState } from 'react';
import { isTerminalTask } from '../../src/core/state-machine.ts';
import type { TaskRecord, WebPlatformPolicy } from '../../src/core/types.ts';
import type { ClusterSnapshot } from '../../src/shared/cluster.ts';
import type { ManagedResource, ManagedResourceKind, ProjectResource, ResourceSnapshot } from '../../src/shared/resources.ts';
import type { AttachmentRef, ChannelDetails, ChannelSummary, ChatMode, ConversationSummary, ConversationView, CreatedRun, DashboardRun, DemoScenario, ModelConnection, ModelRole, ProviderSettings, ProviderSettingsInput, UpstreamConnection } from '../../src/shared/dashboard.ts';

async function request<Result>(path: string, init?: RequestInit): Promise<Result> {
  const response = await fetch(`/api${path}`, init);
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? `本地服务返回 ${response.status}。`);
  }
  return await response.json() as Result;
}

function taskPath(id: string): string {
  return `/tasks/${encodeURIComponent(id)}`;
}

export function listExamples(signal?: AbortSignal): Promise<TaskRecord[]> {
  return request('/examples/tasks', { signal });
}

export function useCluster(path: string | null) {
  const [feed, setFeed] = useState<{ path: string; snapshot: ClusterSnapshot | null; error: string | null } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!path) {
      setFeed(null);
      return;
    }
    const endpoint = path;
    const control = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const snapshot = await request<ClusterSnapshot>(endpoint, { signal: control.signal });
        if (!control.signal.aborted) setFeed({ path: endpoint, snapshot, error: null });
      } catch (failure) {
        if (!control.signal.aborted) setFeed((previous) => ({ path: endpoint, snapshot: previous?.path === endpoint ? previous.snapshot : null, error: errorText(failure) }));
      } finally {
        if (!control.signal.aborted) timer = setTimeout(refresh, document.hidden ? 4000 : 850);
      }
    }
    void refresh();
    return () => { control.abort(); clearTimeout(timer); };
  }, [path, revision]);
  return { snapshot: feed?.path === path ? feed.snapshot : null, error: feed?.path === path ? feed.error : null, refresh: () => setRevision((value) => value + 1) };
}

export function startDemo(scenario: DemoScenario, variant: string): Promise<CreatedRun> {
  return request('/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario, variant }),
  });
}

export function runAction(id: string, action: 'cancel' | 'pause' | 'resume'): Promise<DashboardRun> {
  return request(`${taskPath(id)}/${action}`, { method: 'POST' });
}

export function reviewTask(id: string, assignmentId: string, decision: 'approve' | 'retry' | 'cancel', response?: string): Promise<DashboardRun> {
  return request(`${taskPath(id)}/review`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assignmentId, decision, response }),
  });
}

export function respondHumanInput(id: string, assignmentId: string, response: string): Promise<DashboardRun> {
  return request(`${taskPath(id)}/input`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ assignmentId, response }),
  });
}

export function downloadUrl(id: string): string {
  return `/api${taskPath(id)}/download`;
}

export function getSettings(signal?: AbortSignal): Promise<ProviderSettings> {
  return request('/settings', { signal });
}

export function saveSettings(input: ProviderSettingsInput): Promise<ProviderSettings> {
  return request('/settings', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
}

export function discoverModels(input: UpstreamConnection, signal: AbortSignal): Promise<{ models: string[] }> {
  return request('/settings/models', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  });
}

export function testProvider(target: ModelRole, input: ModelConnection): Promise<{ model: string }> {
  return request(`/settings/test/${target}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
}

export function listConversations(signal?: AbortSignal): Promise<ConversationSummary[]> {
  return request('/conversations', { signal });
}

export function readConversation(id: string, signal?: AbortSignal, channelId?: string): Promise<ConversationView> {
  return request(`/conversations/${encodeURIComponent(id)}${channelId ? `?channelId=${encodeURIComponent(channelId)}` : ''}`, { signal });
}

export function listProjects(signal?: AbortSignal): Promise<{ projects: string[] }> {
  return request('/projects', { signal });
}

export function listChannels(signal?: AbortSignal): Promise<{ channels: ChannelSummary[] }> {
  return request('/channels', { signal });
}

export function listResources(signal?: AbortSignal): Promise<ResourceSnapshot> {
  return request('/resources', { signal });
}

export function listProjectResources(channelId: string, signal?: AbortSignal): Promise<{ resources: ProjectResource[]; policy: WebPlatformPolicy }> {
  return request(`/channels/${encodeURIComponent(channelId)}/resources`, { signal });
}

export function saveProjectPolicy(channelId: string, policy: WebPlatformPolicy): Promise<{ policy: WebPlatformPolicy }> {
  return request(`/channels/${encodeURIComponent(channelId)}/policy`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(policy),
  });
}

export function addResource(kind: ManagedResourceKind, input: Pick<ManagedResource, 'name' | 'description' | 'locator' | 'enabled'>): Promise<ManagedResource> {
  return request(`/resources/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
}

export function removeResource(kind: ManagedResourceKind, id: string): Promise<void> {
  return request(`/resources/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function saveChannel(input: Partial<ChannelDetails> & { projectId?: string }, id?: string): Promise<ChannelSummary> {
  return request(id ? `/channels/${encodeURIComponent(id)}` : '/channels', {
    method: id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
}

export function suggestChannel(prompt: string): Promise<{ name: string; description: string; source: 'model' | 'local' }> {
  return request('/channels/suggest', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }),
  });
}

export function uploadAttachment(file: File): Promise<AttachmentRef> {
  const form = new FormData();
  form.append('file', file);
  return request('/uploads', { method: 'POST', body: form });
}

export function sendMessage(prompt: string, mode: ChatMode, conversationId?: string, channelId?: string | null, projectId?: string | null, attachments?: AttachmentRef[]): Promise<ConversationView> {
  return request('/conversations/messages', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, mode, conversationId, channelId, projectId, attachments }),
  });
}

export function cancelConversation(id: string, channelId?: string): Promise<ConversationView> {
  const query = channelId ? `?channelId=${encodeURIComponent(channelId)}` : '';
  return request(`/conversations/${encodeURIComponent(id)}/cancel${query}`, { method: 'POST' });
}

export function retryConversation(id: string, channelId?: string): Promise<ConversationView> {
  const query = channelId ? `?channelId=${encodeURIComponent(channelId)}` : '';
  return request(`/conversations/${encodeURIComponent(id)}/retry${query}`, { method: 'POST' });
}

export function errorText(error: unknown): string {
  return error instanceof Error && error.name !== 'TypeError' ? error.message : '无法连接到 Runmeld 本地服务。';
}

interface RunFeed {
  run: DashboardRun | null;
  error: string | null;
  reconnecting: boolean;
}

const LOADING: RunFeed = { run: null, error: null, reconnecting: false };

export function useRun(id: string, watchIdle = true): RunFeed {
  const [feed, setFeed] = useState<RunFeed>(LOADING);

  useEffect(() => {
    const controller = new AbortController();
    let source: EventSource | undefined;
    request<DashboardRun>(taskPath(id), { signal: controller.signal }).then((run) => {
      if (controller.signal.aborted) return;
      setFeed({ run, error: null, reconnecting: false });
      if (!run.runnerActive && (!watchIdle || isTerminalTask(run.task.status))) return;
      source = new EventSource(`/api${taskPath(id)}/stream`);
      source.addEventListener('snapshot', (event: MessageEvent<string>) => {
        if (controller.signal.aborted) return;
        const snapshot = JSON.parse(event.data) as DashboardRun;
        setFeed({ run: snapshot, error: null, reconnecting: false });
        if (!snapshot.runnerActive && (!watchIdle || isTerminalTask(snapshot.task.status))) source?.close();
      });
      source.onopen = () => setFeed((current) => ({ ...current, reconnecting: false }));
      source.onerror = () => setFeed((current) => ({ ...current, reconnecting: true }));
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setFeed({ run: null, error: errorText(error), reconnecting: false });
    });

    return () => {
      controller.abort();
      source?.close();
    };
  }, [id, watchIdle]);

  return feed;
}
