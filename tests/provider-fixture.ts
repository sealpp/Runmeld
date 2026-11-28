import { once } from 'node:events';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

const CONTENT = '# 街区读书会\n\n每周六下午见。带一本想分享的书，留下一个希望和大家讨论的问题。';
const WEB_PAGE = '<!doctype html><meta charset=utf-8><title>Reading Club</title><h1>Reading Club</h1>';

interface ProviderRequest {
  model: string;
  messages?: { role: string; content: string }[];
  input?: { type: string; call_id?: string }[];
  stream?: boolean;
}

function answerPlan(messages: NonNullable<ProviderRequest['messages']>): string {
  const input = messages.find(({ role }) => role === 'user');
  const correction = messages.some(({ role }) => role === 'assistant');
  const { mode, conversation, project } = JSON.parse(input?.content ?? '') as {
    mode: string; conversation: { user: string }[]; project?: { id: string; paths: string[] };
  };
  const prompt = conversation.at(-1)?.user ?? '';
  if (prompt === '需要澄清受众') return JSON.stringify({ kind: 'clarify', question: '这篇文章写给谁？' });
  if (mode === 'code' || (mode === 'auto' && /网页|代码|实现|项目/.test(prompt))) {
    const directory = prompt === '要求不存在的目录' ? 'missing' : project?.paths.includes('web/scope.txt') ? 'web' : '.';
    const contextRefs = ['docs/rooms.md', '.agents/experience/rooms.md', '.agents/skills/check-room/SKILL.md']
      .filter((path) => project?.paths.includes(path));
    return JSON.stringify({
      kind: 'plan', goal: '交付可打开的读书会网页', outputTicketId: 'website',
      tickets: [{ id: 'website', kind: 'code', objective: '编写读书会网页', dependencies: [], acceptance: ['浏览器可打开 index.html'], directory, contextRefs }],
    });
  }
  return JSON.stringify({
    kind: 'plan', goal: '交付可发布的读书会短文', outputTicketId: 'deliver',
    tickets: [
      { id: 'outline', kind: 'write', objective: '列出短文要点', dependencies: prompt === '修复计划' && !correction ? ['deliver'] : [], acceptance: ['列出主题和参与方式'] },
      { id: 'review', kind: 'review', objective: '评审内容要点', dependencies: ['outline'], acceptance: ['核查活动信息完整性'] },
      { id: 'deliver', kind: 'write', objective: '交付发布正文', dependencies: ['review'], acceptance: ['提供可直接发布的正文'] },
    ],
  });
}

function sendResponses(body: ProviderRequest, response: ServerResponse, sequence: number): void {
  if (!body.stream) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: body.model, output: [{ type: 'message' }] }));
    return;
  }
  const callId = 'fixture-write-page';
  const called = Array.isArray(body.input) && body.input.some((entry) => entry.type === 'function_call_output' && entry.call_id === callId);
  const cmd = process.platform === 'win32' ? `Set-Content -LiteralPath index.html -Value '${WEB_PAGE}'` : `printf '%s\n' '${WEB_PAGE}' > index.html`;
  const item = called
    ? { type: 'message', role: 'assistant', id: 'assistant-message', content: [{ type: 'output_text', text: '已交付读书会网页。打开 `index.html` 即可查看。' }] }
    : { type: 'function_call', call_id: callId, name: 'exec_command', arguments: JSON.stringify({ cmd }) };
  const id = `fixture-response-${sequence}`;
  const events = [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', item },
    { type: 'response.completed', response: { id, usage: { input_tokens: 30, output_tokens: 15, total_tokens: 45, input_tokens_details: null, output_tokens_details: null } } },
  ];
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
}

export async function openProviderFixture() {
  const requests: (ProviderRequest & { path: string })[] = [];
  const plannerReplies: string[] = [];
  const stalledModels = new Set<string>();
  const modelRequests: { path: string; hasAuthorization: boolean }[] = [];
  const keys = new Map([['chat', 'fixture-chat-key'], ['writing', 'fixture-writing-key'], ['codex', 'fixture-codex-key']]);
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    const source = path.split('/')[1] ?? '';
    const key = keys.get(source);
    const authorized = key && request.headers.authorization === `Bearer ${key}`;
    if (request.method === 'GET' && path === `/${source}/v1/models` && key) {
      modelRequests.push({ path, hasAuthorization: Boolean(request.headers.authorization) });
      if (!authorized) { response.writeHead(401).end(); return; }
      const ids = source === 'codex' ? ['gpt-5.4'] : source === 'writing' ? ['fixture-writer']
        : ['fixture-reviewer', 'group/demo', 'fixture-planner', 'fixture-writer', 'fixture-planner'];
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [...ids.map((id) => ({ id })), { id: '' }, null] }));
      return;
    }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => { body += chunk; });
    request.on('end', () => {
      const chat = path === '/chat/v1/chat/completions' || path === '/writing/v1/chat/completions';
      const codex = path === '/codex/v1/responses';
      if (request.method !== 'POST' || (!chat && !codex)) { response.writeHead(404).end(); return; }
      if (!authorized) { response.writeHead(401).end(); return; }
      try {
        const payload = JSON.parse(body) as ProviderRequest;
        requests.push({ ...payload, path });
        if (stalledModels.has(payload.model)) return;
        if (codex) { sendResponses(payload, response, requests.length); return; }
        const message = payload.messages?.at(-1)?.content ?? '';
        const text = message === 'Reply with OK.' ? 'OK' : payload.model === 'fixture-planner' ? plannerReplies.shift() ?? answerPlan(payload.messages ?? [])
          : payload.model === 'fixture-reviewer' ? '建议保留参加方式和分享问题。' : CONTENT;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ model: payload.model, choices: [{ message: { content: text } }], usage: { total_tokens: 42 } }));
      } catch {
        response.writeHead(400).end();
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    requests, modelRequests, plannerReplies, stalledModels,
    writing: { baseUrl: `${origin}/writing/v1`, apiKey: keys.get('writing')! },
    config: {
      baseUrl: `${origin}/chat/v1`, codexBaseUrl: `${origin}/codex/v1`,
      apiKey: 'fixture-chat-key', codexApiKey: 'fixture-codex-key', plannerModel: 'fixture-planner',
      writerModel: 'fixture-writer', reviewerModel: 'fixture-reviewer', codexModel: 'gpt-5.4',
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}
