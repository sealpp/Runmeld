import { ArrowLeft, ArrowRight, Check, Download, KeyRound, LoaderCircle, PlugZap, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { bindingFor, MAX_TEXT_TIMEOUT_SECONDS, MODEL_ROLES } from '../../src/shared/dashboard.ts';
import type { ModelBinding, ModelBindings, ModelRole, ProviderSettings, UpstreamSettings } from '../../src/shared/dashboard.ts';
import { discoverModels, errorText, getSettings, saveSettings, testProvider } from './api.ts';
import { ModelPicker } from './model-picker.tsx';
import type { ModelCatalog } from './model-picker.tsx';

const MAGPIE_URL = 'http://127.0.0.1:3425/v1';
const ROLES: Record<ModelRole, { label: string; protocol: string; unassigned: string }> = {
  planner: { label: 'Planner', protocol: 'Chat Completions', unassigned: '选择上游' },
  writer: { label: '写作', protocol: 'Chat Completions', unassigned: '跟随 Planner' },
  reviewer: { label: '评审', protocol: 'Chat Completions', unassigned: '跟随写作' },
  codex: { label: 'Codex', protocol: 'Responses', unassigned: '选择上游' },
};

type UpstreamDraft = UpstreamSettings & { apiKey?: string };
type UpstreamChanges = Partial<Pick<UpstreamDraft, 'name' | 'baseUrl' | 'apiKey' | 'textTimeoutSeconds' | 'agentTimeoutSeconds'>>;
type SettingsDraft = { upstreams: UpstreamDraft[]; models: ModelBindings };
type Notice = { text: string; error?: boolean };

function connectionInput({ id, baseUrl, apiKey }: UpstreamDraft) {
  return { id, baseUrl, apiKey };
}

export function SettingsPage({ onSaved }: { onSaved: (settings: ProviderSettings) => void }) {
  const [config, setConfig] = useState<ProviderSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getSettings(controller.signal).then((settings) => {
      if (!controller.signal.aborted) setConfig(settings);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoadError(errorText(error));
    });
    return () => controller.abort();
  }, []);

  return <div className="main-content compact-page">
    <Link className="text-link page-back" to="/"><ArrowLeft size={15} />返回对话</Link>
    <div className="page-heading"><div><h1>服务商设置</h1><p>连接 OpenAI 兼容的上游，再为 Runmeld 的各个角色选择模型。</p></div></div>
    {config ? <SettingsEditor initial={config} onSaved={onSaved} /> : loadError
      ? <div className="notice notice-danger" role="alert">{loadError}</div>
      : <p className="chat-status" role="status"><LoaderCircle className="spin" size={16} />正在读取配置</p>}
  </div>;
}

