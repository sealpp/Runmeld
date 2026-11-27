import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { TicketRecord } from '../../src/core/types.ts';
import type { DashboardRun } from '../../src/shared/dashboard.ts';
import { eventLabel, reasonText } from './labels.ts';
import type { ReplayStep, replayFrame } from './replay.ts';

function chapterLabel(step: ReplayStep, ticket?: TicketRecord) {
  if (step.parallelMilestone === 'overlap') return '查看 Executor 并行执行';
  if (step.parallelMilestone === 'join') return '查看分支产物汇合';
  switch (step.event.type) {
    case 'TASK_CREATED': return '查看计划和票据';
    case 'VERIFICATION_PASSED': return ticket?.spec.objective;
    case 'VERIFICATION_FAILED': return '查看未通过的验收';
    case 'VERIFICATION_UNKNOWN': return '查看缺少的凭据';
    case 'ATTEMPT_ASSIGNED': return Number(step.event.payload.attemptNo) > 1 ? '查看重试的执行配置' : undefined;
    case 'TASK_COMPLETED': return '查看最终交付';
    case 'TASK_FAILED': return '查看停止原因';
    case 'TASK_BLOCKED': return '查看暂缓原因';
  }
}

function receiptAt(frame: ReturnType<typeof replayFrame>, step: ReplayStep | undefined, outputTicketId?: string) {
  if (step?.event.type === 'TASK_COMPLETED') return frame.attempts.findLast(({ ticketId }) => ticketId === outputTicketId)?.result;
  if (step?.event.type === 'TASK_BLOCKED') {
    return frame.attempts.findLast(({ ticketId, result }) => frame.tickets.get(ticketId)?.status === 'BLOCKED' && result?.unresolvedIssues.length)?.result;
  }
  return frame.attempts.find(({ id }) => id === step?.event.attemptId)?.result;
}

export function ScenarioGuide({ run, frame, steps, current, jump }: {
  run: DashboardRun;
  frame: ReturnType<typeof replayFrame>;
  steps: ReplayStep[];
  current?: ReplayStep;
  jump: (index: number) => void;
}) {
  const byId = new Map(run.tickets.map((ticket) => [ticket.id, ticket]));
  const chapters = steps.flatMap((step, index) => {
    const label = chapterLabel(step, byId.get(step.ticketId ?? ''));
    return label ? [{ step, index, label }] : [];
  });
  const ticket = byId.get(current?.ticketId ?? '');
  const event = current?.event;
  const result = receiptAt(frame, current, run.task.outputTicketId);
  const output = result?.output;
  let detail = result?.summary ?? ticket?.spec.objective ?? (event ? eventLabel(event) : '等待接收委托。');
  if (event?.type === 'AGENT_ACTIVITY' && typeof event.payload.summary === 'string') detail = event.payload.summary;
  if (ticket && (event?.type === 'TICKET_BLOCKED' || event?.type === 'ATTEMPT_STARTED')) {
    const inputs = ticket.spec.dependencies.filter((id) => event.type === 'ATTEMPT_STARTED' || frame.tickets.get(id)?.status !== 'COMPLETED');
    const names = inputs.map((id) => `「${byId.get(id)?.spec.objective ?? id}」`).join('和');
    if (names) detail = `「${ticket.spec.objective}」${event.type === 'TICKET_BLOCKED' ? '正在等待' : '已收到'}${names}的产物。`;
  }
  if (event?.type === 'TASK_FAILED') {
    const next = run.tickets.find(({ id }) => frame.tickets.get(id)?.status === 'READY');
    detail = `${reasonText(frame.reason) ?? '任务已停止。'}${next ? `「${next.spec.objective}」尚未派发。` : ''}`;
  }
  if (current?.parallelMilestone === 'overlap') {
    detail = frame.attempts.flatMap((attempt, index) => attempt.status === 'RUNNING'
      ? [`Executor #${index + 1} 正在${byId.get(attempt.ticketId)?.spec.objective ?? attempt.ticketId}`] : []).join('，') + '。';
  }
  const selected = chapters.find(({ step }) => step.position === current?.position);
  return <section className="scenario-guide" aria-label="场景回放导读">
    <label>关键片段<select aria-label="跳到关键片段" value={selected?.index ?? ''} onChange={(event) => jump(Number(event.target.value) + 1)}>
      <option value="" disabled>选择片段</option>
      {chapters.map(({ index, label }) => <option key={index} value={index}>第 {index + 1} 步 · {label}</option>)}
    </select></label>
    <p>{detail}</p>
    {output && <details key={current?.ticketId ?? event?.type}><summary>{event?.type !== 'TASK_COMPLETED' ? '查看本次产物与验收证据' : result.artifacts.length ? '查看交付文件与验收记录' : '预览交付文档'}</summary>
      <div className="scenario-output markdown-delivery">
        {output.startsWith('{') || output.startsWith('[') ? <pre>{output}</pre> : <Markdown remarkPlugins={[remarkGfm]}>{output}</Markdown>}
        {result.evidence.map((entry) => <p key={entry.criterionId}><strong>{entry.passed ? '通过' : '未通过'}</strong> · {entry.detail}</p>)}
        {result.artifacts.length > 0 && <p>项目文件 · {result.artifacts.map(({ uri }) => uri).join('、')}</p>}
      </div>
    </details>}
  </section>;
}
