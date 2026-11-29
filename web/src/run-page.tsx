import { ArrowLeft, Clock3, Download, GitBranch, ListChecks, LoaderCircle, Pause, RotateCcw, Square } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { isTerminalTask } from '../../src/core/state-machine.ts';
import type { TicketRecord } from '../../src/core/types.ts';
import type { DashboardRun } from '../../src/shared/dashboard.ts';
import { DEMO_SCENARIOS } from '../../src/shared/dashboard.ts';
import { downloadUrl, errorText, runAction, useRun } from './api.ts';
import { interruptionDetail, reasonText, statusView } from './labels.ts';
import { dispatchedDependencies, replayFrame, replaySteps } from './replay.ts';
import { RunAssembly } from './run-assembly.tsx';
import { RunDetail } from './run-detail.tsx';
import { RunReplay } from './run-replay.tsx';
import { TaskGraph } from './task-graph.tsx';

type RunView = 'graph' | 'list' | 'replay';

export function RunPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const chat = params.get('chat');
  const origin = params.get('from');
  const requestedView = params.get('view');
  const view = requestedView === 'graph' || requestedView === 'list' ? requestedView : 'replay';
  return <div className="main-content run-page">
    {id && <RunRecord key={id} id={id} view={view} chat={chat} origin={origin} autoPlay={params.get('play') === '1'} startAtParallel={params.get('at') === 'parallel'} setView={(next) => {
      const updated = new URLSearchParams(params);
      if (next === 'replay') updated.delete('view');
      else updated.set('view', next);
      setParams(updated, { replace: true });
    }} />}
  </div>;
}

function RunRecord({ id, view, chat, origin, autoPlay, startAtParallel, setView }: { id: string; view: RunView; chat: string | null; origin: string | null; autoPlay: boolean; startAtParallel: boolean; setView: (view: RunView) => void }) {
  const { run, reconnecting, error } = useRun(id);
  const location = useLocation();
  const [selectedCursor, setCursor] = useState<number | null | undefined>(startAtParallel ? undefined : autoPlay ? 0 : null);
  const [selection, select] = useState<string>();
  const [action, setAction] = useState<'resume' | 'pause' | 'cancel' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function control(next: 'resume' | 'pause' | 'cancel') {
    setAction(next);
    setActionError(null);
    try { await runAction(id, next); }
    catch (failure) { setActionError(errorText(failure)); }
    finally { setAction(null); }
  }

  const scenario = DEMO_SCENARIOS.find(({ id }) => id === run?.task.demo?.scenario);
  const focus = `?highlight=${encodeURIComponent(id)}`;
  let backTo = `/${focus}`, backLabel = '返回集群总览';
  if (scenario || origin === 'examples') {
    backTo = origin === 'examples' ? `/examples/cluster${focus}` : '/examples'; backLabel = '返回场景演示';
  } else if (chat) {
    backTo = `/chats/${encodeURIComponent(chat)}`; backLabel = '返回输入记录';
  } else if (run?.task.channelId && origin !== 'cluster') {
    backTo = `/channels/${encodeURIComponent(run.task.channelId)}${focus}&panel=tasks`; backLabel = '返回项目频道';
  }
  const back = <Link className="text-link page-back" to={backTo}><ArrowLeft size={15} />{backLabel}</Link>;
  if (error) return <>{back}<p className="notice notice-danger" role="alert">{error}</p></>;
  if (!run) return <>{back}<p className="chat-status"><LoaderCircle className="spin" size={16} />正在读取运行记录</p></>;
  const actualRun = run.profiles.some(({ runtime }) => runtime);
  const exampleRun = Boolean(scenario || !actualRun);
  if (exampleRun !== location.pathname.startsWith('/examples/')) {
    return <Navigate replace to={`${exampleRun ? '/examples' : ''}/runs/${encodeURIComponent(id)}${location.search}`} />;
  }
  const cursor = selectedCursor === undefined ? replaySteps(run).find((step) => step.parallelMilestone === 'overlap')?.position ?? null : selectedCursor;
  const index = view === 'list' ? run.events.length : Math.min(cursor ?? run.events.length, run.events.length);
  const frame = replayFrame(run, index);
  const taskStatus = statusView(frame.status, frame.reason);
  const outputTicket = run.tickets.find(({ id }) => id === run.task.outputTicketId);
  const finished = isTerminalTask(run.task.status);
  const resultReady = (scenario ? frame.status : run.task.status) === 'COMPLETED' && Boolean(run.task.outputTicketId);
  const variant = scenario?.variants.find(({ id }) => id === run.task.demo?.variant);
  return <>
    {back}
    <div className="page-heading run-page-heading">
      <div><h1>{scenario ? run.task.goal : '任务运行'}</h1><p>{scenario ? run.task.request : run.task.goal}</p></div>
      <div className="run-actions">
        {resultReady && <a className="button button-secondary" href={downloadUrl(id)} download><Download size={15} />下载交付物</a>}
        {!finished && !run.runnerActive && view !== 'list' && (scenario && run.task.status === 'BLOCKED' ? <Link className="button button-secondary" to="/examples">更换输入资料</Link> : <button type="button" className="button button-secondary" disabled={action !== null} onClick={() => { void control('resume'); }}><RotateCcw size={15} />继续</button>)}
        {!finished && run.runnerActive && view !== 'list' && <button type="button" className="button button-secondary" disabled={action !== null} onClick={() => { void control('pause'); }}><Pause size={14} />{action === 'pause' ? '正在暂停' : '暂停'}</button>}
        {!finished && view !== 'list' && <button type="button" className="button button-secondary" disabled={run.cancelRequested || action !== null} onClick={() => { void control('cancel'); }}><Square size={14} />{run.cancelRequested ? '正在停止' : '停止'}</button>}
      </div>
    </div>
    {(actionError || run.runnerError || reconnecting) && <p className="notice" role="status">{actionError ?? run.runnerError ?? '正在重连事件流。'}</p>}
    <div className="run-tabbar">
      <div className="segments" role="group" aria-label="运行视图">
        {([{ type: 'replay', label: '架构回放', icon: Clock3 }, { type: 'list', label: '票据清单', icon: ListChecks }, { type: 'graph', label: '依赖图', icon: GitBranch }] as const)
          .filter(({ type }) => type !== 'graph' || view === 'graph' || needsDependencyGraph(run.tickets))
          .map(({ type, label, icon: Icon }) => <button key={type} type="button" aria-pressed={view === type} onClick={() => setView(type)}><Icon size={15} />{label}</button>)}
      </div>
      <div className="run-view-indicator">
        {view !== 'replay' && <span className={`status-badge tone-${taskStatus.tone}`}><span />{taskStatus.label}</span>}
        {actualRun ? <span className="mode-chip">{outputTicket?.spec.requiredCapabilities.includes('code') ? '代码项目 · ZIP' : '主题内容 · Markdown'}</span>
          : <span className="mode-chip">{variant ? `本地模拟 · ${variant.label}` : '模拟执行'}</span>}
      </div>
    </div>
    {view === 'list' && <RunDetail run={run} reconnecting={reconnecting} />}
    {view === 'replay' && <RunReplay run={run} cursor={cursor} frame={frame} setCursor={setCursor} autoPlay={autoPlay} />}
    {view === 'graph' && <DependencyView run={run} index={index} live={cursor === null && run.runnerActive} frame={frame} selection={selection} select={select} latest={() => setCursor(null)} />}
  </>;
}

