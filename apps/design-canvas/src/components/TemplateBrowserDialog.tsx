import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Image as ImageIcon, Layers3, Search, Sparkles } from 'lucide-react';

export type TemplateBrowserItem = {
  id: string;
  kind: string;
  title: string;
  description: string;
  category?: string;
  payloadUrl: string | null;
  previewUrl?: string | null;
  cover?: string;
  specs?: Record<string, unknown>;
  renderer?: string | null;
};

type TemplateCategory = 'for-you' | 'design' | 'pages' | 'documents' | 'slides' | 'sheets' | 'images';
type Props = {
  open: boolean;
  initialCategory?: TemplateCategory;
  templates: TemplateBrowserItem[];
  loading?: boolean;
  error?: string;
  actionError?: string;
  busyId?: string;
  onClose: () => void;
  onSelectTemplate: (template: TemplateBrowserItem) => Promise<boolean>;
};

const categories: Array<{ id: TemplateCategory; label: string }> = [
  { id: 'for-you', label: 'For you' },
  { id: 'design', label: 'Design' },
  { id: 'pages', label: 'Pages' },
  { id: 'documents', label: 'Docs' },
  { id: 'slides', label: 'Slides' },
  { id: 'sheets', label: 'Sheets' },
  { id: 'images', label: 'Images' },
];
const kinds: Record<Exclude<TemplateCategory, 'for-you'>, string[]> = {
  design: ['design_template','design_system_template','whiteboard_template'],
  pages: ['page_template', 'page'],
  documents: ['document_template'],
  slides: ['presentation_template', 'slide_template'],
  sheets: ['sheet_template', 'spreadsheet_template'],
  images: ['image_generation_template', 'image_template'],
};

function readColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback;
}

function readObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}; }
    catch { return {}; }
  }
  return {};
}

function TemplateVisual({ template }: { template: TemplateBrowserItem }) {
  const specs = template.specs || {};
  const visual = readObject(specs.visual_system);
  const accent = readColor(visual.accent, 'var(--dcx-blue)');
  const cover = String(visual.cover || '');
  const paper = readColor(visual.background, cover === 'bold-orange' ? accent : 'var(--dcx-template-paper)');
  const tone = String(visual.tone || '');
  const imageTreatment = String(visual.image_treatment || visual.imageTreatment || '');
  const style = { '--dcx-template-accent': accent, '--dcx-template-paper': paper } as CSSProperties;
  if (template.previewUrl) return <div className="dcx-template-card-art"><img src={template.previewUrl} alt="" loading="lazy"/></div>;
  if (template.cover) return <div className="dcx-template-card-art dcx-template-card-art-cover"><img src={template.cover} alt="" loading="lazy" decoding="async"/></div>;
  if (template.kind === 'image_generation_template' || template.kind === 'image_template') {
    const needsReference = String(specs.reference_input || '') === 'required-upload';
    return <div className="dcx-template-card-art dcx-template-art-image" style={style}>
      <div className="dcx-template-image-sheet"><span className="dcx-template-image-orbit"/><span className="dcx-template-image-core"><ImageIcon size={30}/></span><span className="dcx-template-image-caption">{needsReference ? 'REFERENCE REQUIRED' : 'IMAGE PROMPT'}</span></div>
    </div>;
  }
  if (template.kind === 'page_template' || template.kind === 'page') {
    return <div className="dcx-template-card-art dcx-template-art-page" style={style}>
      <div className="dcx-template-page-preview"><strong>{template.title}</strong><span/><i/><i/><b/><b/><small>EDITABLE PAGE</small></div>
    </div>;
  }
  if (template.kind === 'document_template') {
    return <div className="dcx-template-card-art dcx-template-art-document" style={style}>
      <div className="dcx-template-document-preview"><small>DOCUMENT</small><strong>{template.title}</strong><span/><i/><i/><i/><b/><b/></div>
    </div>;
  }
  if (template.kind === 'sheet_template' || template.kind === 'spreadsheet_template') {
    return <div className="dcx-template-card-art dcx-template-art-sheet" style={style}>
      <div className="dcx-template-sheet-preview"><strong>{template.title}</strong><div>{Array.from({ length: 12 }, (_, index) => <i key={index}/>)}</div><small>EDITABLE CELLS</small></div>
    </div>;
  }
  const slideCount = Number(specs.slide_count || 1);
  const visualClass = [template.kind === 'presentation_template' ? 'is-presentation' : 'is-slide', cover === 'bold-orange' ? 'is-bold-orange' : '', tone === 'warm-editorial' ? 'is-warm-editorial' : '', imageTreatment === 'portrait-led' ? 'is-portrait-led' : ''].filter(Boolean).join(' ');
  return <div className={'dcx-template-card-art ' + visualClass} style={style}>
    <div className="dcx-template-sheet-stack"><span/><span/></div>
    <div className="dcx-template-sheet">
      <div className="dcx-template-sheet-kicker">{template.category || (template.kind === 'presentation_template' ? 'PRESENTATION' : 'SLIDE LAYOUT')}</div>
      <div className="dcx-template-sheet-title">{template.title}</div>
      <div className="dcx-template-sheet-accent"/>
      <div className="dcx-template-sheet-lines"><i/><i/><i/></div>
      <div className="dcx-template-sheet-blocks"><i/><i/><i/></div>
      {template.kind === 'presentation_template' ? <small>{slideCount} editable slides</small> : null}
    </div>
  </div>;
}