function SettingsEditor({ initial, onSaved }: { initial: ProviderSettings; onSaved: (settings: ProviderSettings) => void }) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState<SettingsDraft>(initial);
  const [catalogs, setCatalogs] = useState<Record<string, ModelCatalog | undefined>>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const requests = useRef(new Map<string, AbortController>());

  useEffect(() => {
    const pending = requests.current;
    return () => {
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    };
  }, []);

  function invalidateCatalog(id: string) {
    requests.current.get(id)?.abort();
    requests.current.delete(id);
    setCatalogs((previous) => ({ ...previous, [id]: undefined }));
  }

  function updateUpstream(upstream: UpstreamDraft, changes: UpstreamChanges) {
    const changedAddress = changes.baseUrl !== undefined && changes.baseUrl !== upstream.baseUrl;
    if (changedAddress || 'apiKey' in changes) invalidateCatalog(upstream.id);
    setNotice(null);
    setDraft((previous) => ({ ...previous, upstreams: previous.upstreams.map((entry) => entry.id === upstream.id
      ? { ...entry, ...changes, ...(changedAddress ? { apiKey: undefined } : {}) }
      : entry) }));
  }

  function addUpstream(name = '', baseUrl = '') {
    const id = crypto.randomUUID();
    setNotice(null);
    setDraft((previous) => ({ ...previous, upstreams: [...previous.upstreams, { id, name, baseUrl, hasApiKey: false }] }));
  }

  function removeUpstream(id: string) {
    invalidateCatalog(id);
    setNotice(null);
    setDraft((previous) => {
      const models = { ...previous.models };
      for (const role of MODEL_ROLES) {
        if (models[role]?.upstreamId === id) models[role] = null;
      }
      return { upstreams: previous.upstreams.filter((upstream) => upstream.id !== id), models };
    });
  }

  async function loadModels(upstream: UpstreamDraft) {
    const { id } = upstream;
    if (!upstream.baseUrl.trim() || requests.current.has(id)) return;
    const controller = new AbortController();
    requests.current.set(id, controller);
    setCatalogs((previous) => ({ ...previous, [id]: { state: 'loading' } }));
    try {
      const { models } = await discoverModels(connectionInput(upstream), controller.signal);
      if (!controller.signal.aborted) setCatalogs((previous) => ({ ...previous, [id]: { state: 'ready', models } }));
    } catch (error) {
      if (!controller.signal.aborted) setCatalogs((previous) => ({ ...previous, [id]: { state: 'error', message: errorText(error) } }));
    } finally {
      if (requests.current.get(id) === controller) requests.current.delete(id);
    }
  }

  function updateModel(role: ModelRole, binding: ModelBinding | null) {
    setNotice(null);
    setDraft((previous) => ({ ...previous, models: { ...previous.models, [role]: binding } }));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const models = { ...draft.models };
    for (const role of MODEL_ROLES) {
      if (models[role] && !models[role]?.model.trim()) {
        setNotice({ text: `请为 ${ROLES[role].label} 选择或填写模型 ID。`, error: true });
        return;
      }
    }
    setNotice(null);
    setSaving(true);
    try {
      const settings = await saveSettings({ models, upstreams: draft.upstreams.map(({ hasApiKey: _hasApiKey, ...upstream }) => upstream) });
      setSaved(settings);
      setDraft(settings);
      onSaved(settings);
      setNotice({ text: '已保存服务商配置。' });
    } catch (error) {
      setNotice({ text: errorText(error), error: true });
    } finally {
      setSaving(false);
    }
  }

  const canAdd = draft.upstreams.length < 32;
  return <form className="settings-form" onSubmit={(event) => { void save(event); }}>
    <fieldset className="settings-fields" disabled={saving}>
      <section className="panel settings-section" aria-labelledby="upstream-title">
        <div className="settings-heading">
          <div className="panel-heading"><PlugZap size={18} /><h2 id="upstream-title">上游连接</h2></div>
          <div className="settings-actions">
            {!draft.upstreams.some(({ baseUrl }) => baseUrl === MAGPIE_URL) && <button className="button button-secondary" type="button" disabled={!canAdd} onClick={() => addUpstream('Magpie', MAGPIE_URL)}>添加本机 Magpie</button>}
            <button className="button button-secondary" type="button" disabled={!canAdd} onClick={() => addUpstream()}><Plus size={15} />添加上游</button>
          </div>
        </div>
        {draft.upstreams.length === 0 && <p>添加一个上游即可读取可用模型。</p>}
        <div className="upstream-list">
          {draft.upstreams.map((upstream, index) => <UpstreamCard key={upstream.id} upstream={upstream} index={index}
            hasSavedKey={saved.upstreams.some(({ id, baseUrl, hasApiKey }) => id === upstream.id && baseUrl === upstream.baseUrl && hasApiKey)}
            catalog={catalogs[upstream.id]} update={(changes) => updateUpstream(upstream, changes)}
            discover={() => { void loadModels(upstream); }} remove={() => removeUpstream(upstream.id)} />)}
        </div>
      </section>
      <section className="panel settings-section" aria-labelledby="models-title">
        <div className="panel-heading"><SlidersHorizontal size={18} /><h2 id="models-title">角色模型</h2></div>
        <div className="model-bindings">
          {MODEL_ROLES.map((role) => <ModelRow key={role} role={role} models={draft.models} upstreams={draft.upstreams} catalogs={catalogs}
            update={(binding) => updateModel(role, binding)} discover={(upstream) => { void loadModels(upstream); }} />)}
        </div>
      </section>
    </fieldset>
    <div className="settings-submit">
      <p>连接测试使用当前选择。保存后，新请求会使用当前配置。</p>
      <button className="button button-primary" type="submit" disabled={saving || draft === saved}>{saving ? '正在保存' : '保存配置'}<ArrowRight size={15} /></button>
    </div>
    {notice && <div className={`notice ${notice.error ? 'notice-danger' : 'notice-success'}`} role={notice.error ? 'alert' : 'status'}>
      {!notice.error && <Check size={16} />}{notice.text}
    </div>}
  </form>;
}

