import { BookOpenCheck, FileBox, GitFork, History, Monitor, Play, ReceiptText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { TaskRecord } from '../../src/core/types.ts';
import { DEMO_SCENARIOS } from '../../src/shared/dashboard.ts';
import type { DemoScenario } from '../../src/shared/dashboard.ts';
import { errorText, listExamples, startDemo } from './api.ts';
import { statusView } from './labels.ts';

const ICONS = { workshop: Monitor, research: BookOpenCheck, invoices: ReceiptText };

export function Examples() {
  const [active, setActive] = useState<DemoScenario | 'parallel' | null>(null);
  const [conditions, setConditions] = useState<Partial<Record<DemoScenario, string>>>({});
  const [history, setHistory] = useState<TaskRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    const controller = new AbortController();
    listExamples(controller.signal).then(setHistory).catch((failure) => {
      if (!controller.signal.aborted) setError(errorText(failure));
    });
    return () => controller.abort();
  }, []);

  async function launch(scenario: DemoScenario, variant: string) {
    setActive(scenario);
    setError(null);
    try {
      const { task } = await startDemo(scenario, variant);
      navigate(`/examples/runs/${task.id}?play=1`);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setActive(null);
    }
  }
  async function parallel() {
    setActive('parallel'); setError(null);
    try {
      const results = await Promise.allSettled([startDemo('research', 'full'), startDemo('workshop', 'weekend')]);
      const failures = results.filter((result) => result.status === 'rejected');
      if (failures.length) setError(`已启动 ${results.length - failures.length} 个场景。${errorText(failures[0]!.reason)}`);
      else navigate('/examples/cluster');
    } finally { setActive(null); }
  }
  return <div className="main-content examples-page">
    <div className="page-heading"><div><h1>场景演示</h1><p>选一份委托和输入资料，运行后可以沿任务回放每次交接。计划、模型和检索资料均为本地预设。</p></div></div>
    {error && <p className="notice notice-danger" role="alert">{error}</p>}
    <section className="panel parallel-scenario"><GitFork size={22} /><div><h2>跨任务并行演示</h2><p>同时运行工作坊开发与数据库调研，观察两项任务如何各自派发票据。</p></div>
      <Link to="/examples/cluster" className="text-link">查看演示运行区</Link><button className="button button-primary" type="button" disabled={active !== null} onClick={() => void parallel()}><Play size={15} />{active === 'parallel' ? '启动中' : '启动并行演示'}</button></section>
    <div className="scenario-cards">{DEMO_SCENARIOS.map(({ id, category, label, request, deliverable, variants }) => {
      const Icon = ICONS[id];
      const variant = conditions[id] ?? variants[0].id;
      const latest = history.find((task) => task.demo?.scenario === id && task.demo.variant === variant);
      return <section className="panel scenario-card" key={id} aria-labelledby={`scenario-${id}`}>
        <header><span className="scenario-category"><Icon size={17} />{category}</span><h2 id={`scenario-${id}`}>{label}</h2></header>
        <p className="scenario-request">{request}</p>
        <p className="scenario-delivery"><FileBox size={15} />{deliverable}</p>
        <div className="scenario-input">{variants.length > 1 ? <label htmlFor={`condition-${id}`}>输入条件</label> : <small>输入条件</small>}
          {variants.length > 1 ? <select id={`condition-${id}`} value={variant} onChange={(event) => setConditions({ ...conditions, [id]: event.target.value })}>
            {variants.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select> : <span>{variants[0].label}</span>}
        </div>
        <footer><button className="button button-primary" type="button" disabled={active !== null} onClick={() => { void launch(id, variant); }}>
          <Play size={15} />{active === id ? '正在启动' : '运行场景'}</button>
          {latest && <Link className="text-link" to={`/examples/runs/${latest.id}`}><History size={14} />上次运行 · {statusView(latest.status).label}</Link>}
        </footer>
      </section>;
    })}</div>
  </div>;
}
