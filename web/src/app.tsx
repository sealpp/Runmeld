import { ChevronRight, FlaskConical, Hash, Plus, Radio, Settings2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useMatch, useNavigate, useParams } from 'react-router-dom';
import logo from '../../assets/logo.svg';
import { DEMO_CHANNEL } from '../../src/shared/dashboard.ts';
import type { ChannelSummary, ProviderSettings } from '../../src/shared/dashboard.ts';
import { errorText, getSettings, listChannels, readConversation, useCluster } from './api.ts';
import { ChannelCreatePage, ChannelDialog, channelUrl } from './channel-ui.tsx';
import { ChatWorkspace } from './chat.tsx';
import { ClusterWorkspace } from './cluster-workspace.tsx';

const RunPage = lazy(() => import('./run-page.tsx').then(({ RunPage }) => ({ default: RunPage })));
const ExamplesPage = lazy(() => import('./examples.tsx').then(({ Examples }) => ({ default: Examples })));
const SettingsPage = lazy(() => import('./settings.tsx').then(({ SettingsPage }) => ({ default: SettingsPage })));

export function App() {
  const [settings, setSettings] = useState<ProviderSettings | null>(null);
  const [channels, setChannels] = useState<ChannelSummary[] | null>(null);
  const [channelError, setChannelError] = useState('');
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState<ChannelSummary | 'new' | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const matchedChannelId = useMatch('/channels/:channelId')?.params.channelId;
  const channelId = matchedChannelId === 'new' ? undefined : matchedChannelId;
  const channel = channels?.find(({ id }) => id === channelId);
  const examples = location.pathname.startsWith('/examples');
  const feed = useCluster(channelId ? `/channels/${encodeURIComponent(channelId)}/cluster` : examples ? '/examples/cluster' : null);
  const surface = channelId ? channel?.name ?? '项目频道' : location.pathname === '/channels/new' ? '新建频道' : location.pathname === '/' ? '最近频道' : location.pathname.startsWith('/runs/') ? '任务运行' : location.pathname === '/settings' ? '服务商设置' : examples ? '场景演示' : '输入记录';

  useEffect(() => {
    if (channelId && channel) localStorage.setItem('runmeld:last-channel', channel.id);
  }, [channelId, channel]);

  useEffect(() => {
    const controller = new AbortController();
    function load() {
      void listChannels(controller.signal).then(({ channels: next }) => {
        if (!controller.signal.aborted) { setChannels(next); setChannelError(''); }
      }).catch((failure) => { if (!controller.signal.aborted) setChannelError(errorText(failure)); });
    }
    load();
    window.addEventListener('focus', load);
    return () => { controller.abort(); window.removeEventListener('focus', load); };
  }, [revision]);

  function saved(next: ChannelSummary) {
    setChannels((previous) => [...(previous ?? []).filter(({ id }) => id !== next.id), next].sort((left, right) => left.name.localeCompare(right.name)));
    setEditor(null);
    setRevision((value) => value + 1);
    navigate(channelUrl(next.id));
  }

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
      <nav className="main-nav channel-nav" aria-label="项目频道"><div className="nav-caption">项目频道</div>
        <div className="channel-nav-heading"><span>频道</span><button type="button" aria-label="创建项目频道" title="创建项目频道" onClick={() => navigate('/channels/new')}><Plus size={15} /></button></div>
        {channelError && <button type="button" className="nav-link" title={channelError} onClick={() => setRevision((value) => value + 1)}>重新加载频道</button>}
        {channels?.filter((item) => !item.archived).map((item) => <ChannelLink key={item.id} channel={item} />)}
        {channels?.length === 0 && <NavLink className="nav-link channel-empty-link" to="/channels/new"><Hash size={16} />开始创建频道</NavLink>}
        {channels?.some((item) => item.archived) && <details className="channel-archived" key={channel?.archived ? channel.id : 'active'} open={channel?.archived || undefined}><summary>已归档频道</summary>
          {channels.filter((item) => item.archived).map((item) => <ChannelLink key={item.id} channel={item} />)}</details>}
      </nav>
      <nav className="product-nav" aria-label="偏好与示例">
        <NavLink className="nav-link" to="/examples"><FlaskConical size={16} />场景演示</NavLink>
        <NavLink className="nav-link" to="/settings"><Settings2 size={16} />服务商设置</NavLink>
      </nav>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="topbar-context"><Link to="/">工作台</Link><ChevronRight size={13} /><strong>{surface}</strong></div>
        <span className={`topbar-status cluster-connection${feed.error ? ' is-offline' : ''}`}><Radio size={14} />{location.pathname === '/channels/new' ? '新建频道' : feed.error ? '暂时断开' : !feed.snapshot ? '正在连接' : `${examples ? '演示区' : channelId ? '本频道' : '实时集群'} · ${feed.snapshot.items.reduce((total, item) => total + (item.kind === 'task' ? item.executors.length : 0), 0)} 个活跃执行器`}</span>
      </header>
      <main id="main-content">
        <Routes>
          <Route index element={<HomeRedirect channels={channels} />} />
          <Route path="/channels/new" element={<ChannelCreatePage created={saved} />} />
          <Route path="/channels/:channelId" element={channel ? <ClusterWorkspace key={channel.id} channel={channel} settings={settings} feed={feed} onEdit={() => setEditor(channel)} />
            : <p className="main-content" role="status">{channelError || (channels ? '找不到这个项目频道。' : '正在读取频道…')}</p>} />
          <Route path="/chats/:id" element={<LegacyRequest />} />
          <Route path="/settings" element={<Suspense fallback={<p className="main-content" role="status">正在打开设置</p>}><SettingsPage onSaved={setSettings} /></Suspense>} />
          <Route path="/runs/:id" element={<Suspense fallback={<p className="main-content" role="status">正在读取运行视图</p>}><RunPage /></Suspense>} />
          <Route path="/examples" element={<Suspense fallback={<p className="main-content" role="status">正在打开场景演示</p>}><ExamplesPage /></Suspense>} />
          <Route path="/examples/cluster" element={<ClusterWorkspace key="examples" channel={DEMO_CHANNEL} examples feed={feed} />} />
          <Route path="/examples/runs/:id" element={<Suspense fallback={<p className="main-content" role="status">正在读取演示记录</p>}><RunPage /></Suspense>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
    {editor && <ChannelDialog channel={editor === 'new' ? undefined : editor} close={() => setEditor(null)} saved={saved} />}
  </div>;
}

function ChannelLink({ channel }: { channel: ChannelSummary }) {
  return <NavLink to={channelUrl(channel.id)} className="nav-link channel-link" title={channel.name}><Hash size={16} /><span>{channel.name}</span></NavLink>;
}

function HomeRedirect({ channels }: { channels: ChannelSummary[] | null }) {
  if (!channels) return <p className="main-content" role="status">正在读取频道…</p>;
  if (!channels.length) return <Navigate to="/channels/new" replace />;
  const last = localStorage.getItem('runmeld:last-channel');
  const target = channels.find(({ id, archived }) => id === last && !archived) ?? channels.find(({ archived }) => !archived) ?? channels[0];
  return <Navigate to={channelUrl(target!.id)} replace />;
}

function LegacyRequest() {
  const { id } = useParams();
  const [result, setResult] = useState<{ id: string; channelId?: string; error?: string }>();
  useEffect(() => {
    if (!id) return;
    const control = new AbortController();
    void readConversation(id, control.signal).then((chat) => {
      if (!control.signal.aborted) setResult({ id, channelId: chat.channelId ?? chat.turns.at(-1)?.channelId });
    }).catch((failure) => { if (!control.signal.aborted) setResult({ id, error: errorText(failure) }); });
    return () => control.abort();
  }, [id]);
  if (!id || result?.id !== id) return <p className="main-content" role="status">正在定位请求…</p>;
  if (result.error) return <p className="main-content" role="alert">{result.error}</p>;
  if (result.channelId) return <Navigate replace to={channelUrl(result.channelId, { thread: id })} />;
  return <ChatWorkspace key={id} id={id} visible settings={null} onConversation={() => {}} />;
}
