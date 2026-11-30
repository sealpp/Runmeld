import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { MockExecutor } from '../adapters/mock.ts';
import { complete, listModels, openAiRequest } from '../adapters/openai.ts';
import { ProviderExecutor } from '../adapters/provider-executor.ts';
import { Controller } from '../core/controller.ts';
import { errorMessage, LeaseBusyError, NotFoundError, RunmeldError } from '../core/errors.ts';
import { ExecutionAssembler } from '../core/execution-assembler.ts';
import { isTerminalTask } from '../core/state-machine.ts';
import { AttachmentRefSchema, IdSchema, ProjectPathSchema, WebPlatformPolicySchema } from '../core/types.ts';
import { RuleDecisionEngine } from '../decision/rule.ts';
import { DEMO_SCENARIOS, MODEL_ROLES } from '../shared/dashboard.ts';
import type { DashboardRun } from '../shared/dashboard.ts';
import type { SqliteStore } from '../store/sqlite.ts';
import { EvidenceVerifier } from '../verification/evidence.ts';
import { deliveryVerifier } from '../verification/delivery.ts';
import { markdownBytes, projectArchive } from './artifacts.ts';
import type { ProjectFiles } from './artifacts.ts';
import { ChannelRegistry } from './channels.ts';
import { RequestThreads, finalAttempt } from './conversations.ts';
import { demoTask, runScenarioFixture } from './demos.ts';
import { resolveModel, runtimeEndpoint } from './settings.ts';
import type { ProviderConfig, SettingsStore } from './settings.ts';
import { MANAGED_RESOURCE_KINDS } from '../shared/resources.ts';
import type { ManagedResourceKind } from '../shared/resources.ts';
import type { ResourceStore } from './resources.ts';
import { suggestChannel } from './channel-suggestion.ts';
import { WebGuidanceProvider } from './web-guidance.ts';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const modelRole = z.enum(MODEL_ROLES);
const channelFields = z.strictObject({ name: z.string().trim().min(1).max(64), description: z.string().trim().max(300) });
const newChannel = channelFields.extend({ description: channelFields.shape.description.default(''), projectId: ProjectPathSchema.pipe(IdSchema)
  .refine((id) => id.length <= 56, '项目标识最多 56 个字符').optional() });
const channelUpdate = channelFields.extend({ archived: z.boolean() }).partial().refine((input) => Object.keys(input).length > 0);
const chatInput = z.strictObject({
  conversationId: z.string().max(64).optional(),
  prompt: z.string().trim().min(1).max(8000),
  mode: z.enum(['auto', 'content', 'code']).default('auto'),
  channelId: IdSchema.nullable().optional(),
  projectId: IdSchema.nullable().optional(),
  actorId: IdSchema.optional(),
  attachments: z.array(AttachmentRefSchema).max(12).optional(),
});

