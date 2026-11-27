import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { RunmeldError } from '../core/errors.ts';
import { IdSchema } from '../core/types.ts';
import type { Runtime } from '../core/types.ts';
import { bindingFor, MAX_TEXT_TIMEOUT_SECONDS, MODEL_ROLES } from '../shared/dashboard.ts';
import type { ModelRole, ProviderSettings, ProviderSettingsInput, UpstreamConnection, UpstreamInput } from '../shared/dashboard.ts';

export interface ProviderConfig extends ProviderSettingsInput {
  upstreams: (UpstreamInput & { apiKey: string })[];
}

const model = z.string().trim().max(240);
const secret = z.string().trim().max(4096);
const connectionFields = z.strictObject({
  id: IdSchema,
  baseUrl: z.string().trim().min(1).max(1024),
  apiKey: secret.optional(),
});
const testFields = connectionFields.extend({ model: model.min(1) });
const settingsFields = z.strictObject({
  upstreams: z.array(connectionFields.extend({
    name: z.string().trim().min(1).max(80),
    textTimeoutSeconds: z.number().int().min(0).max(MAX_TEXT_TIMEOUT_SECONDS).optional(),
    agentTimeoutSeconds: z.number().int().min(0).max(2_147_483_647).optional(),
  })).max(32),
  models: z.record(z.enum(MODEL_ROLES), z.strictObject({ upstreamId: IdSchema, model: model.min(1) }).nullable()),
});
const legacyFields = z.strictObject({
  baseUrl: z.string().trim().min(1).max(1024),
  plannerModel: model,
  writerModel: model,
  reviewerModel: model,
  codexBaseUrl: z.string().trim().max(1024),
  codexModel: model,
  apiKey: secret.optional(),
  codexApiKey: secret.optional(),
});

function baseUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new RunmeldError('Base URL 需要是有效的 HTTP 或 HTTPS 地址。');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new RunmeldError('请填写 API Base URL，将认证信息填入 API Key。');
  }
  return url.href.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|models)$/, '');
}

function retainedKey(previous: ProviderConfig | undefined, id: string, url: string): string {
  return previous?.upstreams.find((upstream) => upstream.id === id && upstream.baseUrl === url)?.apiKey ?? '';
}

function fromLegacy(fields: z.infer<typeof legacyFields>, previous?: ProviderConfig): ProviderConfig {
  const textUrl = baseUrl(fields.baseUrl);
  const codexUrl = fields.codexBaseUrl ? baseUrl(fields.codexBaseUrl) : textUrl;
  const codexKey = fields.codexApiKey ?? retainedKey(previous, 'codex', codexUrl);
  const separateCodex = codexUrl !== textUrl || Boolean(codexKey);
  const upstreams: ProviderConfig['upstreams'] = [
    { id: 'text', name: textUrl === 'https://api.openai.com/v1' ? 'OpenAI' : '文本服务', baseUrl: textUrl, apiKey: fields.apiKey ?? retainedKey(previous, 'text', textUrl) },
  ];
  if (separateCodex) upstreams.push({ id: 'codex', name: 'Codex 服务', baseUrl: codexUrl, apiKey: codexKey });
  const binding = (value: string, upstreamId = 'text') => value ? { upstreamId, model: value } : null;
  return { upstreams, models: {
    planner: binding(fields.plannerModel), writer: binding(fields.writerModel), reviewer: binding(fields.reviewerModel),
    codex: binding(fields.codexModel, separateCodex ? 'codex' : 'text'),
  } };
}

function parseConfig(input: unknown, previous?: ProviderConfig): ProviderConfig {
  const legacy = legacyFields.safeParse(input);
  if (legacy.success) return fromLegacy(legacy.data, previous);
  const parsed = settingsFields.safeParse(input);
  if (!parsed.success) throw new RunmeldError('请检查上游名称、地址和模型设置。');
  const { upstreams, models } = parsed.data;
  const ids = new Set(upstreams.map(({ id }) => id));
  if (ids.size !== upstreams.length || Object.values(models).some((binding) => binding && !ids.has(binding.upstreamId))) {
    throw new RunmeldError('请为模型选择有效的上游。');
  }
  return { models, upstreams: upstreams.map((upstream) => {
    const url = baseUrl(upstream.baseUrl);
    return { ...upstream, baseUrl: url, apiKey: upstream.apiKey ?? retainedKey(previous, upstream.id, url) };
  }) };
}

export function resolveModel(config: ProviderConfig, role: ModelRole) {
  const binding = bindingFor(config.models, role);
  const upstream = binding && config.upstreams.find(({ id }) => id === binding.upstreamId);
  if (!binding || !upstream) return null;
  return { ...binding, baseUrl: upstream.baseUrl, apiKey: upstream.apiKey };
}

export function runtimeEndpoint(config: ProviderConfig, runtime: Runtime) {
  const id = runtime.upstreamId ?? (runtime.adapter === 'codex' && config.upstreams.some(({ id }) => id === 'codex') ? 'codex' : 'text');
  const upstream = config.upstreams.find((entry) => entry.id === id && entry.baseUrl === runtime.baseUrl);
  if (!upstream) throw new RunmeldError('原任务的上游地址已变更或移除。恢复该上游后继续，或重新发送需求。');
  return upstream;
}

export class SettingsStore {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  read(): ProviderConfig {
    if (existsSync(this.#path)) {
      try {
        return parseConfig(JSON.parse(readFileSync(this.#path, 'utf8')));
      } catch {
        throw new RunmeldError('服务商配置文件无法读取。');
      }
    }
    return fromLegacy({
      baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      apiKey: process.env.OPENAI_API_KEY ?? '',
      plannerModel: process.env.RUNMELD_PLANNER_MODEL ?? '',
      writerModel: process.env.RUNMELD_WRITER_MODEL ?? '',
      reviewerModel: process.env.RUNMELD_REVIEWER_MODEL ?? '',
      codexBaseUrl: process.env.RUNMELD_CODEX_BASE_URL || '',
      codexModel: process.env.RUNMELD_CODEX_MODEL ?? '',
      codexApiKey: process.env.RUNMELD_CODEX_API_KEY ?? '',
    });
  }

  publicSettings(): ProviderSettings {
    const { upstreams, models } = this.read();
    return { models, upstreams: upstreams.map(({ apiKey, ...upstream }) => ({ ...upstream, hasApiKey: Boolean(apiKey) })) };
  }

  discoveryEndpoint(input: unknown) {
    const parsed = connectionFields.safeParse(input);
    if (!parsed.success) throw new RunmeldError('请填写有效的上游 Base URL。');
    return this.#draftEndpoint(parsed.data);
  }

  testEndpoint(input: unknown) {
    const parsed = testFields.safeParse(input);
    if (!parsed.success) throw new RunmeldError('请检查待测试的上游地址和模型 ID。');
    return { ...this.#draftEndpoint(parsed.data), model: parsed.data.model };
  }

  #draftEndpoint({ id, baseUrl: inputUrl, apiKey }: UpstreamConnection) {
    const url = baseUrl(inputUrl);
    return { baseUrl: url, apiKey: apiKey ?? retainedKey(this.read(), id, url) };
  }

  save(input: unknown): ProviderSettings {
    const config = parseConfig(input, this.read());
    const temporary = join(dirname(this.#path), `.settings-${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, this.#path);
    } finally {
      rmSync(temporary, { force: true });
    }
    return this.publicSettings();
  }
}
