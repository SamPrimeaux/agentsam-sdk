import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  ArrowUpRight, Code2, FileText, Image as ImageIcon, LayoutTemplate, Loader2,
  Presentation, RefreshCw, Search, Sparkles, Table2, Workflow,
} from 'lucide-react';

type TemplateKind =
  | 'document_template'
  | 'spreadsheet_template'
  | 'page_template'
  | 'presentation_template'
  | 'slide_template'
  | 'automation_template'
  | 'image_generation_template'
  | 'code_template';

type TemplateItem = {
  id: string;
  kind: TemplateKind;
  title: string;
  description: string;
  useCase?: string;
  category?: string;
  pack?: string | null;
  packSlug?: string | null;
  payloadUrl?: string | null;
  previewUrl?: string | null;
  renderer?: string;
  sortOrder?: number;
  updatedAt?: string | number | null;
};

const SUPPORTED_KINDS = new Set<TemplateKind>([
  'document_template',
  'spreadsheet_template',
  'page_template',
  'presentation_template',
  'slide_template',
  'automation_template',
  'image_generation_template',
  'code_template',
]);

const KIND_OPTIONS = [
  { value: 'all', label: 'All types' },
  { value: 'document_template', label: 'Documents' },
  { value: 'spreadsheet_template', label: 'Spreadsheets' },
  { value: 'page_template', label: 'Pages' },
  { value: 'presentation_template', label: 'Presentations' },
  { value: 'slide_template', label: 'Slides' },
  { value: 'automation_template', label: 'Automations' },
  { value: 'image_generation_template', label: 'Image prompts' },
  { value: 'code_template', label: 'Code' },
];

function kindLabel(kind: TemplateKind): string {
  return KIND_OPTIONS.find(option => option.value === kind)?.label.replace(/s$/, '') || 'Template';
}

function kindIcon(kind: TemplateKind) {
  if (kind === 'document_template') return <FileText size={19} aria-hidden="true" />;
  if (kind === 'spreadsheet_template') return <Table2 size={19} aria-hidden="true" />;
  if (kind === 'page_template') return <LayoutTemplate size={19} aria-hidden="true" />;
  if (kind === 'presentation_template' || kind === 'slide_template') return <Presentation size={19} aria-hidden="true" />;
  if (kind === 'automation_template') return <Workflow size={19} aria-hidden="true" />;
  if (kind === 'image_generation_template') return <ImageIcon size={19} aria-hidden="true" />;
  return <Code2 size={19} aria-hidden="true" />;
}

