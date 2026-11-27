import { Check, ChevronDown, LoaderCircle, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';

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
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const entered = query.trim();
  const models = catalog?.state === 'ready' ? catalog.models : [];
  const matches = entered ? models.filter((id) => id.toLowerCase().includes(entered.toLowerCase())) : models;
  const exact = models.includes(entered);

  function open() {
    setQuery('');
    dialog.current?.showModal();
    search.current?.focus();
    if (!catalog) load();
  }

  function choose(id: string) {
    select(id);
    dialog.current?.close();
  }

  return <div className="model-picker">
    <button type="button" className="model-picker-trigger" aria-haspopup="dialog" aria-label={`选择 ${role} 模型`}
      title={model || undefined} onClick={open}>
      <span>{model || '选择模型'}</span><ChevronDown size={15} />
    </button>
    <dialog className="model-picker-dialog" ref={dialog} aria-labelledby={titleId}>
      <div className="settings-heading">
        <h3 id={titleId}>选择 {role} 模型</h3>
        <button className="button button-secondary model-picker-close" type="button" aria-label="关闭" onClick={() => dialog.current?.close()}><X size={16} /></button>
      </div>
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
    </dialog>
  </div>;
}
