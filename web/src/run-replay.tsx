import { ChevronLeft, ChevronRight, GitFork, Pause, Play, Radio } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ExecutionResource } from '../../src/core/resources.ts';
import type { DashboardRun } from '../../src/shared/dashboard.ts';
import { ArchitectureFlow } from './architecture-flow.tsx';
import { isVisualStep, replayStepDuration, replaySteps, resourceAccess } from './replay.ts';
import type { replayFrame } from './replay.ts';
import { ScenarioGuide } from './scenario-guide.tsx';

export function RunReplay({ run, cursor, frame, setCursor, autoPlay }: {
  run: DashboardRun;
  cursor: number | null;
  frame: ReturnType<typeof replayFrame>;
  setCursor: (cursor: number | null) => void;
  autoPlay: boolean;
}) {
  const [playing, setPlaying] = useState(autoPlay && cursor === 0);
  const index = Math.min(cursor ?? run.events.length, run.events.length);
  const steps = useMemo(() => replaySteps(run).filter(isVisualStep), [run]);
  const position = steps.findLastIndex((step) => step.position <= index) + 1;
  const overlapIndex = steps.findIndex((step) => step.parallelMilestone === 'overlap');
  const current = steps[position - 1];
  const nextPosition = steps[position]?.position;
  const stepDuration = replayStepDuration(current);
  const tickets = run.tickets.filter(({ id }) => frame.tickets.has(id));
  const input = run.events.find(({ type }) => type === 'INPUT_RECEIVED')?.payload.preview;
  const assemblyDetail = current?.event.type === 'TASK_BLOCKED' && frame.reason === 'assembly_blocked'
    ? run.events.slice(0, index).findLast(({ type }) => type === 'ASSEMBLY_BLOCKED')?.payload.detail
    : current?.event.type === 'ASSEMBLY_BLOCKED' ? current.event.payload.detail : undefined;
  const resourceWrites = new Map<ExecutionResource, number>();
  for (const step of steps.slice(0, position)) {
    const access = resourceAccess(step);
    if (access?.access !== 'write') continue;
    const count = typeof step.event.payload.count === 'number' ? step.event.payload.count : 1;
    resourceWrites.set(access.resource, (resourceWrites.get(access.resource) ?? 0) + count);
  }

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      if (nextPosition !== undefined) setCursor(nextPosition);
      else if (!run.runnerActive) setPlaying(false);
    }, position === 0 ? 0 : stepDuration);
    return () => clearTimeout(timer);
  }, [playing, nextPosition, position, run.runnerActive, setCursor, stepDuration]);

  function seek(position: number | null) {
    setPlaying(false);
    setCursor(position === null ? null : steps[position - 1]?.position ?? 0);
  }

  function togglePlayback() {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (!current || nextPosition === undefined || cursor === null) setCursor(steps[0]?.position ?? 0);
    setPlaying(true);
  }

  const controls = <div className="replay-controls" role="group" aria-label="回放控制">
      <button className="button button-primary" type="button" disabled={steps.length === 0} onClick={togglePlayback}>
        {playing ? <Pause size={15} /> : <Play size={15} />}{playing ? '暂停' : '播放'}
      </button>
      <button className="button button-secondary replay-step-button" type="button" aria-label="上一步" disabled={position === 0} onClick={() => seek(position - 1)}><ChevronLeft size={16} /></button>
      <button className="button button-secondary replay-step-button" type="button" aria-label="下一步" disabled={nextPosition === undefined} onClick={() => seek(position + 1)}><ChevronRight size={16} /></button>
      <input type="range" min={0} max={steps.length} step={1} value={position} aria-label="回放位置"
        aria-valuetext={`第 ${position} 步，共 ${steps.length} 步`} onChange={(event) => seek(Number(event.target.value))} />
      <span className="replay-position mono">{position} / {steps.length}</span>
      {overlapIndex !== -1 && <button className="button button-secondary" type="button" onClick={() => seek(overlapIndex + 1)}><GitFork size={15} />并行片段</button>}
      <button className="button button-secondary" type="button" aria-pressed={cursor === null} onClick={() => seek(null)}>
        <Radio size={15} />{cursor === null ? (run.runnerActive ? '跟随实时' : '最新状态') : '回到最新'}
      </button>
    </div>;
  return <ArchitectureFlow current={current} attempts={frame.attempts} tickets={tickets} states={frame.tickets} goal={run.task.goal}
      controls={controls} guide={run.task.demo && <ScenarioGuide run={run} frame={frame} steps={steps} current={current} jump={seek} />}
      resolvedAttempt={current?.event.type === 'ASSEMBLY_RESOLVED' ? run.attempts.find(({ id }) => id === current.event.attemptId) : undefined}
      assemblyDetail={typeof assemblyDetail === 'string' ? assemblyDetail : undefined}
      outputTicketId={run.task.outputTicketId} request={typeof input === 'string' ? input : run.task.request?.slice(0, 160)}
      resourceWrites={resourceWrites} playing={playing} live={cursor === null && run.runnerActive} status={frame.status} reason={frame.reason} />
}
