import { RunmeldError } from '../core/errors.ts';

export interface OpenAiEndpoint {
  baseUrl: string;
  apiKey: string;
}

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface Completion {
  text: string;
  reportedModel?: string;
  totalTokens: number | null;
}

export async function openAiRequest(endpoint: OpenAiEndpoint, route: string, body: unknown, signal: AbortSignal): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (endpoint.apiKey) headers.Authorization = `Bearer ${endpoint.apiKey}`;
  let response: Response;
  try {
    response = await fetch(`${endpoint.baseUrl}${route}`, {
      method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error',
    });
  } catch {
    signal.throwIfAborted();
    throw new RunmeldError('连接模型服务失败，请检查 Base URL 和服务状态。');
  }
  if (!response.ok) {
    await response.body?.cancel();
    const advice = response.status === 401 || response.status === 403 ? '检查 API Key 或网关授权。'
      : response.status === 404 ? '检查 Base URL、模型名称及路由。'
      : response.status === 429 ? '检查服务商的请求限额和账户余额。' : '检查网关日志和模型配置。';
    throw new RunmeldError(`${route} 返回 HTTP ${response.status}。${advice}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new RunmeldError('模型服务返回了空响应。');
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) throw new RunmeldError('模型响应超过本地处理上限。');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RunmeldError) throw error;
    throw new RunmeldError('模型接口需要返回有效的 JSON。');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function listModels(endpoint: OpenAiEndpoint, signal: AbortSignal): Promise<string[]> {
  const payload = await openAiRequest(endpoint, '/models', undefined, signal) as { data?: unknown } | null;
  if (!Array.isArray(payload?.data)) throw new RunmeldError('上游的 /models 接口未返回有效的模型列表。');
  const ids = new Set<string>();
  for (const entry of payload.data) {
    const id: unknown = entry?.id;
    if (typeof id === 'string' && id.length > 0 && id.length <= 240 && id === id.trim()) ids.add(id);
  }
  return [...ids].sort((first, second) => first.localeCompare(second));
}

export async function complete(endpoint: OpenAiEndpoint, model: string, messages: Message[], signal: AbortSignal): Promise<Completion> {
  const payload = await openAiRequest(endpoint, '/chat/completions', { model, messages, stream: false }, signal) as {
    model?: unknown;
    choices?: { message?: { content?: unknown }; finish_reason?: string }[];
    usage?: { total_tokens?: unknown; prompt_tokens?: number; completion_tokens?: number };
  } | null;
  const choice = payload?.choices?.[0];
  const content = choice?.message?.content;
  const text = typeof content === 'string' ? content.trim() : '';
  if (!text || choice?.finish_reason === 'length' || choice?.finish_reason === 'content_filter') {
    throw new RunmeldError('模型未返回完整的文本内容。请检查模型和网关的输出限制。');
  }
  const usage = payload?.usage;
  const totalTokens = usage?.total_tokens ?? (typeof usage?.prompt_tokens === 'number' && typeof usage.completion_tokens === 'number'
    ? usage.prompt_tokens + usage.completion_tokens : null);
  return {
    text,
    reportedModel: typeof payload?.model === 'string' ? payload.model.slice(0, 240) : undefined,
    totalTokens: typeof totalTokens === 'number' && Number.isSafeInteger(totalTokens) && totalTokens >= 0 ? totalTokens : null,
  };
}

export function parseModelJson(text: string): unknown {
  try {
    const fenced = text.match(/^```(?:json)?\s*\n([\s\S]+?)\n```$/i);
    return JSON.parse(fenced?.[1] ?? text) as unknown;
  } catch {
    throw new RunmeldError('模型没有返回有效的任务 JSON。');
  }
}