function displayCategory(category?: string): string {
  return (category || 'General').replaceAll('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}

function formatUpdatedAt(value?: string | number | null): string {
  if (value === null || value === undefined || value === '') return 'Update date unavailable';
  const date = new Date(typeof value === 'number' ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return 'Update date unavailable';
  return 'Updated ' + date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}


export function TemplateLibraryPage() {
  const navigate = useNavigate();
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [selectedKind, setSelectedKind] = useState('all');
  const [selectedPack, setSelectedPack] = useState('all');

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/work/cad/catalog?app=design-canvas', {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
      const body = await response.json().catch(() => ({})) as { items?: TemplateItem[]; error?: string };
      if (!response.ok) throw new Error(body.error || 'Template catalog unavailable (' + response.status + ').');
      const items = Array.isArray(body.items) ? body.items : [];
      setTemplates(items.filter(item => SUPPORTED_KINDS.has(item.kind)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Template catalog unavailable.');
      setTemplates([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadCatalog(); }, [loadCatalog]);

  const packs = useMemo(() => [...new Set(templates.map(item => item.pack).filter((pack): pack is string => Boolean(pack)))]
    .sort((a, b) => a.localeCompare(b)), [templates]);
  const starterKit = useMemo(
    () => templates.filter(item => item.pack === 'SaaS Founder Starter Kit').sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [templates],
  );
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return templates
      .filter(item => selectedKind === 'all' || item.kind === selectedKind)
      .filter(item => selectedPack === 'all' || item.pack === selectedPack)
      .filter(item => !needle || [item.title, item.description, item.useCase, item.category, item.pack]
        .some(value => value?.toLowerCase().includes(needle)))
      .sort((a, b) => {
        const packOrder = (a.pack || 'Other').localeCompare(b.pack || 'Other');
        return packOrder || (a.sortOrder || 0) - (b.sortOrder || 0) || a.title.localeCompare(b.title);
      });
  }, [templates, selectedKind, selectedPack, query]);

  const useTemplate = (template: TemplateItem) => {
    if (!template.payloadUrl) return;
    void navigate({ to: '/admin/canvas', search: { template: template.id } as never });
  };

  return (
    <section className="space-y-5" aria-label="Reusable template library" data-testid="agentsam-template-library">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Sparkles size={14} aria-hidden="true" /> Reusable starting points
          </div>
          <h2 className="mt-1 text-xl font-semibold tracking-tight text-foreground">Templates</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Start a real, editable document, workbook, presentation or workflow. Your copy is saved as an AgentSam artifact.
          </p>
        </div>
        <button type="button" onClick={() => void loadCatalog()} disabled={loading}
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 text-sm text-foreground transition hover:bg-muted disabled:opacity-50">
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
          Refresh
        </button>
      </header>

      {starterKit.length > 0 && selectedPack === 'all' && selectedKind === 'all' && !query.trim() && (
        <article className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Featured starter kit</div>
            <h3 className="mt-1 text-lg font-semibold text-foreground">SaaS Founder Starter Kit</h3>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Strategy, product discovery, engineering, finance, sales and customer operations — built from the starter kit you provided.
            </p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted-foreground">
              <span className="rounded-full border border-border px-2.5 py-1">{starterKit.length} templates</span>
              <span className="rounded-full border border-border px-2.5 py-1">{starterKit.filter(item => item.kind === 'document_template').length} documents</span>
              <span className="rounded-full border border-border px-2.5 py-1">{starterKit.filter(item => item.kind === 'spreadsheet_template').length} workbooks</span>
            </div>
          </div>
          <button type="button" onClick={() => setSelectedPack('SaaS Founder Starter Kit')}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-foreground px-4 text-sm font-medium text-background transition hover:opacity-90">
            Browse starter kit <ArrowUpRight size={16} aria-hidden="true" />
          </button>
        </article>
      )}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <label className="relative min-w-0 flex-1">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search templates"
            aria-label="Search templates"
            className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-3 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus-visible:border-foreground/40" />
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor="agentsam-template-kind">Template type</label>
          <select id="agentsam-template-kind" value={selectedKind} onChange={event => setSelectedKind(event.target.value)}
            className="h-10 min-w-36 rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none focus-visible:border-foreground/40">
            {KIND_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <label className="sr-only" htmlFor="agentsam-template-pack">Template collection</label>
          <select id="agentsam-template-pack" value={selectedPack} onChange={event => setSelectedPack(event.target.value)}
            className="h-10 min-w-44 rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none focus-visible:border-foreground/40">
            <option value="all">All collections</option>
            {packs.map(pack => <option key={pack} value={pack}>{pack}</option>)}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="flex min-h-44 items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 size={17} className="animate-spin" aria-hidden="true" /> Loading templates…
        </div>
      ) : error ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-border bg-card p-5">
          <p className="text-sm text-foreground">{error}</p>
          <button type="button" onClick={() => void loadCatalog()} className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted">Try again</button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-5 py-12 text-center">
          <p className="text-sm font-medium text-foreground">No matching templates</p>
          <p className="mt-1 text-sm text-muted-foreground">Try another search or collection.</p>
        </div>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map(template => (
            <article key={template.id} className="flex min-w-0 flex-col rounded-xl border border-border bg-card p-4 transition hover:border-foreground/25">
              <div className="relative flex aspect-[16/7] items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/35">
                {template.previewUrl ? (
                  <img src={template.previewUrl} alt="" loading="lazy" className="size-full object-cover" />
                ) : (
                  <div className="flex items-center gap-3 rounded-xl border border-border bg-background/80 px-5 py-4 text-muted-foreground">
                    {kindIcon(template.kind)}
                    <span className="text-xs font-medium">{kindLabel(template.kind)} template</span>
                  </div>
                )}
                <span className="absolute right-2 top-2 rounded-full border border-border bg-background/90 px-2 py-1 text-[10px] font-medium text-muted-foreground">
                  {kindLabel(template.kind)}
                </span>
              </div>
              <div className="mt-3 min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
                  <span>{displayCategory(template.category)}</span>
                  <span>{formatUpdatedAt(template.updatedAt)}</span>
                </div>
                <h3 className="mt-1 text-sm font-semibold leading-5 text-foreground">{template.title}</h3>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">{template.description}</p>
                {template.useCase && <p className="mt-2 text-xs leading-5 text-muted-foreground/80">{template.useCase}</p>}
              </div>
              {template.pack && <div className="mt-3 border-t border-border pt-3 text-[11px] text-muted-foreground">{template.pack}</div>}
              <button type="button" onClick={() => useTemplate(template)} disabled={!template.payloadUrl}
                className="mt-3 inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-45">
                Use template <ArrowUpRight size={14} aria-hidden="true" />
              </button>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
