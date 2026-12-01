import type React from 'react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AlignLeft, ChevronDown, Copy, Download, GripVertical, Heading1, Heading2, Heading3, List, ListOrdered, Minus, Printer, Quote, Redo2, Sparkles, StickyNote, Trash2, Undo2, ArrowUp, ArrowDown } from 'lucide-react';
import type { CreativeArtifact, DesignCanvasAgentContext, DocumentBlock, TextDocument } from '../creative-model';
import { makeId } from '../creative-model';
import { Frame, askContext } from './StructuredEditors';

type Kind = 'paragraph' | 'h1' | 'h2' | 'h3' | 'bullet_list' | 'numbered_list' | 'quote' | 'callout' | 'divider';
const KINDS: Array<{ kind: Kind; label: string; hint: string; icon: React.ReactElement; keywords: string }> = [
  { kind: 'paragraph', label: 'Text', hint: 'Plain paragraph', icon: <AlignLeft size={15}/>, keywords: 'text paragraph p' },
  { kind: 'h1', label: 'Heading 1', hint: 'Large section title', icon: <Heading1 size={15}/>, keywords: 'heading h1 title' },
  { kind: 'h2', label: 'Heading 2', hint: 'Medium heading', icon: <Heading2 size={15}/>, keywords: 'heading h2' },
  { kind: 'h3', label: 'Heading 3', hint: 'Small heading', icon: <Heading3 size={15}/>, keywords: 'heading h3' },
  { kind: 'bullet_list', label: 'Bulleted list', hint: 'Simple bullets', icon: <List size={15}/>, keywords: 'bullet list ul' },
  { kind: 'numbered_list', label: 'Numbered list', hint: 'Ordered steps', icon: <ListOrdered size={15}/>, keywords: 'number numbered list ol' },
  { kind: 'quote', label: 'Quote', hint: 'Pull quote', icon: <Quote size={15}/>, keywords: 'quote blockquote' },
  { kind: 'callout', label: 'Callout', hint: 'Highlighted note', icon: <StickyNote size={15}/>, keywords: 'callout note info' },
  { kind: 'divider', label: 'Divider', hint: 'Horizontal rule', icon: <Minus size={15}/>, keywords: 'divider rule hr line' },
];
const kindOf = (block: DocumentBlock): Kind => block.type === 'heading' ? (block.level === 1 ? 'h1' : block.level === 3 ? 'h3' : 'h2') : block.type === 'paragraph' ? 'paragraph' : block.type;
const isList = (block: DocumentBlock): block is Extract<DocumentBlock, { items: string[] }> => block.type === 'bullet_list' || block.type === 'numbered_list';
const textOf = (block: DocumentBlock): string => isList(block) ? block.items.join('\n') : block.type === 'divider' ? '' : block.text;
function build(kind: Kind, text: string, id = makeId('docblock'), tone: 'info' | 'success' | 'warning' = 'info'): DocumentBlock {
  if (kind === 'h1' || kind === 'h2' || kind === 'h3') return { id, type: 'heading', text, level: kind === 'h1' ? 1 : kind === 'h2' ? 2 : 3 };
  if (kind === 'bullet_list' || kind === 'numbered_list') return { id, type: kind, items: text ? text.split('\n') : [''] };
  if (kind === 'quote') return { id, type: 'quote', text };
  if (kind === 'callout') return { id, type: 'callout', tone, text };
  if (kind === 'divider') return { id, type: 'divider' };
  return { id, type: 'paragraph', text };
}
const placeholders: Record<Kind, string> = { paragraph: 'Write, or press / for blocks', h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', bullet_list: 'List item', numbered_list: 'List item', quote: 'Quote', callout: 'Add a note', divider: '' };

function toMarkdown(doc: TextDocument): string {
  const out: string[] = ['# ' + (doc.title || 'Untitled document')];
  if (doc.subtitle) out.push('_' + doc.subtitle + '_');
  for (const block of doc.blocks) {
    if (block.type === 'heading') out.push('#'.repeat(block.level || 2) + ' ' + block.text);
    else if (block.type === 'paragraph') out.push(block.text);
    else if (block.type === 'bullet_list') out.push(block.items.map((item) => '- ' + item).join('\n'));
    else if (block.type === 'numbered_list') out.push(block.items.map((item, i) => (i + 1) + '. ' + item).join('\n'));
    else if (block.type === 'quote') out.push('> ' + block.text.replace(/\n/g, '\n> '));
    else if (block.type === 'callout') out.push('> **Note:** ' + block.text);
    else out.push('---');
  }
  return out.join('\n\n') + '\n';
}
const esc = (value: string) => value.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch] as string));
function toHtml(doc: TextDocument): string {
  const body = doc.blocks.map((block) => {
    if (block.type === 'heading') return '<h' + (block.level || 2) + '>' + esc(block.text) + '</h' + (block.level || 2) + '>';
    if (block.type === 'paragraph') return '<p>' + esc(block.text).replace(/\n/g, '<br>') + '</p>';
    if (block.type === 'bullet_list') return '<ul>' + block.items.map((item) => '<li>' + esc(item) + '</li>').join('') + '</ul>';
    if (block.type === 'numbered_list') return '<ol>' + block.items.map((item) => '<li>' + esc(item) + '</li>').join('') + '</ol>';
    if (block.type === 'quote') return '<blockquote>' + esc(block.text) + '</blockquote>';
    if (block.type === 'callout') return '<aside>' + esc(block.text) + '</aside>';
    return '<hr>';
  }).join('\n');
  return '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(doc.title) + '</title><style>body{font:16px/1.65 Georgia,serif;max-width:720px;margin:48px auto;padding:0 24px;color:#1b1b1b}h1,h2,h3{font-family:system-ui,sans-serif;line-height:1.25}blockquote{border-left:3px solid #bbb;margin:1em 0;padding-left:16px;color:#555}aside{background:#f3f3f3;border-radius:8px;padding:12px 16px}hr{border:0;border-top:1px solid #ccc;margin:2em 0}@page{margin:18mm}</style></head><body><h1>' + esc(doc.title) + '</h1>' + (doc.subtitle ? '<p><em>' + esc(doc.subtitle) + '</em></p>' : '') + body + '</body></html>';
}
function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type })); const link = document.createElement('a');
  link.href = url; link.download = name; link.click(); URL.revokeObjectURL(url);
}
function printHtml(html: string) {
  const frame = document.createElement('iframe'); frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument; if (!doc) { frame.remove(); return; }
  doc.open(); doc.write(html); doc.close();
  window.setTimeout(() => { frame.contentWindow?.focus(); frame.contentWindow?.print(); window.setTimeout(() => frame.remove(), 1500); }, 250);
}

