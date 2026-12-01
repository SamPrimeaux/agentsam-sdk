import { useMemo, useRef, useState } from 'react';
import { Check, Copy, FolderInput, MoreHorizontal, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { MenuAction, MenuDivider, MenuPopover } from './EditorMenus';
import { DEFAULT_COLLECTION, collectionsOf, deleteTemplate, duplicateTemplate, moveTemplate, renameTemplate, type UserTemplate } from '../user-templates-store';

const TYPE_LABEL: Record<string, string> = { design: 'Design', whiteboard: 'Whiteboard', data: 'Data', slides: 'Slides', page: 'Page', document: 'Doc', spreadsheet: 'Sheet', system: 'Design system', code: 'Code' };

function Cover({ template }: { template: UserTemplate }) {
  const files = (template.data as { files?: { content?: string; id?: string }[]; activeFileId?: string }).files;
  const html = template.artifactType === 'code' ? (files?.find(file => file.id === (template.data as { activeFileId?: string }).activeFileId) || files?.[0])?.content : '';
  if (html) return <div className="dcx-template-card-art ut-cover"><iframe title={template.title} srcDoc={html} sandbox="" tabIndex={-1}/></div>;
  return <div className="dcx-template-card-art ut-cover ut-plain"><span>{TYPE_LABEL[template.artifactType] || template.artifactType}</span></div>;
}

export function UserTemplates({ items, onUse, onUpload, notice }: { items: UserTemplate[]; onUse: (template: UserTemplate) => void; onUpload: (file: File) => void; notice: string }) {
  const [renaming, setRenaming] = useState('');
  const [draft, setDraft] = useState('');
  const [confirm, setConfirm] = useState('');
  const [newCollection, setNewCollection] = useState('');
  const [movingId, setMovingId] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const collections = useMemo(() => collectionsOf(items), [items]);
  const grouped = useMemo(() => collections.map(name => ({ name, items: items.filter(item => item.collection === name) })).filter(group => group.items.length), [collections, items]);
  const commitRename = (id: string) => { renameTemplate(id, draft); setRenaming(''); };
  return <div className="ut-root">
    <div className="ut-toolbar">
      <button type="button" className="dcx-secondary-button" onClick={() => fileInput.current?.click()}><Upload size={14}/> Upload template</button>
      <input ref={fileInput} hidden type="file" accept=".html,.htm,.json,text/html,application/json" onChange={(event) => { const file = event.target.files?.[0]; if (file) onUpload(file); event.currentTarget.value = ''; }}/>
      <span className="ut-hint">Save any design from its document menu, or upload an .html file as a code template.</span>
    </div>
    {notice ? <p className="tg-note" role="alert">{notice}</p> : null}
    {grouped.length ? grouped.map(group => <div key={group.name} className="tg-section">
      <div className="tg-head"><h2>{group.name}</h2></div>
      <div className="tg-grid">{group.items.map(template => <article key={template.id} className="dcx-template-card tg-card ut-card">
        <button type="button" className="dcx-template-card-select" onClick={() => onUse(template)} aria-label={'Use template ' + template.title}>
          <Cover template={template}/>
        </button>
        <div className="ut-meta">
          {renaming === template.id
            ? <input className="ut-rename" autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={() => commitRename(template.id)} onKeyDown={(event) => { if (event.key === 'Enter') commitRename(template.id); if (event.key === 'Escape') setRenaming(''); }}/>
            : <span className="ut-copy"><strong>{template.title}</strong><small>{TYPE_LABEL[template.artifactType] || template.artifactType}</small></span>}
          <MenuPopover label={'Actions for ' + template.title} align="end" trigger={<MoreHorizontal size={16}/>} triggerClassName="dcx-command-icon ut-more">{close => <>
            <MenuAction label="Use template" icon={<Check size={15}/>} onClick={() => onUse(template)} close={close}/>
            <MenuAction label="Rename" icon={<Pencil size={15}/>} onClick={() => { setDraft(template.title); setRenaming(template.id); }} close={close}/>
            <MenuAction label="Duplicate" icon={<Copy size={15}/>} onClick={() => duplicateTemplate(template.id)} close={close}/>
            <MenuAction label="Move to…" icon={<FolderInput size={15}/>} onClick={() => { setMovingId(template.id); setNewCollection(''); }} close={close}/>
            <MenuDivider/>
            <MenuAction label="Delete" icon={<Trash2 size={15}/>} destructive onClick={() => setConfirm(template.id)} close={close}/>
          </>}</MenuPopover>
        </div>
        {confirm === template.id ? <div className="ut-overlay" role="alertdialog" aria-label="Delete template"><p>Delete “{template.title}”?</p><div><button type="button" className="dcx-secondary-button" onClick={() => setConfirm('')}>Cancel</button><button type="button" className="dcx-danger-button" onClick={() => { deleteTemplate(template.id); setConfirm(''); }}>Delete</button></div></div> : null}
        {movingId === template.id ? <div className="ut-overlay ut-move" role="dialog" aria-label="Move template">
          <p>Move to collection</p>
          <div className="ut-collections">{collections.map(name => <button type="button" key={name} className={name === template.collection ? 'on' : ''} onClick={() => { moveTemplate(template.id, name); setMovingId(''); }}>{name}</button>)}</div>
          <form onSubmit={(event) => { event.preventDefault(); if (newCollection.trim()) { moveTemplate(template.id, newCollection); setMovingId(''); } }}>
            <input value={newCollection} onChange={(event) => setNewCollection(event.target.value)} placeholder="New collection"/>
            <button type="submit" className="dcx-secondary-button" disabled={!newCollection.trim()}><Plus size={13}/> Add</button>
          </form>
          <button type="button" className="ut-cancel" onClick={() => setMovingId('')}>Cancel</button>
        </div> : null}
      </article>)}</div>
    </div>) : <div className="tg-empty"><Upload size={22}/><strong>No templates of your own yet</strong><small>Use “Save as template” in a design’s document menu, or upload an .html file.</small></div>}
  </div>;
}
export { DEFAULT_COLLECTION };
