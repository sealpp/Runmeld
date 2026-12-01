import { Check, ChevronDown, ChevronRight, CircleAlert, Clock3, FileCheck, FileText, GitBranch, Layers, ListChecks, LoaderCircle, Pause, RotateCcw, Square, Timer, UserRoundCheck, Zap } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isTerminalTask } from '../../src/core/state-machine.ts';
import type { EventRecord, TicketRecord } from '../../src/core/types.ts';
import type { DashboardRun, PublicAttempt } from '../../src/shared/dashboard.ts';
import { errorText, respondHumanInput, reviewTask, runAction } from './api.ts';
import { EVENT_ACTOR_LABELS, EVENTS, clock, duration, number, reasonText, statusView } from './labels.ts';
import type { RunStatus } from './labels.ts';
import { StatusIcon, TicketStatusKey } from './status-icon.tsx';

function StatusBadge({ status, reason }: { status: RunStatus; reason?: string | null }) {
  const { label, tone } = statusView(status, reason);
  return <span className={`status-badge tone-${tone}`}><span />{label}</span>;
}

export function RunDetail({ run, reconnecting }: { run: DashboardRun; reconnecting: boolean }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [action, setAction] = useState<'cancel' | 'resume' | 'pause' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { task, tickets, attempts, events } = run;
  const finished = isTerminalTask(task.status);
  const activeTicket = tickets.find(({ status }) => status === 'RUNNING' || status === 'VERIFYING' || status === 'WAITING_REVIEW' || status === 'WAITING_INPUT');
  const interestingTicket = attempts.find(({ status }) => status === 'FAILED') ?? attempts.at(-1);
  const fallbackId = activeTicket?.id ?? interestingTicket?.ticketId ?? tickets[0]?.id;
  const selected = tickets.find(({ id }) => id === (selectedId ?? fallbackId));
  const taskReason = reasonText(task.statusReason, attempts);

  async function update(next: 'cancel' | 'resume' | 'pause') {
    setError(null);
    setAction(next);
    try {
      await runAction(task.id, next);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setAction(null);
    }
  }

  return (
    <section className="run-section" data-motion={run.runnerActive ? 'on' : undefined} aria-labelledby="run-title">
      <div className="run-heading">
        <div className="min-w-0">
          <div className="run-kicker"><span title={task.id} className="mono">{task.id.slice(0, 17)}</span><span className="metadata-dot" />版本 {task.version}</div>
          <div className="run-name"><h2 id="run-title">{task.goal}</h2><StatusBadge status={task.status} reason={task.statusReason} /></div>
        </div>
        {!finished && <div className="run-actions">
          {!run.runnerActive && (task.demo && task.status === 'BLOCKED' ? <Link className="button button-secondary" to="/examples">更换输入资料</Link> : <button className="button button-secondary" type="button" disabled={action !== null} onClick={() => { void update('resume'); }}><RotateCcw size={15} /> 尝试恢复</button>)}
          {run.runnerActive && <button className="button button-secondary" type="button" disabled={action !== null} onClick={() => { void update('pause'); }}><Pause size={15} />暂停</button>}
          <button className="button button-secondary" type="button" disabled={action !== null || run.cancelRequested} onClick={() => { void update('cancel'); }}><Square size={14} /> {run.cancelRequested ? '正在取消' : '取消运行'}</button>
        </div>}
      </div>
      {(error || run.runnerError) && <p className="notice notice-danger" role="alert"><CircleAlert size={16} />{error ?? run.runnerError}</p>}
      {reconnecting && <p className="notice" role="status"><LoaderCircle className="spin" size={16} />正在重新连接事件流。页面暂时显示上一次收到的状态。</p>}
      {taskReason && !error && <p className={`notice ${task.status === 'FAILED' ? 'notice-danger' : ''}`} role="status"><CircleAlert size={16} />{taskReason}</p>}

      <RunMetrics run={run} />

      {run.humanAssignments.filter(({ status }) => status === 'PENDING').map((assignment) => <HumanReview key={assignment.id} taskId={task.id} assignment={assignment} onError={setError} />)}

      <div className="run-grid">
        <div className="min-w-0 space-y-4">
          <section className="panel ticket-panel" aria-labelledby="ticket-flow-title">
            <header className="panel-header">
              <div className="panel-heading"><GitBranch size={18} /><h3 id="ticket-flow-title">Ticket 依赖</h3></div>
              <span className="panel-meta">{tickets.some(({ spec }) => spec.mock?.parallelReadOnly) ? '只读票据可并行' : '串行调度'}</span>
            </header>
            <ol className="ticket-list">
              {tickets.map((ticket) => (
                <TicketNode key={ticket.id} ticket={ticket} attemptCount={attempts.filter(({ ticketId }) => ticketId === ticket.id).length}
                  selected={selected?.id === ticket.id} select={() => setSelectedId(ticket.id)} />
              ))}
            </ol>
            <TicketStatusKey />
          </section>
          {selected && <TicketInspector ticket={selected} run={run} />}
        </div>

        <Timeline events={events} live={run.runnerActive} />
      </div>
    </section>
  );
}