export function createDashboardApi(store: SqliteStore, settings: SettingsStore, files: ProjectFiles, resources: ResourceStore) {
  const api = new Hono();
  const channels = new ChannelRegistry(files, store);
  const guidance = new WebGuidanceProvider(resources);
  const assembler = new ExecutionAssembler((task, ticket, base) => {
    if (!base) {
      const workspace = files.resolveWorkspace(task, ticket);
      if (!task.parentTaskId) return workspace;
      const parent = store.inspect(task.parentTaskId);
      if (parent.task.project?.id !== task.project?.id || parent.task.project?.revision !== task.project?.revision
        || (parent.task.channelId && parent.task.channelId !== task.channelId)) throw new RunmeldError('前置交付不属于当前项目频道。');
      const accepted = finalAttempt(parent);
      const previousDeliveryText = accepted?.profile.runtime?.adapter === 'openai' ? accepted.result?.output?.slice(0, 12_000) : undefined;
      return { ...workspace, previousDeliveryText };
    }
    const source = store.read(base.taskId);
    const approved = source.attempts.find(({ id, status }) => id === base.attemptId && status === 'SUCCEEDED');
    if (source.task.project?.id !== task.project?.id || source.task.project?.revision !== task.project?.revision
      || !approved?.result || !source.tickets.some(({ id, status }) => id === approved.ticketId && status === 'COMPLETED')) {
      throw new RunmeldError('前置产物不属于已选项目的验收基线。');
    }
    return files.resolveWorkspace(task, ticket, { delivery: base, artifacts: approved.result.artifacts });
  });
  const controller = new Controller(store, new MockExecutor({ runFixture: runScenarioFixture(files) }), new RuleDecisionEngine(), new EvidenceVerifier(), { assembler });
  const runs = new Map<string, Promise<void>>();
  const runnerErrors = new Map<string, string>();

  function inspect(taskId: string): DashboardRun {
    const snapshot = store.inspect(taskId);
    return {
      ...snapshot,
      attempts: snapshot.attempts.map(({ leaseOwner: _owner, leaseToken: _token, context: _context, ...attempt }) => attempt),
      runnerActive: store.hasActiveRunner(taskId),
      runnerError: runnerErrors.get(taskId) ?? null,
    };
  }

  function start(taskId: string, config?: ProviderConfig): void {
    if (runs.has(taskId) || store.hasActiveRunner(taskId)) {
      throw new LeaseBusyError('此任务已有运行进程。');
    }
    runnerErrors.delete(taskId);
    const { profiles } = store.read(taskId);
    const isProvider = profiles.some(({ runtime }) => runtime !== undefined);
    const provider = config ?? (isProvider ? settings.read() : undefined);
    if (provider) {
      for (const { runtime } of profiles) {
        if (runtime) runtimeEndpoint(provider, runtime);
      }
    }
    const runner = isProvider && provider ? new Controller(store, new ProviderExecutor(provider, files), new RuleDecisionEngine(), deliveryVerifier(files), { assembler }) : controller;
    const work = runner.run(taskId).then(
      () => {},
      (error: unknown) => { runnerErrors.set(taskId, errorMessage(error)); },
    ).finally(() => runs.delete(taskId));
    runs.set(taskId, work);
  }
  const requestThreads = new RequestThreads(store, controller, files, channels, start, guidance);

  api.use('*', async (context, next) => {
    const url = new URL(context.req.url);
    const origin = context.req.header('origin');
    const crossOriginWrite = ['POST', 'PUT'].includes(context.req.method) && origin !== undefined && origin !== url.origin;
    if (!LOOPBACK_HOSTS.has(url.hostname) || crossOriginWrite) {
      return context.json({ error: '请从本地 Runmeld 页面访问。' }, 403);
    }
    context.header('Cache-Control', 'no-store');
    await next();
  });

  api.get('/cluster', (context) => context.json(store.cluster((id) => requestThreads.isPlanning(id))));
  api.get('/examples/cluster', (context) => context.json(store.cluster(() => false, { kind: 'examples' })));
  api.get('/examples/tasks', (context) => context.json(store.list('examples').reverse()));
  api.get('/tasks', (context) => context.json(store.list('workspace').reverse()));
  api.get('/tasks/:id', (context) => context.json(inspect(context.req.param('id'))));
  api.get('/projects', (context) => context.json({ projects: files.projectIds() }));
  api.get('/channels', (context) => context.json({ channels: channels.list() }));
  api.post('/channels', bodyLimit({ maxSize: 4096 }), async (context) => {
    const input = newChannel.safeParse(await context.req.json().catch(() => null));
    if (!input.success) throw new RunmeldError('请填写频道名称，并检查项目标识或说明。');
    return context.json(channels.create(input.data.name, input.data.description, input.data.projectId), 201);
  });
  api.post('/channels/suggest', bodyLimit({ maxSize: 16_384 }), async (context) => {
    const input = z.strictObject({ prompt: z.string().trim().min(1).max(8000) }).safeParse(await context.req.json().catch(() => null));
    if (!input.success) throw new RunmeldError('请先描述准备长期处理的事情。');
    const signal = AbortSignal.any([context.req.raw.signal, AbortSignal.timeout(5_000)]);
    return context.json(await suggestChannel(settings.read(), input.data.prompt, signal));
  });
  api.put('/channels/:id', bodyLimit({ maxSize: 4096 }), async (context) => {
    const input = channelUpdate.safeParse(await context.req.json().catch(() => null));
    if (!input.success) throw new RunmeldError('请检查要更新的频道资料。');
    return context.json(channels.update(context.req.param('id'), input.data));
  });
  api.get('/channels/:id/cluster', (context) => {
    const channel = channels.require(context.req.param('id'));
    return context.json(store.cluster((id) => requestThreads.isPlanning(id), { kind: 'channel', id: channel.id }));
  });
  api.get('/channels/:id/state', (context) => {
    const channel = channels.require(context.req.param('id'));
    const tasks = store.channelTasks(channel.id);
    return context.json({ channel, activeTasks: tasks.filter(({ status }) => !isTerminalTask(status)), recentTasks: tasks.slice(-20).reverse() });
  });
  api.get('/resources', (context) => context.json(resources.read()));
  api.post('/resources/:kind', bodyLimit({ maxSize: 32_768 }), async (context) => {
    const kind = MANAGED_RESOURCE_KINDS.find((entry) => entry === context.req.param('kind')) as ManagedResourceKind | undefined;
    if (!kind) return context.notFound();
    return context.json(resources.add(kind, await context.req.json().catch(() => null)), 201);
  });
  api.delete('/resources/:kind/:id', (context) => {
    const kind = MANAGED_RESOURCE_KINDS.find((entry) => entry === context.req.param('kind')) as ManagedResourceKind | undefined;
    if (!kind) return context.notFound();
    resources.remove(kind, context.req.param('id'));
    return context.body(null, 204);
  });
  api.get('/channels/:id/resources', (context) => {
    const channel = channels.require(context.req.param('id'));
    const project = files.bindProject(channel.project.id);
    return context.json({ channel, policy: project.webPlatformPolicy, resources: files.projectResources(project) });
  });
  api.get('/channels/:id/policy', (context) => {
    const channel = channels.require(context.req.param('id'));
    return context.json({ channel, policy: files.projectPolicy(channel.project.id) });
  });
  api.put('/channels/:id/policy', bodyLimit({ maxSize: 8_192 }), async (context) => {
    const input = WebPlatformPolicySchema.safeParse(await context.req.json().catch(() => null));
    if (!input.success) throw new RunmeldError('请检查 Web 平台基线、浏览器和实验特性策略。');
    const channel = channels.require(context.req.param('id'));
    return context.json({ channel, policy: files.saveProjectPolicy(channel.project.id, input.data) });
  });
  api.get('/channels/:id/context/search', (context) => {
    const channel = channels.require(context.req.param('id'));
    const query = context.req.query('q')?.trim();
    if (!query) throw new RunmeldError('请输入要检索的项目上下文。');
    const project = files.bindProject(channel.project.id);
    return context.json({ query, results: files.searchProjectContext(project, query, 8) });
  });
  api.get('/resources/search', (context) => {
    const query = context.req.query('q')?.trim();
    if (!query) throw new RunmeldError('请输入要检索的共享记忆。');
    return context.json({ query, results: resources.search(query) });
  });
  api.post('/uploads', bodyLimit({ maxSize: 100 * 1024 * 1024 + 16_384 }), async (context) => {
    const form = await context.req.raw.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File)) throw new RunmeldError('请选择要上传的文件。');
    const attachment = files.saveUpload(file.name, file.type, new Uint8Array(await file.arrayBuffer()));
    return context.json(attachment, 201);
  });

  api.get('/settings', (context) => context.json(settings.publicSettings()));
  api.put('/settings', bodyLimit({ maxSize: 262_144 }), async (context) => {
    const input = await context.req.json().catch(() => null);
    return context.json(settings.save(input));
  });
  api.post('/settings/models', bodyLimit({ maxSize: 32_768 }), async (context) => {
    const endpoint = settings.discoveryEndpoint(await context.req.json().catch(() => null));
    const signal = AbortSignal.any([context.req.raw.signal, AbortSignal.timeout(12_000)]);
    return context.json({ models: await listModels(endpoint, signal) });
  });
  api.post('/settings/test/:target', bodyLimit({ maxSize: 32_768 }), async (context) => {
    const target = modelRole.safeParse(context.req.param('target'));
    if (!target.success) return context.notFound();
    const body = await context.req.text();
    let input: unknown = {};
    if (body) {
      try {
        input = JSON.parse(body) as unknown;
      } catch {
        throw new RunmeldError('请检查待测试的模型设置。');
      }
    }
    const saved = input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0;
    const connection = saved ? resolveModel(settings.read(), target.data) : settings.testEndpoint(input);
    if (!connection) throw new RunmeldError('请先选择要测试的模型。');
    const signal = AbortSignal.any([context.req.raw.signal, AbortSignal.timeout(35_000)]);
    const { model } = connection;
    if (target.data === 'codex') {
      const result = await openAiRequest(connection, '/responses', {
        model, input: 'Reply with OK.', stream: false, store: false,
      }, signal) as { output?: unknown; model?: string } | null;
      if (!Array.isArray(result?.output) || result.output.length === 0) throw new RunmeldError('Responses 接口未返回有效输出。');
      return context.json({ model: result.model || model });
    }
    const result = await complete(connection, model, [{ role: 'user', content: 'Reply with OK.' }], signal);
    return context.json({ model: result.reportedModel || model });
  });

  api.get('/conversations', (context) => context.json(store.listConversations()));
  api.get('/conversations/:id', (context) => context.json(requestThreads.read(context.req.param('id'), context.req.query('channelId'))));
  api.post('/conversations/messages', bodyLimit({ maxSize: 65_536 }), async (context) => {
    const input = chatInput.safeParse(await context.req.json().catch(() => null));
    if (!input.success) throw new RunmeldError('请输入 1 到 8,000 字符的需求。');
    const { conversationId, prompt, mode, channelId, projectId, actorId, attachments } = input.data;
    return context.json(requestThreads.send(conversationId, prompt, mode, settings.read(), channelId, projectId, actorId, attachments), 202);
  });
  api.post('/conversations/:id/cancel', (context) => context.json(requestThreads.cancel(context.req.param('id'), context.req.query('channelId'))));
  api.post('/conversations/:id/retry', (context) => context.json(requestThreads.retry(context.req.param('id'), settings.read(), context.req.query('channelId')), 202));

  api.get('/tasks/:id/download', (context) => {
    const state = store.inspect(context.req.param('id'));
    const attempt = finalAttempt(state);
    if (!attempt?.result) throw new NotFoundError('此任务还没有完成交付。');
    const project = attempt.profile.runtime?.adapter === 'codex' || (state.task.demo && attempt.result.artifacts.some(({ kind }) => kind === 'file'));
    let content: Uint8Array;
    if (project) {
      const exported = files.listApproved({ taskId: attempt.taskId, attemptId: attempt.id }, attempt.result.artifacts);
      content = projectArchive(exported);
    } else {
      content = markdownBytes(attempt.result.output ?? attempt.result.summary);
    }
    return new Response(Uint8Array.from(content), { headers: {
      'Content-Type': project ? 'application/zip' : 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="runmeld-${state.task.id}.${project ? 'zip' : 'md'}"`,
      'X-Content-Type-Options': 'nosniff',
    } });
  });

  api.post('/runs', bodyLimit({
    maxSize: 4096,
    onError: (context) => context.json({ error: '请求体超出限制。' }, 413),
  }), async (context) => {
    const input = await context.req.json<{ scenario?: unknown; variant?: unknown } | null>().catch(() => null);
    const scenario = DEMO_SCENARIOS.find(({ id }) => id === input?.scenario);
    if (!scenario) return context.json({ error: '请选择一个有效的运行场景。' }, 400);
    const variant = scenario.variants.find(({ id }) => id === (input?.variant === undefined ? scenario.variants[0].id : input.variant));
    if (!variant) return context.json({ error: '这个场景没有所选的输入条件。' }, 400);
    const receivedAt = new Date().toISOString();
    const task = controller.create(demoTask(scenario, variant.id), {
      source: 'demo', demo: { scenario: scenario.id, variant: variant.id }, input: scenario.request, receivedAt, startedAt: receivedAt, model: '场景预设计划',
    });
    start(task.id);
    return context.json({ task }, 201);
  });

  api.post('/tasks/:id/resume', (context) => {
    const taskId = context.req.param('id');
    if (isTerminalTask(store.read(taskId).task.status)) {
      return context.json({ error: '此任务已经结束。' }, 409);
    }
    controller.resume(taskId);
    start(taskId);
    return context.json(inspect(taskId), 202);
  });

  api.post('/tasks/:id/pause', (context) => {
    const taskId = context.req.param('id');
    controller.pause(taskId);
    return context.json(inspect(taskId));
  });

  api.post('/tasks/:id/review', bodyLimit({ maxSize: 16_384 }), async (context) => {
    const input = z.strictObject({ assignmentId: IdSchema, decision: z.enum(['approve', 'retry', 'cancel']), response: z.string().max(8_000).optional() })
      .safeParse(await context.req.json().catch(() => null));
    if (!input.success) throw new RunmeldError('请提供有效的审核决定。');
    const taskId = context.req.param('id');
    const snapshot = controller.review(taskId, input.data.assignmentId, input.data.decision, input.data.response);
    if (input.data.decision !== 'cancel' && !isTerminalTask(snapshot.task.status)) start(taskId);
    return context.json(inspect(taskId), 202);
  });

  api.post('/tasks/:id/input', bodyLimit({ maxSize: 16_384 }), async (context) => {
    const input = z.strictObject({ assignmentId: IdSchema, response: z.string().trim().min(1).max(8_000) })
      .safeParse(await context.req.json().catch(() => null));
    if (!input.success) throw new RunmeldError('请填写用户输入。');
    const taskId = context.req.param('id');
    controller.respondInput(taskId, input.data.assignmentId, input.data.response);
    start(taskId);
    return context.json(inspect(taskId), 202);
  });

  api.post('/tasks/:id/cancel', (context) => {
    const taskId = context.req.param('id');
    controller.cancel(taskId);
    return context.json(inspect(taskId));
  });

  api.get('/tasks/:id/stream', (context) => {
    const taskId = context.req.param('id');
    let snapshot = inspect(taskId);
    return streamSSE(context, async (stream) => {
      let previous = '';
      let lastWrite = 0;
      while (!stream.aborted && !stream.closed) {
        const signature = JSON.stringify([snapshot.task.version, snapshot.events.at(-1)?.seq, snapshot.runnerActive, snapshot.runnerError]);
        if (signature !== previous) {
          await stream.writeSSE({ event: 'snapshot', data: JSON.stringify(snapshot) });
          previous = signature;
          lastWrite = Date.now();
        } else if (Date.now() - lastWrite >= 5000) {
          await stream.writeSSE({ event: 'heartbeat', data: '' });
          lastWrite = Date.now();
        }
        await stream.sleep(snapshot.runnerActive ? 160 : 650);
        if (!stream.aborted && !stream.closed) snapshot = inspect(taskId);
      }
    });
  });

  api.notFound((context) => context.json({ error: '接口不存在。' }, 404));
  api.onError((error, context) => {
    if (error instanceof NotFoundError) return context.json({ error: '找不到此任务。' }, 404);
    if (error instanceof LeaseBusyError) return context.json({ error: error.message }, 409);
    if (error instanceof RunmeldError) return context.json({ error: error.message }, 400);
    if (error.name === 'TimeoutError') return context.json({ error: '网关请求超时。' }, 504);
    console.error(error);
    return context.json({ error: '本地运行服务出错。' }, 500);
  });

  return { api, async close() {
    await requestThreads.close();
    for (const taskId of runs.keys()) controller.cancel(taskId);
    await Promise.allSettled(runs.values());
  } };
}
