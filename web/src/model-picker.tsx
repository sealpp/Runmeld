import { Check, ChevronDown, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { WorkspaceDialog } from './ui/workspace-dialog.tsx';

export type ModelCatalog = { state: 'loading' } | { state: 'ready'; models: string[] } | { state: 'error'; message: string };

const VISIBLE_MODELS = 60;

export function ModelPicker({ role, upstream, model, catalog, load, select }: {
  role: string;
  upstream: string;
  model: string;
  catalog?: ModelCatalog;
  load: () => void;
  select: (model: string) => void;
}) {
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const entered = query.trim();
  const models = catalog?.state === 'ready' ? catalog.models : [];
  const matches = entered ? models.filter((id) => id.toLowerCase().includes(entered.toLowerCase())) : models;
  const exact = models.includes(entered);

  function show() {
    setQuery('');
    setOpen(true);
    if (!catalog) load();
  }

  function choose(id: string) {
    select(id);
    setOpen(false);
  }

  useEffect(() => { if (open) requestAnimationFrame(() => search.current?.focus()); }, [open]);

  return <div className="model-picker">
    <button type="button" className="model-picker-trigger" aria-haspopup="dialog" aria-label={`选择 ${role} 模型`}
      title={model || undefined} onClick={show}>
      <span>{model || '选择模型'}</span><ChevronDown size={15} />
    </button>
    <WorkspaceDialog open={open} onOpenChange={setOpen} title={`选择 ${role} 模型`} kicker="MODEL REGISTRY" className="model-picker-dialog">
      <p>{upstream}</p>
      <input ref={search} type="search" aria-label="搜索模型或填写模型 ID" placeholder="搜索模型或填写模型 ID" value={query}
        maxLength={240} spellCheck={false} autoComplete="off" onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (exact) choose(entered);
          else if (entered && matches.length === 1 && matches[0]) choose(matches[0]);
        }} />
      {catalog?.state === 'loading' && <p className="chat-status" role="status"><LoaderCircle className="spin" size={15} />正在获取模型</p>}
      {catalog?.state === 'error' && <p className="catalog-error" role="alert">{catalog.message}</p>}
      {catalog?.state === 'ready' && matches.length === 0 && <p role="status">{entered ? '没有匹配的模型。' : '上游未返回模型。'}</p>}
      {matches.length > 0 && <ul className="model-picker-list" aria-label="候选模型">
        {matches.slice(0, VISIBLE_MODELS).map((id) => <li key={id}>
          <button className="model-picker-option" type="button" aria-pressed={id === model} onClick={() => choose(id)}>
            <span>{id}</span>{id === model && <Check size={15} />}
          </button>
        </li>)}
      </ul>}
      {matches.length > VISIBLE_MODELS && <p>共 {matches.length} 个模型。输入名称可以缩小范围。</p>}
      {entered && !exact && <button className="button button-secondary model-picker-custom" type="button" onClick={() => choose(entered)}>
        使用模型 ID <span>{entered}</span>
      </button>}
    </WorkspaceDialog>
  </div>;
}
