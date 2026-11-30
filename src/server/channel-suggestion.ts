import { complete, parseModelJson } from '../adapters/openai.ts';
import { resolveModel } from './settings.ts';
import type { ProviderConfig } from './settings.ts';
import { z } from 'zod';

const suggestionSchema = z.strictObject({ name: z.string().trim().min(1).max(64), description: z.string().trim().max(300) });

function localSuggestion(prompt: string) {
  const compact = prompt.replace(/\s+/g, ' ').trim();
  const name = compact.replace(/^(帮我|请|我想|需要|准备|我们要)\s*/u, '').slice(0, 24) || '新项目';
  return { name, description: compact.slice(0, 180) || '用于持续推进这项工作的项目频道。', source: 'local' as const };
}

export async function suggestChannel(config: ProviderConfig, prompt: string, signal: AbortSignal) {
  const fallback = localSuggestion(prompt);
  const planner = resolveModel(config, 'planner');
  if (!planner) return fallback;
  try {
    const completion = await complete(planner, planner.model, [
      { role: 'system', content: '你负责为一个长期项目频道生成简洁的中文名称和说明。只返回 JSON，不创建任务，不提及模型或内部流程。格式为 {"name":"频道名称","description":"频道说明"}。名称不超过 24 个汉字，说明不超过 120 个字。' },
      { role: 'user', content: prompt.slice(0, 8000) },
    ], signal);
    const parsed = suggestionSchema.safeParse(parseModelJson(completion.text));
    return parsed.success ? { ...parsed.data, source: 'model' as const } : fallback;
  } catch {
    if (!signal.aborted || signal.reason?.name === 'TimeoutError') return fallback;
    signal.throwIfAborted();
    return fallback;
  }
}
