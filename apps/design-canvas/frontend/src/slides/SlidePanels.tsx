import { useState, type ReactNode } from 'react';
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart, AlignLeft, AlignRight, AlignCenter, AlignStartHorizontal, AlignStartVertical, Bold, ChevronDown, Italic, MessageSquare, Plus, Search, Underline, X } from 'lucide-react';
import type { CreativeComment, CreativeObject, Slide } from '../creative-model';
import './slides-chrome.css';

const SLIDE_W = 1200, SLIDE_H = 675;
const FONTS: { label: string; value: string }[] = [
  { label: 'Helvetica Neue', value: '"Helvetica Neue", Helvetica, Arial, sans-serif' },
  { label: 'Inter', value: 'Inter, system-ui, sans-serif' },
  { label: 'Georgia', value: 'Georgia, "Times New Roman", serif' },
  { label: 'Menlo', value: 'ui-monospace, Menlo, Consolas, monospace' },
  { label: 'System', value: 'system-ui, -apple-system, sans-serif' },
];
const SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 64, 80, 96, 120, 160];

function hex(value: string | undefined, fallback = '#ffffff') {
  if (!value) return fallback;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  if (/^#[0-9a-f]{3}$/i.test(value)) return '#' + value.slice(1).split('').map((c) => c + c).join('');
  return fallback;
}

function Section({ label, children, action }: { label: string; children?: ReactNode; action?: ReactNode }) {
  return <section className="pt-prop"><div className="pt-prop-label">{label}{action}</div>{children}</section>;
}

function Collapsible({ label, children, startOpen = false }: { label: string; children: ReactNode; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  return <section className="pt-prop pt-collapse">
    <button type="button" className="pt-collapse-head" aria-expanded={open} onClick={() => setOpen(!open)}>{label}{open ? <ChevronDown size={14}/> : <Plus size={14}/>}</button>
    {open ? <div className="pt-collapse-body">{children}</div> : null}
  </section>;
}

function Seg({ children }: { children: ReactNode }) { return <div className="pt-seg">{children}</div>; }
function SegBtn({ on, label, onClick, children }: { on?: boolean; label: string; onClick: () => void; children: ReactNode }) {
  return <button type="button" className={on ? 'on' : ''} aria-pressed={!!on} aria-label={label} title={label} onClick={onClick}>{children}</button>;
}

function ColorRow({ value, onChange, onClear, empty }: { value?: string; onChange: (value: string) => void; onClear?: () => void; empty?: string }) {
  return <div className="pt-color">
    <label className="pt-swatch" style={{ background: value || 'transparent' }}><input type="color" value={hex(value)} onChange={(event) => onChange(event.target.value)} aria-label="Pick color"/></label>
    <span className="pt-color-value">{value ? hex(value, value).replace('#', '').toUpperCase() : empty || 'None'}</span>
    {onClear && value ? <button type="button" className="pt-mini" aria-label="Remove" title="Remove" onClick={onClear}><X size={12}/></button> : null}
  </div>;
}

export function SlideFormatPanel({ slide, selected, onSlide, onObject, onClose }: { slide: Slide; selected?: CreativeObject; onSlide: (patch: Partial<Slide>) => void; onObject: (patch: Partial<CreativeObject>) => void; onClose: () => void }) {
  const o = selected;
  const isText = o?.type === 'text';
  const place = (axis: 'l' | 'c' | 'r' | 't' | 'm' | 'b') => {
    if (!o) return;
    if (axis === 'l') onObject({ x: 0 }); else if (axis === 'c') onObject({ x: Math.round((SLIDE_W - o.w) / 2) }); else if (axis === 'r') onObject({ x: SLIDE_W - o.w });
    else if (axis === 't') onObject({ y: 0 }); else if (axis === 'm') onObject({ y: Math.round((SLIDE_H - o.h) / 2) }); else onObject({ y: SLIDE_H - o.h });
  };
  const title = !o ? 'Slide' : o.type === 'text' ? 'Text' : o.type === 'image' ? 'Image' : o.type === 'shape' ? 'Shape' : 'Object';
  return <div className="pt-panel" data-agent-target="format-panel">
    <header className="pt-panel-head"><strong>{title}</strong><button type="button" className="pt-mini" aria-label="Close panel" onClick={onClose}><X size={15}/></button></header>
    {o ? <>
      <Section label="Layout">
        <div className="pt-seg-row">
          <Seg><SegBtn label="Align left" onClick={() => place('l')}><AlignHorizontalJustifyStart size={14}/></SegBtn><SegBtn label="Align center" onClick={() => place('c')}><AlignHorizontalJustifyCenter size={14}/></SegBtn><SegBtn label="Align right" onClick={() => place('r')}><AlignHorizontalJustifyEnd size={14}/></SegBtn></Seg>
          <Seg><SegBtn label="Align top" onClick={() => place('t')}><AlignStartHorizontal size={14}/></SegBtn><SegBtn label="Align middle" onClick={() => place('m')}><AlignCenterHorizontal size={14}/></SegBtn><SegBtn label="Align bottom" onClick={() => place('b')}><AlignEndHorizontal size={14}/></SegBtn></Seg>
        </div>
      </Section>
      {isText ? <Section label="Typography">
        <div className="pt-field-row">
          <select className="pt-select" aria-label="Font" value={FONTS.find((f) => f.value === o.fontFamily)?.value || ''} onChange={(event) => onObject({ fontFamily: event.target.value })}>
            {!FONTS.some((f) => f.value === o.fontFamily) ? <option value="">{o.fontFamily ? o.fontFamily.split(',')[0].replace(/"/g, '') : 'Font'}</option> : null}
            {FONTS.map((f) => <option key={f.label} value={f.value}>{f.label}</option>)}
          </select>
          <select className="pt-select pt-size" aria-label="Font size" value={String(o.fontSize || 32)} onChange={(event) => onObject({ fontSize: Number(event.target.value) })}>
            {!SIZES.includes(o.fontSize || 32) ? <option value={o.fontSize}>{o.fontSize} pt</option> : null}
            {SIZES.map((s) => <option key={s} value={s}>{s} pt</option>)}
          </select>
        </div>
        <Seg>
          <SegBtn on={(o.weight || 400) >= 600} label="Bold" onClick={() => onObject({ weight: (o.weight || 400) >= 600 ? 400 : 700 })}><Bold size={14}/></SegBtn>
          <SegBtn on={!!o.italic} label="Italic" onClick={() => onObject({ italic: !o.italic })}><Italic size={14}/></SegBtn>
          <SegBtn on={!!o.underline} label="Underline" onClick={() => onObject({ underline: !o.underline })}><Underline size={14}/></SegBtn>
        </Seg>
        <div className="pt-seg-row">
          <Seg><SegBtn on={(o.align || 'left') === 'left'} label="Text left" onClick={() => onObject({ align: 'left' })}><AlignLeft size={14}/></SegBtn><SegBtn on={o.align === 'center'} label="Text center" onClick={() => onObject({ align: 'center' })}><AlignCenter size={14}/></SegBtn><SegBtn on={o.align === 'right'} label="Text right" onClick={() => onObject({ align: 'right' })}><AlignRight size={14}/></SegBtn></Seg>
          <Seg><SegBtn on={(o.verticalAlign || 'top') === 'top'} label="Text top" onClick={() => onObject({ verticalAlign: 'top' })}><AlignStartVertical size={14}/></SegBtn><SegBtn on={o.verticalAlign === 'middle'} label="Text middle" onClick={() => onObject({ verticalAlign: 'middle' })}><AlignCenterVertical size={14}/></SegBtn><SegBtn on={o.verticalAlign === 'bottom'} label="Text bottom" onClick={() => onObject({ verticalAlign: 'bottom' })}><AlignEndVertical size={14}/></SegBtn></Seg>
        </div>
      </Section> : null}
      {o.type !== 'image' && o.type !== 'path' ? <Section label="Background"><ColorRow value={o.fill} onChange={(value) => onObject({ fill: value, fillType: 'solid' })} onClear={() => onObject({ fill: undefined })}/></Section> : null}
      {isText ? <Section label="Text color">
        <div className="pt-field-row"><ColorRow value={o.color} onChange={(value) => onObject({ color: value })} empty="Auto"/>
          <select className="pt-select pt-size" aria-label="Opacity" value={String(Math.round((o.opacity ?? 1) * 100))} onChange={(event) => onObject({ opacity: Number(event.target.value) / 100 })}>
            {[100, 90, 75, 50, 25].map((p) => <option key={p} value={p}>{p} %</option>)}
          </select></div>
      </Section> : null}
      <div className="pt-divider"/>
      <Collapsible label="Corners"><input className="pt-range" type="range" min={0} max={80} aria-label="Corner radius" value={o.radius || 0} onChange={(event) => onObject({ radius: Number(event.target.value) })}/><span className="pt-hint">{o.radius || 0} px</span></Collapsible>
      <Collapsible label="Border">
        <ColorRow value={o.borderColor} onChange={(value) => onObject({ borderColor: value, borderStyle: o.borderStyle && o.borderStyle !== 'none' ? o.borderStyle : 'solid', borderWidth: o.borderWidth || 2 })} onClear={() => onObject({ borderStyle: 'none', borderColor: undefined })}/>
        <div className="pt-field-row"><select className="pt-select" aria-label="Border style" value={o.borderStyle || 'none'} onChange={(event) => onObject({ borderStyle: event.target.value as CreativeObject['borderStyle'] })}><option value="none">None</option><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select>
          <select className="pt-select pt-size" aria-label="Border width" value={String(o.borderWidth || 2)} onChange={(event) => onObject({ borderWidth: Number(event.target.value) })}>{[1, 2, 3, 4, 6, 8].map((w) => <option key={w} value={w}>{w} px</option>)}</select></div>
      </Collapsible>
      <Collapsible label="Shadow">
        <Seg>
          <SegBtn on={!o.shadow} label="No shadow" onClick={() => onObject({ shadow: undefined })}>None</SegBtn>
          <SegBtn on={o.shadow === '0 6px 18px rgba(0,0,0,.28)'} label="Soft shadow" onClick={() => onObject({ shadow: '0 6px 18px rgba(0,0,0,.28)' })}>Soft</SegBtn>
          <SegBtn on={o.shadow === '0 18px 44px rgba(0,0,0,.45)'} label="Deep shadow" onClick={() => onObject({ shadow: '0 18px 44px rgba(0,0,0,.45)' })}>Deep</SegBtn>
        </Seg>
      </Collapsible>
    </> : <>
      <Section label="Background"><ColorRow value={slide.background} onChange={(value) => onSlide({ background: value, backgroundImage: undefined })}/></Section>
      <Section label="Slide"><div className="pt-hint">Select text, a shape or an image on the slide to edit it here.</div></Section>
    </>}
  </div>;
}

export function SlideCommentsPanel({ comments, onAdd, onResolve, onClose }: { comments: CreativeComment[]; onAdd: (text: string) => void; onResolve: (id: string) => void; onClose: () => void }) {
  const [draft, setDraft] = useState('');
  const [composing, setComposing] = useState(false);
  const submit = () => { const text = draft.trim(); if (!text) return; onAdd(text); setDraft(''); setComposing(false); };
  const open = comments.filter((item) => !item.resolved);
  return <div className="pt-panel" data-agent-target="comments-panel">
    <header className="pt-panel-head"><strong>Comments</strong><span className="pt-head-tools"><button type="button" className="pt-mini" aria-label="Search comments" title="Search comments"><Search size={14}/></button><button type="button" className="pt-mini" aria-label="Close panel" onClick={onClose}><X size={15}/></button></span></header>
    {open.length ? <ul className="pt-comments">{open.map((item) => <li key={item.id}><p>{item.text}</p><div><time>{new Date(item.createdAt).toLocaleDateString()}</time><button type="button" onClick={() => onResolve(item.id)}>Resolve</button></div></li>)}</ul>
      : <div className="pt-empty"><MessageSquare size={16}/><strong>No comments yet</strong>{!composing ? <button type="button" className="pt-ghost" onClick={() => setComposing(true)}>Add comment</button> : null}</div>}
    {composing || open.length ? <div className="pt-compose"><textarea aria-label="Comment" placeholder="Add a comment" value={draft} autoFocus={composing} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(); }}/><div><button type="button" className="pt-ghost" onClick={() => { setDraft(''); setComposing(false); }}>Cancel</button><button type="button" className="pt-solid" onClick={submit}>Comment</button></div></div> : null}
  </div>;
}
