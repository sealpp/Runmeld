import { BookOpen, Bot, Cpu, FolderCode, ListChecks, Plug, Wrench } from 'lucide-react';
import { useState } from 'react';
import type { PublicAttempt } from '../../src/shared/dashboard.ts';
import { number } from './labels.ts';
import { assemblySources } from './replay.ts';

const REASONING_LABELS = { low: '低', medium: '中', high: '高' } as const;
const LIBRARIES = [
  { id: 'tools', label: '工具', icon: Wrench },
  { id: 'mcp', label: 'MCP', icon: Plug },
  { id: 'skills', label: 'Skill', icon: BookOpen },
] as const;

export function ExecutorAssembly({ attempts, resolvedAttempt, currentAttemptId, position, playing }: {
  attempts: PublicAttempt[];
  resolvedAttempt?: PublicAttempt;
  currentAttemptId?: string;
  position?: number;
  playing: boolean;
}) {
  const [selection, select] = useState<{ id: string; position?: number }>();
  const all = resolvedAttempt ? [...attempts, resolvedAttempt] : attempts;
  const selected = !playing && selection?.position === position ? all.find(({ id }) => id === selection?.id) : undefined;
  const attempt = selected ?? resolvedAttempt ?? all.find(({ id }) => id === currentAttemptId) ?? all.at(-1);
  if (!attempt) return null;

  const { id, status, profile, assembly } = attempt;
  const { runtime, mockAssembly: mock } = profile;
  const { workspace, documents, surface } = assembly ?? {};
  const resources = assemblySources(undefined, attempt);
  const agent = resources.get('agents')?.[0] ?? 'Mock';
  const provider = mock?.model.provider ?? runtime?.upstreamId ?? (runtime ? '已配置提供方' : '模拟');
  const model = runtime?.model ?? mock?.model.name ?? profile.id;
  const active = status === 'ASSIGNED' || status === 'RUNNING';
  const awaitingDispatch = id === resolvedAttempt?.id;
  const instance = all.indexOf(attempt) + 1;
  return <section className="flow-assembly" aria-label="执行器组装配置">
    <header className="flow-assembly-heading">
      <h3>执行器组装配置 {!runtime && <span className="mode-chip">模拟配置</span>}</h3>
      <div className="flow-assembly-picker">
        <select aria-label="查看执行器配置" value={id} disabled={playing || all.length < 2}
          onChange={(event) => select({ id: event.target.value, position })}>
          {all.map((entry, index) => <option key={entry.id} value={entry.id}>
            {entry.id === resolvedAttempt?.id ? '待派发配置' : `Executor #${index + 1}`} · {assemblySources(undefined, entry).get('agents')?.[0] ?? 'Mock'}
          </option>)}
        </select>
        {!awaitingDispatch && !active && <span>已释放</span>}
      </div>
    </header>
    <div className="flow-assembly-grid" data-assembly-instance={instance}>
      {workspace && <section className="flow-assembly-group" aria-label="工作区与上下文">
        <h4><FolderCode size={16} />工作区与上下文</h4>
        <dl>
          {workspace.project && <div><dt>项目</dt><dd>{workspace.project.id}</dd></div>}
          <div><dt>相对目录</dt><dd><code>{workspace.directory}</code></dd></div>
          <div><dt>基线</dt><dd><code title={workspace.revision}>{workspace.revision.slice(0, 12)}</code></dd></div>
          <div><dt>基线来源</dt><dd>{workspace.baseDelivery ? '已验收的交付物' : '项目初始文件'}</dd></div>
        </dl>
        {documents && documents.length > 0 && <ul className="flow-assembly-documents">
          {documents.map(({ path, sha256, selection }) => <li key={path} title={`${selection === 'directory' ? '目录约定' : '票据引用'} · ${sha256}`}>{path}</li>)}
        </ul>}
      </section>}
      {surface && <section className="flow-assembly-group" aria-label="执行上下文表面">
        <h4><ListChecks size={16} />执行上下文</h4>
        <dl>
          <div><dt>任务状态</dt><dd>{surface.task.status}</dd></div>
          <div><dt>票据状态</dt><dd>{surface.ticket.status}</dd></div>
          <div><dt>前置票据</dt><dd>{surface.ticket.dependencies.length ? surface.ticket.dependencies.join(' · ') : '无'}</dd></div>
          <div><dt>验收条件</dt><dd>{surface.ticket.acceptance.length} 条</dd></div>
          <div><dt>交接结果</dt><dd>{surface.handoffs.length} 项</dd></div>
        </dl>
        {surface.documents.length > 0 && <ul className="flow-assembly-documents" aria-label="上下文资料">
          {surface.documents.map(({ path, selection }) => <li key={`${selection}:${path}`}>{path}</li>)}
        </ul>}
      </section>}
      <section className="flow-assembly-group" aria-label="Agent 配置">
        <h4><Bot size={16} />Agent 配置</h4>
        <dl>
          <div><dt>Agent</dt><dd>{agent}</dd></div>
          {mock && <div><dt>接入方式</dt><dd>{mock.agent.integration}</dd></div>}
          {(mock || runtime?.sandboxMode) && <div><dt>工作区权限</dt><dd>{mock?.agent.workspaceAccess === 'read-only' ? '只读' : '允许写入工作区'}</dd></div>}
        </dl>
      </section>
      <section className="flow-assembly-group" aria-label="模型配置">
        <h4><Cpu size={16} />模型配置</h4>
        <dl>
          <div><dt>提供方</dt><dd>{provider}</dd></div>
          <div><dt>模型</dt><dd>{model}</dd></div>
          {mock && <>
            <div><dt>思考强度</dt><dd>{REASONING_LABELS[mock.model.reasoningEffort]}</dd></div>
            <div><dt>上下文大小</dt><dd>{number.format(mock.model.contextWindowTokens)} tokens</dd></div>
            <div><dt>压缩时机</dt><dd>达到 {number.format(mock.model.compaction.triggerTokens)} tokens 时</dd></div>
            <div><dt>压缩模型</dt><dd>{mock.model.compaction.model}</dd></div>
          </>}
        </dl>
      </section>
      {LIBRARIES.some(({ id }) => resources.get(id)?.length) && <section className="flow-assembly-group" aria-label="从共享库选用">
        <h4><Wrench size={16} />从共享库选用</h4>
        <dl className="flow-assembly-libraries">
          {LIBRARIES.filter(({ id }) => resources.get(id)?.length).map(({ id, label, icon: Icon }) => <div key={id}>
            <dt><Icon size={13} />{label}</dt>
            <dd><ul>{resources.get(id)?.map((item, index) => <li key={`${item}:${index}`}>{item}</li>)}</ul></dd>
          </div>)}
        </dl>
      </section>}
    </div>
  </section>;
}
