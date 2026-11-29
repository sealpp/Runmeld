import { Archive, BookOpen, Bot, Check, Cpu, Database, FileCode2, FolderCode, LoaderCircle, Plug, Plus, Trash2, Wrench, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ChannelSummary, ProviderSettings } from '../../src/shared/dashboard.ts';
import type { ManagedResource, ManagedResourceKind, ProjectResource, ResourceSnapshot } from '../../src/shared/resources.ts';
import { addResource, errorText, listProjectResources, listResources, removeResource } from './api.ts';

type ResourceKey = 'workspace' | 'models' | ManagedResourceKind;
const RESOURCE_META: Record<ResourceKey, { label: string; icon: typeof Database; description: string }> = {
  workspace: { label: '项目工作区', icon: FolderCode, description: '当前频道绑定的项目文件、目录和版本基线。' },
  models: { label: '模型提供方', icon: Cpu, description: '服务商连接、模型角色和协议配置。' },
  tools: { label: '工具库', icon: Wrench, description: '可被执行器选择的工具登记项。' },
  mcp: { label: 'MCP 库', icon: Plug, description: '外部工具服务器和连接入口。' },
  skills: { label: 'Skill 库', icon: BookOpen, description: '可复用的提示、流程和技能包。' },
  agents: { label: 'Agent 配置', icon: Bot, description: '执行适配器和 Agent 运行配置。' },
  memory: { label: '记忆库', icon: Archive, description: '跨任务可复用的长期记忆登记项。' },
};

