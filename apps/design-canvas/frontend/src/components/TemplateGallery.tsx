import { useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { SourceBoardPreview } from './SourceBoardPreview';
import { UserTemplates } from './UserTemplates';
import type { UserTemplate } from '../user-templates-store';
import { TemplateVisual, categories, kinds, type TemplateBrowserItem, type TemplateCategory } from './TemplateBrowserDialog';
import './template-gallery.css';

type Props = {
  templates: TemplateBrowserItem[];
  loading: boolean;
  error: string;
  actionError: string;
  busyId: string;
  query: string;
  assetsBase: string;
  mine: UserTemplate[];
  mineNotice: string;
  onUseMine: (template: UserTemplate) => void;
  onUpload: (file: File) => void;
  onSelect: (template: TemplateBrowserItem) => Promise<boolean>;
};

const byOrder = (a: TemplateBrowserItem, b: TemplateBrowserItem) =>
  Number(Boolean(b.payloadUrl && b.previewUrl)) - Number(Boolean(a.payloadUrl && a.previewUrl)) || (a.sortOrder ?? 999999) - (b.sortOrder ?? 999999) || a.title.localeCompare(b.title);

/** Inline template gallery for the Design home: category chips on top, organised rows of cover cards below. */
export function TemplateGallery({ templates, loading, error, actionError, busyId, query, assetsBase, mine, mineNotice, onUseMine, onUpload, onSelect }: Props) {
  const [category, setCategory] = useState<TemplateCategory | 'yours'>('for-you');
  const search = query.trim().toLowerCase();
  const matches = (item: TemplateBrowserItem) => !search || [item.title, item.description, item.category || '', item.kind].join(' ').toLowerCase().includes(search);
  const kindsFor = (id: Exclude<TemplateCategory, 'for-you'>) => id === 'code' ? [...kinds.code, 'source_reference'] : kinds[id];
  const itemsFor = (id: Exclude<TemplateCategory, 'for-you'>) => templates.filter(item => kindsFor(id).includes(item.kind) && matches(item)).sort(id === 'code' ? (a, b) => (a.category || '').localeCompare(b.category || '') || a.title.localeCompare(b.title) : byOrder);
  const sections = useMemo(() => categories.filter(c => c.id !== 'for-you').map(c => ({ ...c, items: itemsFor(c.id as Exclude<TemplateCategory, 'for-you'>) })).filter(c => c.items.length), [templates, search]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = category === 'for-you' ? sections : category === 'yours' ? [] : sections.filter(section => section.id === category);
  const chips = [categories[0], { id: 'yours' as const, label: 'Yours' }, ...categories.slice(1)];

  const card = (template: TemplateBrowserItem) => (
    <article key={template.id} className="dcx-template-card tg-card">
      <button type="button" className="dcx-template-card-select" disabled={busyId === template.id || !template.payloadUrl && template.kind !== 'source_reference'} onClick={() => void onSelect(template)} aria-label={'Use template ' + template.title}>
        {template.kind === 'source_reference'
          ? <SourceBoardPreview assetsBase={assetsBase} board={{ title: template.title, family: String(template.specs?.family), filename: String(template.specs?.filename), width: Number(template.specs?.width) || 1280, height: Number(template.specs?.height) || 800 }} />
          : <TemplateVisual template={template} />}
        <span className="dcx-template-card-copy"><strong>{template.title}</strong><small>{template.category || template.description}</small></span>
      </button>
    </article>
  );

  return (
    <section className="tg-root" aria-label="Templates">
      <div className="tg-chips" role="tablist" aria-label="Template categories">
        {chips.map(c => <button key={c.id} type="button" role="tab" aria-selected={category === c.id} className={category === c.id ? 'on' : ''} onClick={() => setCategory(c.id)}>{c.label}</button>)}
      </div>
      {actionError ? <p className="tg-note" role="alert">{actionError}</p> : null}
      {category === 'yours' ? <UserTemplates items={mine} onUse={onUseMine} onUpload={onUpload} notice={mineNotice}/> : loading && !templates.length ? <div className="tg-skeleton" role="status" aria-label="Loading templates">{Array.from({ length: 8 }, (_, i) => <span key={i} />)}</div>
        : shown.length ? shown.map(section => (
          <div key={section.id} className="tg-section">
            <div className="tg-head"><h2>{section.label}</h2>{category === 'for-you' && section.items.length > 4 ? <button type="button" onClick={() => setCategory(section.id)}>See all</button> : null}</div>
            {category === 'code'
              ? Array.from(new Set(section.items.map(item => item.category || 'Other'))).map(group => <div key={group} className="tg-subgroup"><h3>{group}</h3><div className="tg-grid is-code">{section.items.filter(item => (item.category || 'Other') === group).map(card)}</div></div>)
              : <div className={'tg-grid' + (section.id === 'code' ? ' is-code' : '')}>{(category === 'for-you' ? section.items.slice(0, section.id === 'code' ? 3 : 4) : section.items).map(card)}</div>}
          </div>
        ))
        : <div className="tg-empty"><Sparkles size={22} /><strong>{error || (search ? 'No templates match your search' : 'No templates in this category yet')}</strong></div>}
    </section>
  );
}
