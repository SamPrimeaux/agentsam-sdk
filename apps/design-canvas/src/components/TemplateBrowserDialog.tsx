import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowDown, Code2, CircleDot, ShieldCheck, Image as ImageIcon, Layers3, Search, Sparkles, Pencil } from 'lucide-react';
import { cachedSourceDocument, loadSourceDocument } from '../source-documents';

export type TemplateBrowserItem = {
  id: string;
  app?: string;
  kind: string;
  title: string;
  description: string;
  category?: string;
  pack?: string | null;
  packSlug?: string | null;
  payloadUrl: string | null;
  localWorkflowTemplateId?: string;
  previewUrl?: string | null;
  cover?: string;
  specs?: Record<string, unknown>;
  renderer?: string | null;
  version?: number;
  sortOrder?: number;
  payloadHash?: string | null;
  canEdit?: boolean;
  canManage?: boolean;
  canMakeCopy?: boolean;
  ownedByAccount?: boolean;
  compatibleApps?: string[];
  useCase?: string;
  tags?: string[];
};

export type TemplateCategory = 'for-you' | 'design' | 'pages' | 'documents' | 'slides' | 'sheets' | 'images' | 'code' | 'automations';
type Props = {
  open: boolean;
  inline?: boolean;
  initialCategory?: TemplateCategory;
  templates: TemplateBrowserItem[];
  loading?: boolean;
  error?: string;
  actionError?: string;
  busyId?: string;
  onClose: () => void;
  onSelectTemplate: (template: TemplateBrowserItem) => Promise<boolean>;
  onEditTemplate?: (template: TemplateBrowserItem) => Promise<boolean>;
  onManageTemplate?: (template: TemplateBrowserItem) => void;
};