function HumanReview({ taskId, assignment, onError }: {
  taskId: string; assignment: DashboardRun['humanAssignments'][number]; onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState('');
  async function decide(decision: 'approve' | 'retry' | 'cancel') {
    setBusy(true);
    onError(null);
    try { await reviewTask(taskId, assignment.id, decision); }
    catch (failure) { onError(errorText(failure)); }
    finally { setBusy(false); }
  }
  async function submitInput() {
    if (!response.trim()) return;
    setBusy(true);
    onError(null);
    try { await respondHumanInput(taskId, assignment.id, response.trim()); setResponse(''); }
    catch (failure) { onError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <section className="panel review-callout" aria-label="等待用户审核">
    <header className="panel-header"><div className="panel-heading"><UserRoundCheck size={18} /><h3>等待用户审核</h3></div><span className="panel-meta mono">{assignment.ticketId}</span></header>
    <div className="inspector-body"><p>{assignment.question}</p>{assignment.kind === 'input' ? <div className="review-response-form">
      <label>补充输入<textarea value={response} onChange={(event) => setResponse(event.target.value)} maxLength={8000} rows={3} /></label>
      <button className="button button-primary" type="button" disabled={busy || !response.trim()} onClick={() => { void submitInput(); }}><Check size={15} />提交并继续</button>
    </div> : <div className="run-actions">
      <button className="button button-primary" type="button" disabled={busy} onClick={() => { void decide('approve'); }}><Check size={15} />通过</button>
      <button className="button button-secondary" type="button" disabled={busy} onClick={() => { void decide('retry'); }}><RotateCcw size={15} />重试</button>
      <button className="button button-secondary" type="button" disabled={busy} onClick={() => { void decide('cancel'); }}><Square size={14} />取消</button>
    </div>}</div>
  </section>;
}

function RunMetrics({ run }: { run: DashboardRun }) {
  const { task, tickets, attempts } = run;
  const completed = tickets.filter(({ status }) => status === 'COMPLETED').length;
  const reported = attempts.reduce((total, item) => total + (item.usage?.totalTokens ?? 0), 0);
  const unknown = attempts.filter(({ startedAt, endedAt, usage }) => startedAt !== null && endedAt !== null && usage?.totalTokens == null).length;
  const began = attempts.find(({ startedAt }) => startedAt !== null)?.startedAt ?? null;
  const ended = run.runnerActive ? null : task.updatedAt;
  const tokenLabel = run.profiles.some(({ runtime }) => runtime) ? '已报告执行 Token' : '已报告模拟 Token';
  const metrics = [
    { title: 'Ticket 完成', value: completed, limit: tickets.length, icon: ListChecks },
    { title: '执行尝试', value: attempts.length, limit: task.budget.maxAttempts, icon: Layers },
    { title: tokenLabel, value: number.format(reported), limit: task.budget.maxTokens && number.format(task.budget.maxTokens), icon: Zap },
    { title: '执行耗时', value: run.runnerActive ? '进行中' : duration(began, ended), icon: Timer },
  ];

  return <dl className="metrics" aria-label="运行指标">
    {metrics.map(({ title, value, limit, icon: Icon }) => <div key={title} className="metric panel">
      <dt><Icon size={16} />{title}</dt>
      <dd>{value}{limit !== undefined && <span> / {limit}</span>}</dd>
      {title === tokenLabel && unknown > 0 && <p className="metric-note">另有 {unknown} 次用量未知</p>}
    </div>)}
  </dl>;
}

function TicketNode({ ticket, attemptCount, selected, select }: {
  ticket: TicketRecord; attemptCount: number; selected: boolean; select: () => void;
}) {
  const { id, spec, status, statusReason } = ticket;
  return <li className="ticket-row">
    <button type="button" className="ticket-node" aria-pressed={selected} onClick={select}>
      <StatusIcon status={status} reason={statusReason} />
      <span className="node-content">
        <span className="node-title">{spec.objective}</span>
        <span className="node-meta"><span className="mono">{id}</span><span className="metadata-dot" />{spec.dependencies.length ? `依赖 ${spec.dependencies.join('、')}` : '无前置依赖'}</span>
      </span>
      <span className="node-attempts">{attemptCount > 0 && `${attemptCount} 次尝试`}</span>
      <ChevronRight size={16} className="node-chevron" />
    </button>
  </li>;
}

function TicketInspector({ ticket, run }: { ticket: TicketRecord; run: DashboardRun }) {
  const attempts = run.attempts.filter(({ ticketId }) => ticketId === ticket.id);
  const reason = reasonText(ticket.statusReason);
  const provider = run.profiles.some(({ runtime }) => runtime);
  const evidence = attempts.at(-1)?.result?.evidence ?? [];
  return <section className="panel ticket-inspector" aria-labelledby="inspector-title">
    <header className="panel-header">
      <div className="panel-heading"><FileCheck size={18} /><h3 id="inspector-title">Ticket 详情</h3></div>
      <span className="panel-meta mono">{ticket.id}</span>
    </header>
    <div className="inspector-body">
      {reason && <p className="inspector-reason">{reason}</p>}
      <h4>验收条件</h4>
      <ul className="criteria">
        {ticket.spec.acceptance.map((criterion) => {
          const reports = evidence.filter(({ criterionId }) => criterionId === criterion.id);
          const hasResult = attempts.at(-1)?.result?.status === 'succeeded';
          const passed = reports.length > 0 && reports.every((item) => item.passed);
          const mark = provider ? '任务要求' : passed ? '有通过证据' : hasResult ? '缺少通过证据' : '等待执行结果';
          return <li key={criterion.id}>
            {provider ? <FileCheck size={16} /> : passed ? <Check size={16} /> : hasResult ? <CircleAlert size={16} /> : <Clock3 size={16} />}
            <span>{criterion.description}</span><small>{mark}</small>
          </li>;
        })}
      </ul>
      <h4>执行尝试</h4>
      {attempts.length === 0 ? <p className="muted">还没有执行尝试。</p> : <div className="attempt-list">
        {attempts.map((attempt) => <Attempt key={attempt.id} attempt={attempt} run={run} />)}
      </div>}
    </div>
  </section>;
}

function Attempt({ attempt, run }: { attempt: PublicAttempt; run: DashboardRun }) {
  const decision = run.decisions.find(({ approvedCandidateId }) => approvedCandidateId === `${attempt.ticketId}:${attempt.attemptNo}:${attempt.profile.id}`);
  const effect = run.effects.find(({ attemptId }) => attemptId === attempt.id);
  const tokens = attempt.usage?.totalTokens;
  const runtime = attempt.profile.runtime;
  return <details className="attempt">
    <summary>
      <span className="attempt-title"><strong>尝试 {attempt.attemptNo}</strong><code>{attempt.profile.id}</code></span>
      <StatusIcon status={attempt.status} /><ChevronDown className="details-chevron" size={15} />
    </summary>
    <div className="attempt-body">
      <dl className="attempt-facts">
        <div><dt>Session</dt><dd className="mono">{attempt.result?.nativeSessionId ?? attempt.sessionId}</dd></div>
        {runtime && <div><dt>模型</dt><dd className="mono">{attempt.result?.reportedModel ?? runtime.model}</dd></div>}
        <div><dt>派发记录</dt><dd className="mono">{effect?.status ?? '—'}</dd></div>
        <div><dt>{runtime ? 'Token' : '模拟 Token'}</dt><dd>{typeof tokens === 'number' ? number.format(tokens) : '未知'}</dd></div>
        <div><dt>耗时</dt><dd>{duration(attempt.startedAt, attempt.endedAt)}</dd></div>
        {decision && <div><dt>调度</dt><dd>{decision.outcome === 'accepted' ? '通过规则校验' : '回退至可用配置'} · {decision.candidates.length} 个候选</dd></div>}
      </dl>
      {run.task.demo && attempt.result && <p>{attempt.result.summary}</p>}
      {attempt.errorCode && <p className="attempt-reason">{runtime && attempt.result?.summary ? attempt.result.summary : reasonText(attempt.errorCode)}</p>}
      {attempt.result?.artifacts.map((artifact, index) => <div className="artifact" key={`${artifact.uri}:${index}`}><FileText size={14} /><code>{artifact.uri}</code></div>)}
    </div>
  </details>;
}

function Timeline({ events, live }: { events: EventRecord[]; live: boolean }) {
  const [showAll, setShowAll] = useState(false);
  const shown = (showAll ? [...events] : events.filter(({ type }) => EVENTS[type].key)).reverse();
  return <section className="panel timeline-panel" aria-labelledby="timeline-title">
    <header className="panel-header">
      <div className="panel-heading"><Clock3 size={18} /><h3 id="timeline-title">执行时间线</h3></div>
      <span className={`panel-meta feed-state${live ? ' is-live' : ''}`}><span />{live ? '实时更新' : '已持久化'}</span>
    </header>
    <div className="timeline-tools">
      <div className="segments segments-small" role="group" aria-label="筛选事件">
        <button type="button" aria-pressed={!showAll} onClick={() => setShowAll(false)}>关键事件</button>
        <button type="button" aria-pressed={showAll} onClick={() => setShowAll(true)}>全部</button>
      </div>
      <span>{shown.length} / {events.length} 条 · 最新在上</span>
    </div>
    <ol className="timeline-list">
      {shown.map((event) => {
        const view = EVENTS[event.type];
        const reason = event.payload.reason;
        const reasons = event.payload.reasons;
        const detail = typeof reason === 'string' ? reasonText(reason)
          : Array.isArray(reasons) ? reasons.map((item) => reasonText(String(item))).join(' ') : null;
        return <li key={event.seq} className={`event tone-${view.tone}`}>
          <span className="event-dot" />
          <details>
            <summary className="event-summary">
              <span className="event-text">
                <span className="event-title">{view.label}</span>
                <span className="event-meta">{event.ticketId && <code>{event.ticketId}</code>}<span title={event.source}>{EVENT_ACTOR_LABELS[event.actor]}</span>{detail && <span>{detail}</span>}</span>
              </span>
              <time dateTime={event.createdAt}>{clock.format(new Date(event.createdAt))}</time><ChevronDown className="details-chevron" size={13} />
            </summary>
            <div className="event-body"><code>#{event.seq} {event.type}</code><pre>{JSON.stringify(event.payload, null, 2)}</pre></div>
          </details>
        </li>;
      })}
    </ol>
    {shown.length === 0 && <p className="timeline-empty">等待首条事件。</p>}
  </section>;
}