function UpstreamCard({ upstream, index, hasSavedKey, catalog, update, discover, remove }: {
  upstream: UpstreamDraft;
  index: number;
  hasSavedKey: boolean;
  catalog?: ModelCatalog;
  update: (changes: UpstreamChanges) => void;
  discover: () => void;
  remove: () => void;
}) {
  const { id, name, baseUrl, apiKey } = upstream;
  const title = name.trim() || `上游 ${index + 1}`;
  return <article className="upstream-card" aria-label={title}>
    <div className="settings-heading">
      <h3>{title}</h3>
      <div className="settings-actions">
        <button className="button button-secondary" type="button" disabled={!baseUrl.trim() || catalog?.state === 'loading'} onClick={discover}>
          {catalog?.state === 'loading' ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
          {catalog?.state === 'loading' ? '正在获取' : catalog?.state === 'ready' ? '刷新模型' : '获取模型'}
        </button>
        <button className="button button-secondary upstream-remove" type="button" aria-label={`移除${title}`} title="移除上游" onClick={remove}><Trash2 size={15} /></button>
      </div>
    </div>
    <div className="fields-grid">
      <label>名称<input value={name} required maxLength={80} placeholder="例如 Magpie" onChange={(event) => update({ name: event.target.value })} /></label>
      <label>Base URL<input value={baseUrl} type="url" required maxLength={1024} placeholder={MAGPIE_URL} onChange={(event) => update({ baseUrl: event.target.value })} /></label>
      <div className="secret-label"><label htmlFor={`key-${id}`}>API Key</label><div className="secret-field"><KeyRound size={14} />
        <input id={`key-${id}`} type="password" autoComplete="new-password" spellCheck={false} maxLength={4096}
          value={apiKey ?? ''} placeholder={apiKey === '' ? '待清除' : hasSavedKey ? '已保存，留空保留' : '按上游要求填写'}
          onChange={(event) => update({ apiKey: event.target.value || undefined })} />
        {hasSavedKey && <button className="text-link" type="button" onClick={() => update({ apiKey: apiKey === '' ? undefined : '' })}>{apiKey === '' ? '撤销' : '清除'}</button>}
      </div></div>
      <label>写作和评审超时（秒）<input type="number" min={0} max={MAX_TEXT_TIMEOUT_SECONDS} step={1}
        value={upstream.textTimeoutSeconds ?? ''} placeholder={`默认 ${MAX_TEXT_TIMEOUT_SECONDS}，0 表示不限时`}
        onChange={(event) => update({ textTimeoutSeconds: event.target.value === '' ? undefined : event.target.valueAsNumber })} /></label>
      <label>Agent 执行超时（秒）<input type="number" min={0} max={2_147_483_647} step={1}
        value={upstream.agentTimeoutSeconds ?? ''} placeholder="默认不限时，0 表示不限时"
        onChange={(event) => update({ agentTimeoutSeconds: event.target.value === '' ? undefined : event.target.valueAsNumber })} /></label>
    </div>
    {catalog?.state === 'ready' && <p className="catalog-status" role="status">
      {catalog.models.length > 0 ? `已获取 ${catalog.models.length} 个模型` : '上游返回了空列表，可以手动填写模型 ID。'}
    </p>}
    {catalog?.state === 'error' && <p className="catalog-status catalog-error" role="alert">{catalog.message} 也可以手动填写模型 ID。</p>}
  </article>;
}

function ModelRow({ role, models, upstreams, catalogs, update, discover }: {
  role: ModelRole;
  models: ModelBindings;
  upstreams: UpstreamDraft[];
  catalogs: Record<string, ModelCatalog | undefined>;
  update: (binding: ModelBinding | null) => void;
  discover: (upstream: UpstreamDraft) => void;
}) {
  const { label, protocol, unassigned } = ROLES[role];
  const explicit = models[role];
  const binding = bindingFor(models, role);
  const upstream = upstreams.find(({ id }) => id === binding?.upstreamId);
  const [test, setTest] = useState<{ upstream: UpstreamDraft; model: string; notice?: Notice } | null>(null);
  const visibleTest = test?.upstream === upstream && test?.model === binding?.model ? test : null;

  function discoverIfNeeded(provider: UpstreamDraft | undefined) {
    if (provider && !catalogs[provider.id]) discover(provider);
  }

  async function checkConnection() {
    if (!upstream || !binding?.model.trim()) return;
    const pending = { upstream, model: binding.model };
    setTest(pending);
    let notice: Notice;
    try {
      const { model } = await testProvider(role, { ...connectionInput(upstream), model: binding.model });
      notice = { text: `${protocol} 已连接，返回模型 ${model}。` };
    } catch (error) {
      notice = { text: errorText(error), error: true };
    }
    setTest((current) => current === pending ? { ...pending, notice } : current);
  }

  return <div className="model-binding">
    <div className="model-role"><strong>{label}</strong><small>{protocol}</small></div>
    <label className="sr-only" htmlFor={`${role}-upstream`}>{label}上游</label>
    <select id={`${role}-upstream`} value={explicit?.upstreamId ?? ''} onChange={(event) => {
      const upstreamId = event.target.value;
      update(upstreamId ? { upstreamId, model: '' } : null);
      discoverIfNeeded(upstreams.find(({ id }) => id === upstreamId));
    }}>
      <option value="">{unassigned}</option>
      {upstreams.map(({ id, name }, index) => <option key={id} value={id}>{name.trim() || `上游 ${index + 1}`}</option>)}
    </select>
    {explicit && upstream ? <ModelPicker role={label} upstream={upstream.name.trim() || '当前上游'} model={explicit.model}
      catalog={catalogs[upstream.id]} load={() => discover(upstream)} select={(model) => update({ ...explicit, model })} />
    : <span className="model-inherited" title={binding?.model}>{binding?.model || '尚未分配'}</span>}
    <button className="button button-secondary" type="button" aria-label={`测试 ${label}`} disabled={!upstream?.baseUrl.trim() || !binding?.model.trim() || Boolean(visibleTest && !visibleTest.notice)}
      onClick={() => { void checkConnection(); }}>{visibleTest && !visibleTest.notice ? '测试中' : '测试'}</button>
    {visibleTest?.notice && <div className={`notice model-test-notice ${visibleTest.notice.error ? 'notice-danger' : 'notice-success'}`} role={visibleTest.notice.error ? 'alert' : 'status'}>
      {!visibleTest.notice.error && <Check size={15} />}{visibleTest.notice.text}
    </div>}
  </div>;
}