const categories: Array<{ id: TemplateCategory; label: string }> = [
  { id: 'for-you', label: 'For you' },
  { id: 'design', label: 'Design' },
  { id: 'pages', label: 'Pages' },
  { id: 'documents', label: 'Docs' },
  { id: 'slides', label: 'Slides' },
  { id: 'sheets', label: 'Sheets' },
  { id: 'images', label: 'Images' },
  { id: 'code', label: 'Code & UI' },
  { id: 'automations', label: 'Automations' },
];
const kinds: Record<Exclude<TemplateCategory, 'for-you'>, string[]> = {
  design: ['design_template','design_system_template','whiteboard_template'],
  pages: ['page_template', 'page'],
  documents: ['document_template'],
  slides: ['presentation_template', 'slide_template'],
  sheets: ['sheet_template', 'spreadsheet_template'],
  images: ['image_generation_template', 'image_template'],
  code: ['code_template', 'source_html_template'],
  automations: ['automation_template'],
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

function TemplateEditorialArtwork({ template, style, slideCount }: { template: TemplateBrowserItem; style: CSSProperties; slideCount: number }) {
  const key = [template.id, template.title, template.category].join(' ').toLowerCase();
  const isDeck = template.kind === 'presentation_template';
  const isPhoto = /photograph|photo gallery|photo portfolio|image portfolio/.test(key);
  const isType = /typeface|typography|type system/.test(key);
  const isBrand = !isPhoto && !isType && /brand|identity|logo|iconography|color palette|applications/.test(key);
  const isBrandCover = isBrand && isDeck;
  const isPalette = /color|palette/.test(template.title.toLowerCase());
  const isTypography = /typography|typeface/.test(template.title.toLowerCase());
  const isLogo = /logo|lockup|mark/.test(template.title.toLowerCase());
  const isIconography = /icon/.test(template.title.toLowerCase());
  const isApplications = /application|in use|touchpoint/.test(template.title.toLowerCase());
  const isPhotoGallery = /photo|image gallery|portfolio/.test(template.title.toLowerCase());
  const family = isPhoto ? 'photo' : isType || isTypography ? 'type' : isBrand ? 'brand' : /strategy|business|review|launch|case study|growth/.test(key) ? 'business' : 'editorial';
  return <div className={`dcx-template-card-art dcx-template-art-editorial is-${family} ${isDeck ? 'is-deck' : 'is-slide'}`} style={style}>
    <div className="dcx-template-art-meta"><span>{isBrand ? 'IDENTITY SYSTEM' : isPhoto ? 'VISUAL PORTFOLIO' : isType ? 'TYPE & MARK' : template.category || 'CREATIVE TEMPLATE'}</span><span>{isDeck ? `${slideCount} PARTS` : 'EDITABLE'}</span></div>
    <div className="dcx-template-art-body">
      <div className="dcx-template-art-copy"><strong>{template.title}</strong><small>{isBrand ? 'Identity · Rules · Applications' : isPhoto ? 'Sequence · Projects · Credits' : isType ? 'Letterform · Hierarchy · Lockup' : isDeck ? 'A complete, editable starting point' : 'A reusable composition'}</small></div>
      <div className={`dcx-template-art-composition ${isPalette ? 'is-palette' : ''} ${isTypography ? 'is-typography' : ''} ${isLogo ? 'is-logo' : ''} ${isIconography ? 'is-iconography' : ''} ${isApplications ? 'is-applications' : ''} ${isPhotoGallery ? 'is-photo-gallery' : ''}`}>
        {isBrandCover ? <div className="dcx-template-art-brand-cover"><span className="brand-mark"><i/><i/><i/></span><span className="brand-cover-swatches">{Array.from({ length: 5 }, (_, index) => <i key={index}/>)}</span><span className="brand-cover-pages"><i/><i/><i/></span></div>
          : isPalette ? <div className="dcx-template-art-palette">{Array.from({ length: 6 }, (_, index) => <i key={index}/>)}</div>
          : isTypography || isType ? <div className="dcx-template-art-type-specimen"><strong>Aa</strong><span>Ag</span><small>DISPLAY / TEXT / CAPTION</small></div>
          : isLogo ? <div className="dcx-template-art-logo-system"><span className="mark"><i/><i/><i/></span><span className="wordmark">WORDMARK</span><span className="clearspace"/></div>
          : isIconography ? <div className="dcx-template-art-icon-grid">{Array.from({ length: 9 }, (_, index) => <i key={index}/>)}</div>
          : isApplications ? <div className="dcx-template-art-device-row"><span className="browser"><i/><i/><b/><small/></span><span className="phone"><i/><b/></span><span className="print"><i/><b/></span></div>
          : isPhoto || isPhotoGallery ? <div className="dcx-template-art-photo-grid"><i/><i/><i/><i/><i/></div>
          : family === 'business' ? <div className="dcx-template-art-business-grid"><span className="chart"><i/><i/><i/><i/><i/></span><span className="timeline"><i/><i/><i/></span><span className="summary"><i/><i/><i/></span></div>
          : <div className="dcx-template-art-spread"><span className="page"><i/><i/><b/><small/></span><span className="page"><i/><i/><b/></span><span className="page"><i/><b/><small/></span></div>}
      </div>
    </div>
    <div className="dcx-template-art-footer"><span>{isBrand ? 'SYSTEM / CONSISTENCY / USAGE' : isPhoto ? 'SELECTED WORK / EDITORIAL SEQUENCE' : isType ? 'FORM / SCALE / SPACING' : 'STRUCTURE / CONTENT / DETAIL'}</span><span>{isDeck ? '01—' + String(slideCount).padStart(2, '0') : '01'}</span></div>
  </div>;
}

function SourcePreview({template}:{template:TemplateBrowserItem}){
 const frame=useRef<HTMLDivElement>(null);
 const [scale,setScale]=useState(0);
 const [inView,setInView]=useState(false);
 const specs=template.specs||{};
 const width=Math.max(320,Math.min(2400,Number(specs.width)||1440));
 const height=Math.max(240,Math.min(1800,Number(specs.height)||900));
 const family=String(specs.family||"");
 const filename=String(specs.filename||"");
 const key=family+"/"+filename;
 const [body,setBody]=useState<string|undefined>(()=>cachedSourceDocument(key));
 useEffect(()=>{
   const node=frame.current;if(!node)return;
   const resize=()=>setScale(Math.min(node.clientWidth/width,node.clientHeight/height));
   resize();const observer=new ResizeObserver(resize);observer.observe(node);const visibility=new IntersectionObserver(entries=>setInView(Boolean(entries[0]?.isIntersecting)),{rootMargin:"100px"});visibility.observe(node);return()=>{observer.disconnect();visibility.disconnect();};
 },[width,height]);
 useEffect(()=>{
   if(body!==undefined||!inView)return;
   let live=true;
   const hosted=location.pathname.startsWith("/primetech")?"/primetech/sources":"/design-canvas/sources";
   void loadSourceDocument(hosted,key).then(found=>found??loadSourceDocument("./sources",key)).then(found=>{if(live&&found!==undefined)setBody(found);});
   return()=>{live=false;};
 },[key,inView,body]);
 const safePath=[family,...filename.split("/")].map(encodeURIComponent).join("/");
 const base=new URL((location.pathname.startsWith("/primetech")?"/primetech/sources/":"/design-canvas/sources/")+safePath,location.origin);
 const root=new URL("./",base).href;
 const content=body?(/<head(?:\s|>)/i.test(body)?body.replace(/<head([^>]*)>/i,match=>match+'<base href="'+root+'">'):'<head><base href="'+root+'"></head>'+body):"";
 return <div ref={frame} className="dcx-template-card-art dcx-source-preview">{content&&inView?<iframe title={template.title+" preview"} sandbox="allow-scripts" referrerPolicy="no-referrer" tabIndex={-1} loading="lazy" srcDoc={content} style={{width,height,transform:"translate(-50%,-50%) scale("+scale+")"}}/>:<span className="dcx-template-document-preview"><Code2 size={24}/>{template.title}</span>}</div>;
}
function TemplateVisual({ template }: { template: TemplateBrowserItem }) {
  const [previewFailed, setPreviewFailed] = useState(false);
  const specs = template.specs || {};
  const visual = readObject(specs.visual_system);
  const accent = readColor(visual.accent, 'var(--dcx-blue)');
  const cover = String(visual.cover || '');
  const paper = readColor(visual.background, cover === 'bold-orange' ? accent : 'var(--dcx-panel)');
  const style = { '--dcx-template-accent': accent, '--dcx-template-paper': paper } as CSSProperties;
  if (template.localWorkflowTemplateId) return <div className="dcx-template-card-art dcx-template-workflow-preview" aria-hidden="true">
    <div><ShieldCheck size={15}/><i/></div><ArrowDown size={13}/>
    <div><ShieldCheck size={15}/><i/></div><ArrowDown size={13}/>
    <div><CircleDot size={15}/><i/></div>
  </div>;
  if (template.previewUrl && !previewFailed) return <div className="dcx-template-card-art"><img src={template.previewUrl} alt="" loading="lazy" onError={() => setPreviewFailed(true)}/></div>;
  if (template.kind === 'source_reference') return <SourcePreview template={template}/>;
  if (template.kind === 'code_template') return <div className="dcx-template-card-art dcx-template-art-document" style={style}>
    <div className="dcx-template-document-preview"><small>EDITABLE ARTBOARD</small><Code2 size={24} aria-hidden="true"/><strong>{template.title}</strong><small>HTML · linked source files</small><small>Creates a saved code project</small></div>
  </div>;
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
  return <TemplateEditorialArtwork template={template} style={style} slideCount={slideCount}/>;
}

export function TemplateBrowserDialog({ open, inline = false, initialCategory = 'for-you', templates, loading = false, error = '', actionError = '', busyId = '', onClose, onSelectTemplate, onEditTemplate, onManageTemplate }: Props) {
  const [category, setCategory] = useState<TemplateCategory>('for-you');
  const [query, setQuery] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => { if (open) { setCategory(initialCategory); setQuery(''); } }, [open, initialCategory]);
  const visible = useMemo(() => {
    const categoryItems = category === 'for-you' ? templates.filter(item => item.kind !== 'source_reference' && item.kind !== 'code_template') : templates.filter((item) => kinds[category].includes(item.kind) || (category === 'code' && item.kind === 'source_reference') || (category === 'design' && item.kind !== 'source_reference' && /design|brand|creative|portfolio|moodboard/i.test([item.category,item.title].join(' '))));
    const search = query.trim().toLowerCase();
    return categoryItems.filter((item) => !search || [item.title, item.description, item.category || '', item.pack || '', item.kind].join(' ').toLowerCase().includes(search))
      .sort((a, b) => Number(Boolean(b.payloadUrl && b.previewUrl)) - Number(Boolean(a.payloadUrl && a.previewUrl)) || (a.sortOrder ?? 999999) - (b.sortOrder ?? 999999) || a.title.localeCompare(b.title));
  }, [category, query, templates]);
  const showCatalogError = Boolean(error) && !(category === 'automations' && templates.some(template => template.localWorkflowTemplateId) && /\(404\)/.test(error));
  const groups = useMemo(() => {
    if (category === 'code') {
      const byCategory = new Map<string, TemplateBrowserItem[]>();
      for (const item of visible) {
        const name = item.category || 'Other artboards';
        byCategory.set(name, [...(byCategory.get(name) || []), item]);
      }
      return Array.from(byCategory, ([title, items]) => ({ title, items }));
    }
    const stock = visible.filter(item => item.kind === 'slide_template');
    const prompts = visible.filter(item => item.kind === 'image_generation_template' || item.kind === 'image_template');
    const native = visible.filter(item => !stock.includes(item) && !prompts.includes(item));
    const fallbackTitle = category === 'documents' ? 'Document templates' : category === 'slides' ? 'Complete presentations' : category === 'automations' ? 'Automation workflows' : 'Editable templates';
    const general: TemplateBrowserItem[] = [];
    const packs = new Map<string, TemplateBrowserItem[]>();
    for (const item of native) {
      const packTitle = item.pack?.trim() || item.packSlug?.replace(/[-_]+/g, ' ').replace(/\b\w/g, character => character.toUpperCase()) || '';
      if (!packTitle) general.push(item);
      else packs.set(packTitle, [...(packs.get(packTitle) || []), item]);
    }
    return [
      { title: fallbackTitle, items: general },
      ...Array.from(packs, ([title, items]) => ({ title, items })),
      { title: 'Reusable stock slides', items: stock },
      { title: 'Image generation presets', items: prompts },
    ].filter(group => group.items.length);
  }, [visible, category]);

  useEffect(() => {
    if (!open || inline) return;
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
  }, [open, inline]);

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
          : category === 'automations'
            ? 'No automation workflows match this search.'
          : category === 'code'
            ? 'No editable code templates match this search.'
            : 'No templates match this search.';

  const content = (
    <div ref={backdropRef} className={inline?"dcx-template-inline":"dcx-template-browser-backdrop"} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="dcx-template-browser" role={inline?"region":"dialog"} aria-modal={inline?undefined:true} aria-labelledby="dcx-template-browser-title" ref={dialogRef}>
        <header className="dcx-template-browser-header">
          {!inline&&<button ref={closeRef} className="dcx-template-browser-close" type="button" onClick={onClose} aria-label="Close template browser"><ArrowLeft size={21}/></button>}<h2 id="dcx-template-browser-title">Templates</h2>
        </header>
        <nav className="dcx-template-browser-tabs" role="tablist" aria-label="Template categories">
          {categories.map((item) => <button key={item.id} type="button" role="tab" aria-selected={category === item.id} className={category === item.id ? 'active' : ''} onClick={() => setCategory(item.id)}>{item.label}</button>)}
        </nav>
        <div className="dcx-template-browser-toolbar">
          <div className="dcx-template-browser-search"><Search size={16}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search templates" aria-label="Search templates"/></div>
          <span className="dcx-template-count">{loading ? 'Loading catalog…' : visible.length ? visible.length + ' templates' : ''}</span>
        </div>
        {(showCatalogError || actionError) ? <div className="dcx-template-browser-alert" role="alert">{actionError || error}</div> : null}
        <div className="dcx-template-browser-scroll">
          <section className="dcx-template-results" aria-label={`${category} templates`}>
            {loading && !visible.length ? <div className="dcx-template-loading" role="status"><span/><span/><span/><small>Loading shared templates…</small></div>
                : visible.length ? <div className="dcx-template-groups">{groups.map(group => <section key={group.title} className="dcx-template-group" aria-label={group.title}><div className="dcx-template-group-heading" hidden={group.title === 'Editable templates'}><h3>{group.title}</h3><span>{group.items.length}</span></div><div className="dcx-template-card-grid">{group.items.map((template) => <article className="dcx-template-card" key={template.id}>
                  <button type="button" className="dcx-template-card-select" onClick={() => void onSelectTemplate(template)} disabled={busyId === template.id || (!template.payloadUrl && !template.localWorkflowTemplateId && template.kind !== 'source_reference')} aria-label={`${template.kind === 'code_template' ? 'Create editable project' : template.kind === 'source_reference' ? 'Open reference' : template.kind === 'automation_template' ? 'Use automation' : 'Use'} ${template.title}`} aria-busy={busyId === template.id}>
                    <TemplateVisual template={template}/>
                    <span className="dcx-template-card-copy"><strong>{template.title}</strong><small>{template.kind === 'code_template' ? 'Editable code project' : template.kind === 'source_html_template' ? 'Editable HTML source template' : template.kind === 'source_reference' ? 'HTML source reference' : template.localWorkflowTemplateId ? `${Number(template.specs?.stage_count)} editable steps · Local draft` : template.kind === 'automation_template' ? `${Number(template.specs?.device_profile_count) || 0} device profiles · ${Number(template.specs?.stage_count) || 0} stages` : template.kind === 'presentation_template' ? (Number(template.specs?.slide_count) > 0 ? `${Number(template.specs?.slide_count)} editable slides` : 'Presentation') : template.kind === 'slide_template' ? 'Reusable slide layout' : template.kind === 'page_template' || template.kind === 'page' ? 'Page' : template.kind === 'document_template' ? 'Document' : template.kind === 'spreadsheet_template' || template.kind === 'sheet_template' ? 'Spreadsheet' : 'Image preset'}</small>{template.description ? <span>{template.description}</span> : null}</span>

                  </button>
                  {(template.canEdit || template.canMakeCopy) && onEditTemplate ? <button type="button" className="dcx-template-card-action" onClick={() => void onEditTemplate(template)} disabled={busyId === template.id}>
                    <span>{template.canEdit ? 'Edit template' : 'Make a copy'}</span><Pencil size={13}/>
                  </button> : null}
                  {template.canManage && onManageTemplate ? <button type="button" className="dcx-template-card-action" onClick={() => onManageTemplate(template)} disabled={busyId === template.id || !template.payloadHash}><span>Manage template</span></button> : null}
                  {!template.payloadUrl && !template.localWorkflowTemplateId && template.kind !== 'source_reference' ? <span className="dcx-template-card-unavailable">Template payload not registered</span> : null}
                </article>)}</div></section>)}</div>
                  : <div className="dcx-template-empty"><Sparkles size={24}/><strong>{emptyCopy}</strong><p>{category === 'pages' || category === 'documents' || category === 'sheets' ? 'Clear your search to see available templates.' : 'Try another search or choose a different category.'}</p></div>}
          </section>

        </div>
      </section>
    </div>
  );
  return inline ? content : createPortal(content, document.body);
}
