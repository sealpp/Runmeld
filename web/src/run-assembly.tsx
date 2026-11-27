import { Bot } from 'lucide-react';
import type { EventRecord } from '../../src/core/types.ts';
import type { PublicAttempt } from '../../src/shared/dashboard.ts';
import { eventLabel, number } from './labels.ts';
import { StatusIcon } from './status-icon.tsx';

export function RunAssembly({ ticketId, attempts, events }: {
  ticketId: string | undefined;
  attempts: PublicAttempt[];
  events: EventRecord[];
}) {
  const selected = attempts.filter((attempt) => attempt.ticketId === ticketId);
  return <section className="panel assembly-panel" aria-label="执行配置">
    <header className="panel-header"><div className="panel-heading"><Bot size={18} /><h2>Agent 组装</h2></div><span className="panel-meta mono">{ticketId}</span></header>
    <div className="assembly-body">
      {selected.length > 0 ? selected.map((attempt) => <AssemblyAttempt key={attempt.id} attempt={attempt}
        activity={events.filter((event) => event.attemptId === attempt.id && event.type === 'AGENT_ACTIVITY')} />)
        : <p className="muted">{ticketId ? '这张票在当前时点尚未分配执行配置。' : '选择一张票查看执行配置。'}</p>}
    </div>
  </section>;
}

function AssemblyAttempt({ attempt, activity }: { attempt: PublicAttempt; activity: EventRecord[] }) {
  const runtime = attempt.profile.runtime;
  const session = activity.findLast(({ payload }) => typeof payload.sessionId === 'string')?.payload.sessionId;
  const tokens = attempt.usage?.totalTokens;
  const role = runtime?.role === 'coding' ? '代码交付' : runtime?.role === 'review' ? '评审' : '写作';
  return <div className="assembly-attempt">
    <div className="assembly-label"><strong>尝试 {attempt.attemptNo}</strong><StatusIcon status={attempt.status} /></div>
    <dl className="assembly-fields">
      <div><dt>执行器</dt><dd>{runtime?.adapter === 'codex' ? 'Codex SDK' : runtime ? 'OpenAI 兼容' : 'Mock'} · {attempt.profile.id}</dd></div>
      {runtime && <>
        <div><dt>职责</dt><dd>{role}</dd></div>
        <div><dt>配置模型</dt><dd><code>{runtime.model}</code></dd></div>
        {attempt.result?.reportedModel && <div><dt>返回模型</dt><dd><code>{attempt.result.reportedModel}</code></dd></div>}
        <div><dt>端点</dt><dd><code>{runtime.baseUrl}</code></dd></div>
        <div><dt>工具</dt><dd>{runtime.tools.length ? runtime.tools.map((tool) => tool === 'workspace files' ? '工作区文件' : tool).join(' · ') : '文本生成'}</dd></div>
        {runtime.sandboxMode && <div><dt>权限</dt><dd><code>{runtime.sandboxMode}</code></dd></div>}
      </>}
      <div><dt>Session</dt><dd><code>{typeof session === 'string' ? session : attempt.result?.nativeSessionId ?? attempt.sessionId}</code></dd></div>
      <div><dt>Token</dt><dd>{tokens == null ? '未报告' : `${number.format(tokens)}${attempt.usage?.estimated ? '（模拟）' : ''}`}</dd></div>
    </dl>
    {attempt.status === 'FAILED' && attempt.result && <p className="attempt-reason">{attempt.result.summary}</p>}
    {activity.length > 0 && <details className="assembly-activity"><summary>活动记录 · {activity.length}</summary>
      <ul>{activity.map((event) => <li key={event.seq}>{eventLabel(event)}</li>)}</ul>
    </details>}
  </div>;
}
