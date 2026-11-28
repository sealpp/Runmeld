import { ChevronRight, FlaskConical, Network, PencilLine, Radio, Settings2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import logo from '../../assets/logo.svg';
import type { ProviderSettings } from '../../src/shared/dashboard.ts';
import { getSettings, useCluster } from './api.ts';
import { ClusterWorkspace } from './cluster-workspace.tsx';
import { Examples } from './examples.tsx';
import { SettingsPage } from './settings.tsx';

const RunPage = lazy(() => import('./run-page.tsx').then(({ RunPage }) => ({ default: RunPage })));

export function App() {
  const [settings, setSettings] = useState<ProviderSettings | null>(null);
  const feed = useCluster();
  const location = useLocation();
  const clusterPage = location.pathname === '/' || location.pathname.startsWith('/chats/');
  const defaultPanel = location.pathname.startsWith('/chats/') ? 'input' : 'tasks';
  const showInput = (new URLSearchParams(location.search).get('panel') ?? defaultPanel) === 'input';
  const surface = clusterPage ? '集群总览' : location.pathname.startsWith('/runs/') ? '单任务运行' : location.pathname === '/settings' ? '服务商设置' : '场景演示';

  useEffect(() => {
    const controller = new AbortController();
    void getSettings(controller.signal).then((value) => {
      if (!controller.signal.aborted) setSettings(value);
    }).catch(() => {});
    return () => {
      controller.abort();
    };
  }, []);

  return <div className="shell product-shell">
    <aside className="sidebar product-sidebar" aria-label="工作区导航">
      <Link className="brand" to="/" aria-label="Runmeld 首页"><span className="brand-mark"><img src={logo} alt="" /></span><span>Runmeld</span></Link>
      <nav className="main-nav" aria-label="集群导航"><div className="nav-caption">工作台</div>
        <Link className={`nav-link${clusterPage && !showInput ? ' is-current' : ''}`} aria-current={clusterPage && !showInput ? 'page' : undefined} to="/"><Network size={17} />集群总览</Link>
        <Link className={`nav-link${clusterPage && showInput ? ' is-current' : ''}`} aria-current={clusterPage && showInput ? 'page' : undefined} to="/?panel=input"><PencilLine size={17} />统一输入</Link>
      </nav>
      <nav className="product-nav" aria-label="偏好与示例">
        <NavLink className="nav-link" to="/examples"><FlaskConical size={16} />场景演示</NavLink>
        <NavLink className="nav-link" to="/settings"><Settings2 size={16} />服务商设置</NavLink>
      </nav>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="topbar-context"><Link to="/">工作台</Link><ChevronRight size={13} /><strong>{surface}</strong></div>
        <Link to="/" className={`topbar-status cluster-connection${feed.error ? ' is-offline' : ''}`}><Radio size={14} />{feed.error ? '集群状态暂不可用' : !feed.snapshot ? '正在连接' : `实时集群 · ${feed.snapshot.items.reduce((total, item) => total + (item.kind === 'task' ? item.executors.length : 0), 0)} 个活跃执行器`}</Link>
      </header>
      <main id="main-content">
        <Routes>
          <Route index element={<ClusterWorkspace settings={settings} feed={feed} />} />
          <Route path="/chats/:id" element={<ClusterWorkspace settings={settings} feed={feed} />} />
          <Route path="/settings" element={<SettingsPage onSaved={setSettings} />} />
          <Route path="/runs/:id" element={<Suspense fallback={<p className="main-content" role="status">正在读取运行视图</p>}><RunPage /></Suspense>} />
          <Route path="/examples" element={<Examples />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  </div>;
}