function DependencyView({ run, index, live, frame, selection, select, latest }: {
  run: DashboardRun;
  index: number;
  live: boolean;
  frame: ReturnType<typeof replayFrame>;
  selection?: string;
  select: (id: string) => void;
  latest: () => void;
}) {
  const events = run.events.slice(0, index);
  const step = replaySteps(run)[index - 1];
  const tickets = run.tickets.filter(({ id }) => frame.tickets.has(id));
  const activeTicket = tickets.find(({ id }) => id === step?.ticketId);
  const selected = selection && frame.tickets.has(selection) ? selection : activeTicket?.id ?? frame.attempts.at(-1)?.ticketId ?? tickets[0]?.id;
  const attemptCounts = new Map<string, number>();
  for (const { ticketId } of frame.attempts) attemptCounts.set(ticketId, (attemptCounts.get(ticketId) ?? 0) + 1);
  return <>
    <div className="graph-layout" data-motion={live ? 'on' : undefined}>
      <section className="panel graph-panel" aria-label="任务图">
        <header className="panel-header">
          <div className="panel-heading"><GitBranch size={18} /><h2>任务依赖</h2></div>
          {index < run.events.length ? <button type="button" className="text-link" onClick={latest}>第 {index} 步 · 回到最新</button>
            : <span className="panel-meta">{tickets.length} 张票</span>}
        </header>
        {tickets.length > 0 ? <TaskGraph key={tickets.map(({ id }) => id).join(':')} tickets={tickets} states={frame.tickets} selected={selected} select={select}
          active={activeTicket?.id} handoffs={dispatchedDependencies(step, activeTicket)} attemptCounts={attemptCounts} outputTicketId={run.task.outputTicketId} live={live} />
          : <p className="trace-empty">这个时点的计划尚未发布。</p>}
      </section>
      <RunAssembly ticketId={selected} attempts={frame.attempts} events={events} />
    </div>
    {frame.reason && <p className="notice" role="status">{(frame.status === 'BLOCKED' && interruptionDetail(events)) || reasonText(frame.reason, frame.attempts)}</p>}
  </>;
}

function needsDependencyGraph(tickets: TicketRecord[]): boolean {
  if (tickets.length >= 5 || tickets.filter(({ spec }) => spec.dependencies.length === 0).length > 1) return true;
  const dependencies = tickets.flatMap(({ spec }) => spec.dependencies);
  return tickets.some(({ spec }) => spec.dependencies.length > 1) || new Set(dependencies).size !== dependencies.length;
}
