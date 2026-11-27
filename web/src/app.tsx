import { FlaskConical, MessageSquare, Plus, Settings2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useParams } from 'react-router-dom';
import logo from '../../assets/logo.svg';
import type { ConversationSummary, ProviderSettings } from '../../src/shared/dashboard.ts';
import { getSettings, listConversations } from './api.ts';
import { ChatWorkspace } from './chat.tsx';
import { Examples } from './examples.tsx';
import { SettingsPage } from './settings.tsx';

const RunPage = lazy(() => import('./run-page.tsx').then(({ RunPage }) => ({ default: RunPage })));

export function App() {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [settings, setSettings] = useState<ProviderSettings | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const records = await listConversations(controller.signal);
        if (!controller.signal.aborted) {
          setConversations(records);
          setOnline(true);
        }
      } catch {
        if (!controller.signal.aborted) setOnline(false);
      }
      if (!controller.signal.aborted) timer = setTimeout(() => { void refresh(); }, 1800);
    }
    void refresh();
    void getSettings(controller.signal).then((value) => {
      if (!controller.signal.aborted) setSettings(value);
    }).catch(() => {});
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  function remember(conversation: ConversationSummary) {
    const { id, title, updatedAt } = conversation;
    setConversations((current) => [{ id, title, updatedAt }, ...current.filter((item) => item.id !== id)]);
  }

  return <div className="shell product-shell">
    <aside className="sidebar product-sidebar" aria-label="工作区导航">
      <Link className="brand" to="/" aria-label="Runmeld 首页"><span className="brand-mark"><img src={logo} alt="" /></span><span>Runmeld</span></Link>
      <Link className="new-chat" to="/"><Plus size={17} />发起事务</Link>
      <div className="history">
        <div className="nav-caption">主线活动</div>
        {conversations.length === 0 ? <p className="history-empty">暂无事务</p> : <nav className="history-list" aria-label="主线活动">
          {conversations.map(({ id, title }) => <NavLink key={id} className="history-link" to={`/chats/${id}`} title={title}>
            <MessageSquare size={14} /><span className="history-title">{title}</span>
          </NavLink>)}
        </nav>}
      </div>
      <nav className="product-nav" aria-label="偏好与示例">
        <NavLink className="nav-link" to="/examples"><FlaskConical size={16} />场景演示</NavLink>
        <NavLink className="nav-link" to="/settings"><Settings2 size={16} />服务商设置</NavLink>
      </nav>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <Link className="topbar-context" to="/"><strong>交付工作台</strong></Link>
        <span className="topbar-status"><span className={`connection-dot${online === false ? ' is-offline' : ''}`} />{online === null ? '正在连接' : online ? '本地工作区' : '本地服务不可用'}</span>
      </header>
      <main id="main-content">
        <Routes>
          <Route index element={<ChatWorkspace key="new" settings={settings} onConversation={remember} />} />
          <Route path="/chats/:id" element={<ConversationRoute settings={settings} onConversation={remember} />} />
          <Route path="/settings" element={<SettingsPage onSaved={setSettings} />} />
          <Route path="/runs/:id" element={<Suspense fallback={<p className="main-content" role="status">正在读取运行视图</p>}><RunPage /></Suspense>} />
          <Route path="/examples" element={<Examples />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  </div>;
}

function ConversationRoute(props: { settings: ProviderSettings | null; onConversation: (conversation: ConversationSummary) => void }) {
  const { id } = useParams();
  return <ChatWorkspace key={id} id={id} {...props} />;
}