export function ResourceDialog({ resource, channel, settings, close }: {
  resource: ResourceKey; channel?: ChannelSummary; settings?: ProviderSettings | null; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [catalog, setCatalog] = useState<ResourceSnapshot | null>(null);
  const [projectResources, setProjectResources] = useState<ProjectResource[]>([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const meta = RESOURCE_META[resource];
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    const controller = new AbortController();
    void listResources(controller.signal).then(setCatalog).catch((failure) => { if (!controller.signal.aborted) setError(errorText(failure)); });
    if (channel) void listProjectResources(channel.id, controller.signal).then(({ resources }) => setProjectResources(resources)).catch((failure) => { if (!controller.signal.aborted) setError(errorText(failure)); });
    return () => { controller.abort(); element?.close(); };
  }, [channel, resource]);

  function onSaved(entry: ManagedResource) {
    setCatalog((current) => current ? { entries: { ...current.entries, [entry.kind]: [...current.entries[entry.kind], entry] } } : current);
    setEditing(false);
  }

  async function remove(kind: ManagedResourceKind, id: string) {
    try { await removeResource(kind, id); setCatalog((current) => current ? { entries: { ...current.entries, [kind]: current.entries[kind].filter((entry) => entry.id !== id) } } : current); }
    catch (failure) { setError(errorText(failure)); }
  }

  const Icon = meta.icon;
  return <dialog className="resource-dialog" ref={dialog} aria-labelledby="resource-dialog-title" onCancel={(event) => { event.preventDefault(); close(); }}>
    <header className="resource-dialog-header"><div className="resource-dialog-title"><span className="resource-dialog-icon"><Icon size={19} /></span><div><span className="resource-dialog-kicker">RESOURCE REGISTRY</span><h2 id="resource-dialog-title">{meta.label}</h2></div></div><button type="button" className="icon-control" aria-label="关闭资源详情" onClick={close}><X size={17} /></button></header>
    <p className="resource-dialog-description">{meta.description}</p>
    {error && <p className="notice notice-danger" role="alert">{error}</p>}
    {resource === 'workspace' && <WorkspacePanel channel={channel} resources={projectResources} />}
    {resource === 'models' && <ModelsPanel settings={settings} />}
    {resource !== 'workspace' && resource !== 'models' && <ManagedPanel kind={resource} catalog={catalog} projectResources={projectResources} editing={editing} setEditing={setEditing} onSaved={onSaved} remove={remove} saving={saving} setSaving={setSaving} />}
  </dialog>;
}

function WorkspacePanel({ channel, resources }: { channel?: ChannelSummary; resources: ProjectResource[] }) {
  return <div className="resource-panel-content"><div className="resource-scope-card"><FolderCode size={16} /><div><strong>{channel ? `data/projects/${channel.project.id}` : '整个工作区'}</strong><small>{channel ? '频道项目边界' : '请从项目频道查看项目资源'}</small></div></div>
    {resources.length ? <ul className="resource-file-list">{resources.map((entry) => <li key={entry.path}><FileCode2 size={14} /><span><strong>{entry.path}</strong><small>{entry.kind === 'instruction' ? '目录指令' : entry.kind === 'skill' ? '项目 Skill' : entry.kind === 'memory' ? '项目经验' : '项目资料'}</small></span><code>{entry.sha256.slice(0, 8)}</code></li>)}</ul>
      : <div className="resource-empty"><Database size={20} /><span>当前项目还没有可索引的上下文资料。</span></div>}
    <p className="resource-footnote">项目内的 `AGENTS.md` 和 `.agents/` 属于项目本身，会随项目版本变化。</p>
  </div>;
}

function ModelsPanel({ settings }: { settings?: ProviderSettings | null }) {
  if (!settings?.upstreams.length) return <div className="resource-empty"><Cpu size={20} /><span>还没有配置模型提供方。<Link to="/settings">打开服务商设置</Link></span></div>;
  const roles = Object.entries(settings.models).filter(([, binding]) => binding).map(([role, binding]) => `${role} · ${binding!.model}`);
  return <div className="resource-panel-content"><ul className="provider-list">{settings.upstreams.map((upstream) => <li key={upstream.id}><div><strong>{upstream.name}</strong><small>{upstream.baseUrl}</small></div><span className="provider-state"><i />{upstream.hasApiKey ? '已配置' : '无密钥'}</span></li>)}</ul>
    <div className="resource-role-summary"><span>当前角色</span>{roles.length ? roles.map((role) => <code key={role}>{role}</code>) : <small>尚未分配角色模型</small>}</div>
    <Link className="button button-primary resource-action" to="/settings"><Cpu size={15} />管理服务商和模型</Link>
  </div>;
}

function ManagedPanel({ kind, catalog, projectResources, editing, setEditing, onSaved, remove, saving, setSaving }: {
  kind: ManagedResourceKind; catalog: ResourceSnapshot | null; projectResources: ProjectResource[]; editing: boolean; setEditing: (value: boolean) => void;
  onSaved: (entry: ManagedResource) => void; remove: (kind: ManagedResourceKind, id: string) => Promise<void>; saving: boolean; setSaving: (value: boolean) => void;
}) {
  const entries = catalog?.entries[kind] ?? [];
  const projectKind = kind === 'skills' ? 'skill' : kind === 'memory' ? 'memory' : undefined;
  const projectEntries = projectKind ? projectResources.filter(({ kind: value }) => value === projectKind) : [];
  return <div className="resource-panel-content"><div className="resource-toolbar"><span>{entries.length + projectEntries.length} 项可查看</span><button type="button" className="button button-secondary" onClick={() => setEditing(!editing)}><Plus size={15} />手工登记</button></div>
    {editing && <ResourceEntryForm kind={kind} saving={saving} setSaving={setSaving} onSaved={onSaved} cancel={() => setEditing(false)} />}
    {!entries.length && !projectEntries.length && !editing ? <div className="resource-empty"><IconForKind kind={kind} /><span>还没有登记项，可以手工添加。</span></div> : <ul className="managed-resource-list">{projectEntries.map((entry) => <li key={`project:${entry.path}`}><IconForKind kind={kind} /><span><strong>{entry.path}</strong><small>项目资源 · {entry.sha256.slice(0, 8)}</small></span><em>项目</em></li>)}{entries.map((entry) => <li key={entry.id}><IconForKind kind={kind} /><span><strong>{entry.name}</strong><small>{entry.description || entry.locator || '已登记资源'}</small></span><em>{entry.enabled ? '启用' : '停用'}</em><button type="button" aria-label={`删除 ${entry.name}`} className="resource-delete" onClick={() => void remove(kind, entry.id)}><Trash2 size={14} /></button></li>)}</ul>}
    {kind === 'memory' && <p className="resource-footnote">共享记忆正文保存为 `data/memory/*.md`，登记表只保存范围和索引。项目 `.agents/experience` 只在当前项目范围内生效。</p>}
  </div>;
}

function ResourceEntryForm({ kind, saving, setSaving, onSaved, cancel }: { kind: ManagedResourceKind; saving: boolean; setSaving: (value: boolean) => void; onSaved: (entry: ManagedResource) => void; cancel: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [locator, setLocator] = useState('');
  const [error, setError] = useState('');
  async function save() {
    if (!name.trim() || saving) return;
    setSaving(true);
    try { onSaved(await addResource(kind, { name: name.trim(), description: description.trim(), locator: locator.trim(), enabled: true })); }
    catch (failure) { setError(errorText(failure)); }
    finally { setSaving(false); }
  }
  const placeholder = kind === 'mcp' ? 'http://127.0.0.1:3000/mcp' : kind === 'memory' ? 'data/memory/architecture.md' : '.agents/skills/check-room';
  return <div className="resource-entry-form"><label>名称<input value={name} autoFocus maxLength={120} placeholder="例如：项目回归检查" onChange={(event) => setName(event.target.value)} /></label><label>说明<input value={description} maxLength={500} placeholder="这个资源用于什么？" onChange={(event) => setDescription(event.target.value)} /></label><label>位置或入口<input value={locator} maxLength={1024} placeholder={placeholder} onChange={(event) => setLocator(event.target.value)} /></label>{error && <p className="notice notice-danger" role="alert">{error}</p>}<div><button type="button" className="button button-secondary" onClick={cancel}>取消</button><button type="button" className="button button-primary" disabled={!name.trim() || saving} onClick={() => void save()}>{saving ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}保存登记</button></div></div>;
}

function IconForKind({ kind }: { kind: ManagedResourceKind }) {
  const Icon = kind === 'mcp' ? Plug : kind === 'skills' ? BookOpen : kind === 'agents' ? Bot : kind === 'memory' ? Archive : Wrench;
  return <Icon size={15} />;
}