function Auto({ value, onChange, onKeyDown, placeholder, className, focusKey }: { value: string; onChange: (value: string) => void; onKeyDown?: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void; placeholder: string; className?: string; focusKey: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const node = ref.current; if (node) { node.style.height = 'auto'; node.style.height = node.scrollHeight + 'px'; } }, [value]);
  return <textarea ref={ref} rows={1} data-focus={focusKey} className={'dcx-docs-text ' + (className || '')} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value.replace(/\n/g, ' '))} onKeyDown={onKeyDown}/>;
}

export function DocumentEditor({ artifact, onChange, onAsk, ...chrome }: { artifact: CreativeArtifact; onChange: (data: CreativeArtifact['data']) => void; onAsk?: (context: DesignCanvasAgentContext) => void; leading?: React.ReactNode; documentActions?: React.ReactNode; assistant?: React.ReactNode; assistantOpen?: boolean; onAssistantOpenChange?: (open: boolean) => void; assistantDock?: 'left' | 'right'; onAssistantDockChange?: (dock: 'left' | 'right') => void }) {
  const data = artifact.data as TextDocument;
  const [active, setActive] = useState('');
  const [menuFor, setMenuFor] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const past = useRef<TextDocument[]>([]); const future = useRef<TextDocument[]>([]); const lastPush = useRef(0);
  const focusNext = useRef<string>('');
  const [, bump] = useState(0);
  const commit = (next: TextDocument, coalesce = false) => {
    const now = Date.now();
    if (!coalesce || now - lastPush.current > 800) { past.current = [...past.current.slice(-99), data]; future.current = []; }
    lastPush.current = now; onChange(next);
  };
  const undo = () => { const prev = past.current.pop(); if (!prev) return; future.current.push(data); onChange(prev); bump((n) => n + 1); };
  const redo = () => { const next = future.current.pop(); if (!next) return; past.current.push(data); onChange(next); bump((n) => n + 1); };
  useEffect(() => {
    const key = focusNext.current; if (!key) return; focusNext.current = '';
    const node = document.querySelector<HTMLTextAreaElement>('[data-focus="' + key + '"]');
    if (node) { node.focus(); const end = node.value.length; node.setSelectionRange(end, end); }
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
      const target = event.target as HTMLElement | null; if (target && target.closest('.dcx-docs-paper') === null) return;
      event.preventDefault(); if (event.shiftKey) redo(); else undo();
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  });
  const blocks = data.blocks;
  const setBlocks = (next: DocumentBlock[], coalesce = false) => commit({ ...data, blocks: next }, coalesce);
  const replaceAt = (index: number, block: DocumentBlock, coalesce = false) => setBlocks(blocks.map((item, i) => i === index ? block : item), coalesce);
  const insertAfter = (index: number, block: DocumentBlock, focus = true) => { const next = [...blocks]; next.splice(index + 1, 0, block); setBlocks(next); if (focus) focusNext.current = block.id + ':0'; };
  const remove = (index: number, focusPrev = true) => {
    const prev = blocks[index - 1]; setBlocks(blocks.filter((_, i) => i !== index));
    if (focusPrev && prev) focusNext.current = prev.id + ':' + (isList(prev) ? prev.items.length - 1 : 0);
  };
  const turnInto = (index: number, kind: Kind) => {
    const block = blocks[index]; const tone = block.type === 'callout' ? block.tone : 'info';
    const next = build(kind, textOf(block), block.id, tone);
    replaceAt(index, next); focusNext.current = block.id + ':0'; setMenuFor('');
  };
  const move = (index: number, delta: -1 | 1) => { const to = index + delta; if (to < 0 || to >= blocks.length) return; const next = [...blocks]; const [item] = next.splice(index, 1); next.splice(to, 0, item); setBlocks(next); };
  const duplicate = (index: number) => { const source = blocks[index]; const copy = { ...JSON.parse(JSON.stringify(source)), id: makeId('docblock') } as DocumentBlock; insertAfter(index, copy, false); };

  const shortcuts: Array<[RegExp, Kind]> = [[/^### $/, 'h3'], [/^## $/, 'h2'], [/^# $/, 'h1'], [/^[-*] $/, 'bullet_list'], [/^1[.)] $/, 'numbered_list'], [/^> $/, 'quote']];
  const onTextChange = (index: number, value: string) => {
    const block = blocks[index];
    if (block.type === 'paragraph') {
      const hit = shortcuts.find(([re]) => re.test(value));
      if (hit) { replaceAt(index, build(hit[1], '', block.id)); focusNext.current = block.id + ':0'; return; }
      replaceAt(index, { ...block, text: value }, true); setMenuFor(value.startsWith('/') ? block.id : '');
      return;
    }
    if (block.type === 'heading' || block.type === 'quote' || block.type === 'callout') replaceAt(index, { ...block, text: value } as DocumentBlock, true);
  };
  const onBlockKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>, index: number) => {
    const block = blocks[index]; const value = event.currentTarget.value; const node = event.currentTarget;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (block.type === 'paragraph' && value.startsWith('/')) { const match = slashMatches(value)[0]; if (match) { replaceAt(index, build(match.kind, '', block.id)); focusNext.current = block.id + ':0'; setMenuFor(''); } return; }
      if (block.type === 'paragraph' && value.trim() === '---') { replaceAt(index, build('divider', '', block.id)); insertAfter(index, build('paragraph', '')); return; }
      insertAfter(index, build('paragraph', ''));
    } else if (event.key === 'Backspace' && value === '' ) {
      event.preventDefault();
      if (block.type !== 'paragraph') replaceAt(index, build('paragraph', '', block.id)), focusNext.current = block.id + ':0';
      else if (blocks.length > 1) remove(index);
    } else if (event.key === 'ArrowUp' && node.selectionStart === 0 && index > 0) { const prev = blocks[index - 1]; focusNext.current = prev.id + ':' + (isList(prev) ? prev.items.length - 1 : 0); bump((n) => n + 1); }
    else if (event.key === 'ArrowDown' && node.selectionStart === value.length && index < blocks.length - 1) { focusNext.current = blocks[index + 1].id + ':0'; bump((n) => n + 1); }
    else if (event.key === 'Escape') setMenuFor('');
  };
  const onItemKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>, index: number, itemIndex: number) => {
    const block = blocks[index]; if (!isList(block)) return; const value = event.currentTarget.value;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (value === '') {
        const items = block.items.filter((_, i) => i !== itemIndex);
        if (!items.length) { replaceAt(index, build('paragraph', '', block.id)); focusNext.current = block.id + ':0'; return; }
        const next = [...blocks]; next[index] = { ...block, items } as DocumentBlock; const para = build('paragraph', ''); next.splice(index + 1, 0, para); setBlocks(next); focusNext.current = para.id + ':0'; return;
      }
      const items = [...block.items]; items.splice(itemIndex + 1, 0, ''); replaceAt(index, { ...block, items } as DocumentBlock); focusNext.current = block.id + ':' + (itemIndex + 1);
    } else if (event.key === 'Backspace' && value === '') {
      event.preventDefault();
      if (block.items.length === 1) { replaceAt(index, build('paragraph', '', block.id)); focusNext.current = block.id + ':0'; return; }
      replaceAt(index, { ...block, items: block.items.filter((_, i) => i !== itemIndex) } as DocumentBlock); focusNext.current = block.id + ':' + Math.max(0, itemIndex - 1);
    }
  };
  const slashMatches = (value: string) => { const q = value.slice(1).toLowerCase().trim(); return KINDS.filter((k) => !q || k.label.toLowerCase().includes(q) || k.keywords.includes(q)); };

  const words = useMemo(() => (data.title + ' ' + data.subtitle + ' ' + blocks.map(textOf).join(' ')).trim().split(/\s+/).filter(Boolean).length, [data, blocks]);
  const flash = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(''), 1800); };
  const slug = (artifact.name || 'document').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  let numbered = 0;
  return <Frame artifact={artifact} stageLabel="Document editor" selection={{ id: active || artifact.id, kind: 'document' }} chrome={chrome}>
    <div className="dcx-docs-stage">
      <div className="dcx-docs-bar" role="toolbar" aria-label="Document tools">
        <div className="dcx-docs-bar-group">
          <button type="button" aria-label="Undo" title="Undo" disabled={!past.current.length} onClick={undo}><Undo2 size={16}/></button>
          <button type="button" aria-label="Redo" title="Redo" disabled={!future.current.length} onClick={redo}><Redo2 size={16}/></button>
        </div>
        <div className="dcx-docs-bar-group">
          {KINDS.slice(0, 8).filter((k) => ['h1', 'h2', 'bullet_list', 'numbered_list', 'quote', 'callout'].includes(k.kind)).map((k) => <button key={k.kind} type="button" title={k.label} aria-label={k.label} onClick={() => { const index = Math.max(0, blocks.findIndex((b) => b.id === active)); if (blocks[index]) turnInto(index, k.kind); else insertAfter(-1, build(k.kind, '')); }}>{k.icon}</button>)}
          <button type="button" title="Divider" aria-label="Insert divider" onClick={() => { const index = Math.max(0, blocks.findIndex((b) => b.id === active)); insertAfter(index, build('divider', ''), false); }}><Minus size={16}/></button>
        </div>
        <span className="dcx-docs-count">{words} {words === 1 ? 'word' : 'words'} · {Math.max(1, Math.round(words / 220))} min read</span>
        <div className="dcx-docs-bar-group dcx-docs-bar-end">
          {onAsk ? <button type="button" className="dcx-docs-ask" onClick={() => onAsk({ ...askContext(artifact, active ? 'document-block' : 'document', active ? 'Selected block' : 'Edit this document'), comment: active ? 'Improve the selected block, keeping its meaning.' : undefined })}><Sparkles size={14}/> Ask AgentSam</button> : null}
          <div className="dcx-docs-export">
            <button type="button" aria-haspopup="menu" aria-expanded={exportOpen} onClick={() => setExportOpen(!exportOpen)}><Download size={14}/> Export <ChevronDown size={12}/></button>
            {exportOpen ? <div className="dcx-docs-menu" role="menu" onMouseLeave={() => setExportOpen(false)}>
              <button role="menuitem" onClick={() => { saveFile(slug + '.md', toMarkdown(data), 'text/markdown'); setExportOpen(false); }}><Download size={14}/> Markdown (.md)</button>
              <button role="menuitem" onClick={() => { saveFile(slug + '.html', toHtml(data), 'text/html'); setExportOpen(false); }}><Download size={14}/> HTML (.html)</button>
              <button role="menuitem" onClick={() => { printHtml(toHtml(data)); setExportOpen(false); }}><Printer size={14}/> PDF (print)</button>
              <button role="menuitem" onClick={() => { void navigator.clipboard?.writeText(toMarkdown(data)).then(() => flash('Copied as Markdown')); setExportOpen(false); }}><Copy size={14}/> Copy as Markdown</button>
            </div> : null}
          </div>
        </div>
      </div>
      <div className="dcx-docs-scroll">
        <article className="dcx-docs-paper">
          <Auto className="dcx-docs-title" focusKey="title" value={data.title} placeholder="Untitled document" onChange={(title) => commit({ ...data, title }, true)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); focusNext.current = 'subtitle'; bump((n) => n + 1); } }}/>
          <Auto className="dcx-docs-subtitle" focusKey="subtitle" value={data.subtitle} placeholder="Add a short description" onChange={(subtitle) => commit({ ...data, subtitle }, true)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (blocks[0]) focusNext.current = blocks[0].id + ':0'; else insertAfter(-1, build('paragraph', '')); bump((n) => n + 1); } }}/>
          <div className="dcx-docs-blocks">
            {blocks.map((block, index) => {
              const kind = kindOf(block); if (block.type !== 'numbered_list') numbered = 0;
              return <div key={block.id} className={'dcx-docs-block is-' + kind + (active === block.id ? ' is-active' : '')} onFocusCapture={() => setActive(block.id)}>
                <div className="dcx-docs-gutter">
                  <button type="button" className="dcx-docs-handle" aria-label="Block options" title="Block options" onClick={() => setMenuFor(menuFor === 'opt:' + block.id ? '' : 'opt:' + block.id)}><GripVertical size={15}/></button>
                  {menuFor === 'opt:' + block.id ? <div className="dcx-docs-menu dcx-docs-block-menu" role="menu" onMouseLeave={() => setMenuFor('')}>
                    <span className="dcx-docs-menu-label">Turn into</span>
                    {KINDS.map((k) => <button key={k.kind} role="menuitem" className={k.kind === kind ? 'is-current' : ''} onClick={() => turnInto(index, k.kind)}>{k.icon}{k.label}</button>)}
                    <hr/>
                    <button role="menuitem" onClick={() => { move(index, -1); setMenuFor(''); }} disabled={index === 0}><ArrowUp size={14}/> Move up</button>
                    <button role="menuitem" onClick={() => { move(index, 1); setMenuFor(''); }} disabled={index === blocks.length - 1}><ArrowDown size={14}/> Move down</button>
                    <button role="menuitem" onClick={() => { duplicate(index); setMenuFor(''); }}><Copy size={14}/> Duplicate</button>
                    <button role="menuitem" className="is-danger" onClick={() => { remove(index, false); setMenuFor(''); }}><Trash2 size={14}/> Delete</button>
                  </div> : null}
                </div>
                <div className="dcx-docs-body">
                  {block.type === 'divider' ? <hr tabIndex={0} data-focus={block.id + ':0'} onKeyDown={(event) => { if (event.key === 'Backspace' || event.key === 'Delete') { event.preventDefault(); remove(index); } else if (event.key === 'Enter') { event.preventDefault(); insertAfter(index, build('paragraph', '')); } }}/> : null}
                  {isList(block) ? <ul className={block.type === 'numbered_list' ? 'is-numbered' : ''} role="list">{block.items.map((item, itemIndex) => <li key={itemIndex}><span className="dcx-docs-marker" aria-hidden="true">{block.type === 'numbered_list' ? ++numbered + '.' : '•'}</span><Auto focusKey={block.id + ':' + itemIndex} value={item} placeholder={placeholders[kind]} onChange={(value) => replaceAt(index, { ...block, items: block.items.map((entry, i) => i === itemIndex ? value : entry) } as DocumentBlock, true)} onKeyDown={(event) => onItemKey(event, index, itemIndex)}/></li>)}</ul> : null}
                  {block.type === 'callout' ? <div className={'dcx-docs-callout is-' + block.tone}><select aria-label="Callout tone" value={block.tone} onChange={(event) => replaceAt(index, { ...block, tone: event.target.value as 'info' | 'success' | 'warning' })}><option value="info">Info</option><option value="success">Success</option><option value="warning">Attention</option></select><Auto focusKey={block.id + ':0'} value={block.text} placeholder={placeholders.callout} onChange={(value) => onTextChange(index, value)} onKeyDown={(event) => onBlockKey(event, index)}/></div> : null}
                  {block.type === 'heading' || block.type === 'paragraph' || block.type === 'quote' ? <Auto focusKey={block.id + ':0'} className={'is-' + kind} value={block.text} placeholder={index === 0 && !block.text ? placeholders.paragraph : placeholders[kind]} onChange={(value) => onTextChange(index, value)} onKeyDown={(event) => onBlockKey(event, index)}/> : null}
                  {menuFor === block.id && block.type === 'paragraph' && block.text.startsWith('/') ? <div className="dcx-docs-menu dcx-docs-slash" role="listbox">{slashMatches(block.text).length ? slashMatches(block.text).map((k) => <button key={k.kind} role="option" aria-selected="false" onMouseDown={(event) => { event.preventDefault(); replaceAt(index, build(k.kind, '', block.id)); focusNext.current = block.id + ':0'; setMenuFor(''); bump((n) => n + 1); }}>{k.icon}<span><strong>{k.label}</strong><small>{k.hint}</small></span></button>) : <span className="dcx-docs-menu-label">No matching blocks</span>}</div> : null}
                </div>
              </div>;
            })}
            <button type="button" className="dcx-docs-tail" onClick={() => { const last = blocks[blocks.length - 1]; if (last && last.type === 'paragraph' && !last.text) { focusNext.current = last.id + ':0'; bump((n) => n + 1); } else insertAfter(blocks.length - 1, build('paragraph', '')); }} aria-label="Add a block at the end"> </button>
          </div>
        </article>
      </div>
      {notice ? <div className="dcx-toast" role="status">{notice}</div> : null}
    </div>
  </Frame>;
}