export function TemplateBrowserDialog({ open, initialCategory = 'for-you', templates, loading = false, error = '', actionError = '', busyId = '', onClose, onSelectTemplate }: Props) {
  const [category, setCategory] = useState<TemplateCategory>('for-you');
  const [query, setQuery] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => { if (open) { setCategory(initialCategory); setQuery(''); } }, [open, initialCategory]);
  const visible = useMemo(() => {
    const categoryItems = category === 'for-you' ? templates : templates.filter((item) => kinds[category].includes(item.kind) || (category === 'design' && /design|brand|creative|portfolio|moodboard/i.test([item.category,item.title].join(' '))));
    const search = query.trim().toLowerCase();
    return categoryItems.filter((item) => !search || [item.title, item.description, item.category || '', item.kind].join(' ').toLowerCase().includes(search))
      .sort((a, b) => Number(Boolean(b.payloadUrl && b.previewUrl)) - Number(Boolean(a.payloadUrl && a.previewUrl)));
  }, [category, query, templates]);
  const groups = useMemo(() => {
    const stock = visible.filter(item => item.kind === 'slide_template');
    const prompts = visible.filter(item => item.kind === 'image_generation_template' || item.kind === 'image_template');
    const native = visible.filter(item => !stock.includes(item) && !prompts.includes(item));
    return [
      { title: category === 'slides' ? 'Complete presentations' : 'Editable templates', items: native },
      { title: 'Reusable stock slides', items: stock },
      { title: 'Image generation presets', items: prompts },
    ].filter(group => group.items.length);
  }, [visible, category]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const themeRoot = document.querySelector<HTMLElement>('.dcx-root');
    const theme = getComputedStyle(themeRoot || document.documentElement);
    for (const token of ['bg', 'panel', 'raised', 'hover', 'line', 'text', 'muted', 'blue']) {
      const value = theme.getPropertyValue('--dcx-' + token).trim();
      if (value) backdropRef.current?.style.setProperty('--dcx-' + token, value);
    }
    if (themeRoot?.classList.contains('is-gallery')) {
      for (const [token, source] of Object.entries({
        bg: '--dcx-library-bg', panel: '--dcx-library-popover', raised: '--dcx-library-control',
        hover: '--dcx-library-hover', line: '--dcx-library-border',
        text: '--dcx-library-fg', muted: '--dcx-library-muted'
      })) {
        const value = theme.getPropertyValue(source).trim();
        if (value) backdropRef.current?.style.setProperty('--dcx-' + token, value);
      }
    }
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onCloseRef.current(); }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),[tabindex="0"]'));
        if (!focusable.length) return;
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener('keydown', onKeyDown); };
  }, [open]);

  if (!open) return null;
  const emptyCopy = category === 'pages'
    ? 'No Page templates match this search.'
    : category === 'documents'
      ? 'No Document templates match this search.'
      : category === 'sheets'
      ? 'No Spreadsheet templates match this search.'
      : category === 'slides'
        ? 'No Slides templates match this search.'
        : category === 'images'
          ? 'No Image templates match this search.'
          : 'No templates match this search.';

  return createPortal(
    <div ref={backdropRef} className="dcx-template-browser-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="dcx-template-browser" role="dialog" aria-modal="true" aria-labelledby="dcx-template-browser-title" ref={dialogRef}>
        <header className="dcx-template-browser-header">
          <button ref={closeRef} className="dcx-template-browser-close" type="button" onClick={onClose} aria-label="Close template browser"><ArrowLeft size={21}/></button><h2 id="dcx-template-browser-title">Templates</h2>
        </header>
        <nav className="dcx-template-browser-tabs" role="tablist" aria-label="Template categories">
          {categories.map((item) => <button key={item.id} type="button" role="tab" aria-selected={category === item.id} className={category === item.id ? 'active' : ''} onClick={() => setCategory(item.id)}>{item.label}</button>)}
        </nav>
        <div className="dcx-template-browser-toolbar">
          <div className="dcx-template-browser-search"><Search size={16}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search templates" aria-label="Search templates"/></div>
          <span className="dcx-template-count">{loading ? 'Loading catalog…' : ''}</span>
        </div>
        {(error || actionError) ? <div className="dcx-template-browser-alert" role="alert">{actionError || error}</div> : null}
        <div className="dcx-template-browser-scroll">
          <section className="dcx-template-results" aria-label={`${category} templates`}>
            {loading && !templates.length ? <div className="dcx-template-loading" role="status"><span/><span/><span/><small>Loading shared templates…</small></div>
                : visible.length ? <div className="dcx-template-groups">{groups.map(group => <section key={group.title} className="dcx-template-group" aria-label={group.title}><div className="dcx-template-group-heading" hidden={group.title === 'Editable templates'}><h3>{group.title}</h3><span>{group.items.length}</span></div><div className="dcx-template-card-grid">{group.items.map((template) => <article className="dcx-template-card" key={template.id}>
                  <button type="button" className="dcx-template-card-select" onClick={() => void onSelectTemplate(template)} disabled={busyId === template.id || !template.payloadUrl} aria-label={`Use ${template.title}`} aria-busy={busyId === template.id}>
                    <TemplateVisual template={template}/>
                    <span className="dcx-template-card-copy"><strong>{template.title}</strong><small>{template.kind === 'presentation_template' ? (Number(template.specs?.slide_count) > 0 ? `${Number(template.specs?.slide_count)} editable slides` : 'Presentation') : template.kind === 'slide_template' ? 'Stock slide' : template.kind === 'page_template' || template.kind === 'page' ? 'Page' : template.kind === 'document_template' ? 'Document' : template.kind === 'spreadsheet_template' || template.kind === 'sheet_template' ? 'Spreadsheet' : 'Image preset'}</small></span>

                  </button>
                  {!template.payloadUrl ? <span className="dcx-template-card-unavailable">Template payload not registered</span> : null}
                </article>)}</div></section>)}</div>
                  : <div className="dcx-template-empty"><Sparkles size={24}/><strong>{emptyCopy}</strong><p>{category === 'pages' || category === 'documents' || category === 'sheets' ? 'Clear your search to see available templates.' : 'Try another search or choose a different category.'}</p></div>}
          </section>

        </div>
      </section>
    </div>,
    document.body,
  );
}
