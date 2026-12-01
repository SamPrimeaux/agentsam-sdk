import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowLeft, Bell, Bookmark, Calendar, Check, Copy, Download, Eye, Heart, Home, Info, Lock, Mail, MapPin, MessageSquare,
  PlusCircle, Search, Settings, ShoppingCart, Star, Trash2, Upload, User, HelpCircle, Plus, X, Pencil, ChevronDown, CircleAlert,
} from 'lucide-react';
import {
  BRAND_EXPORT_SCHEMA, FONT_SUGGESTIONS, STARTERS, brandCss, contrast, isHex, newBrand, normalizeBrands, onColor, readBrands, writeBrands,
  makeBrandId, type Brand, type Swatch,
} from './brand-model';
import './brand-canvas.css';

type Props = { onExit?: () => void; canvasTools?: ReactNode };
const ICONS = [Home, User, Settings, Bell, Search, Mail, ShoppingCart, Heart, Star, Bookmark, MapPin, Calendar, MessageSquare, Download, Eye, Lock, Pencil, PlusCircle, Check, Info, HelpCircle, Trash2];
const TYPE_STEPS: Array<[string, number, number]> = [['Display', 4, 1.1], ['Heading 1', 3, 1.15], ['Heading 2', 2, 1.2], ['Heading 3', 1, 1.3], ['Body', 0, 1.5], ['Caption', -1, 1.4]];
const SPACE_STEPS = [.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16];
const DEVICES: Array<[string, string, number]> = [['Mobile', 'Under', 4], ['Tablet', 'To', 8], ['Laptop', 'To', 12], ['Desktop', 'Over', 12]];

function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
const fileSafe = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'brand';
function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  return <span className="bc-tip" data-tip={label}>{children}</span>;
}
function Card({ title, note, children, wide, className = '' }: { title: string; note?: string; children: ReactNode; wide?: boolean; className?: string }) {
  return <section className={'bc-card ' + (wide ? 'is-wide ' : '') + className} aria-label={title}>
    <header><h2>{title}</h2>{note ? <small>{note}</small> : null}</header>
    {children}
  </section>;
}

export function BrandCanvasApp({ onExit, canvasTools }: Props) {
  const [brands, setBrands] = useState<Brand[]>(() => { const saved = readBrands(); return saved.length ? saved : [newBrand(STARTERS[0], 'My brand')]; });
  const [activeId, setActiveId] = useState(() => brands[0]?.id || '');
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<'' | 'new' | 'export'>('');
  const [railOpen, setRailOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [persistent, setPersistent] = useState(true);
  const fileInput = useRef<HTMLInputElement>(null);
  const active = brands.find((b) => b.id === activeId) || brands[0];

  useEffect(() => {
    try { writeBrands(brands); setPersistent(true); } catch { setPersistent(false); }
  }, [brands]);
  useEffect(() => { if (!active && brands[0]) setActiveId(brands[0].id); }, [active, brands]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!(e.target as Element | null)?.closest?.('.bc-menu')) setMenu(''); };
    document.addEventListener('mousedown', close); return () => document.removeEventListener('mousedown', close);
  }, [menu]);
  useEffect(() => { if (!message) return; const t = window.setTimeout(() => setMessage(''), 4200); return () => window.clearTimeout(t); }, [message]);

  const visible = useMemo(() => brands.filter((b) => !query || b.name.toLowerCase().includes(query.toLowerCase())), [brands, query]);
  if (!active) return null;
  const update = (patch: Partial<Brand> | ((b: Brand) => Partial<Brand>)) =>
    setBrands((all) => all.map((b) => (b.id === active.id ? { ...b, ...(typeof patch === 'function' ? patch(b) : patch), updatedAt: new Date().toISOString() } : b)));
  const setSwatch = (group: 'brand' | 'neutral', id: string, patch: Partial<Swatch>) =>
    update((b) => ({ [group]: b[group].map((s) => (s.id === id ? { ...s, ...patch } : s)) } as Partial<Brand>));
  const create = (starterId: string) => {
    const starter = STARTERS.find((s) => s.id === starterId) || STARTERS[0];
    const brand = newBrand(starter, 'Brand ' + (brands.length + 1));
    setBrands((all) => [brand, ...all]); setActiveId(brand.id); setMenu(''); setRailOpen(false); setMessage('Created ' + brand.name);
  };
  const duplicate = () => {
    const copy: Brand = { ...JSON.parse(JSON.stringify(active)), id: makeBrandId(), name: active.name + ' copy', updatedAt: new Date().toISOString() };
    copy.brand.forEach((s: Swatch) => { s.id = makeBrandId('sw'); }); copy.neutral.forEach((s: Swatch) => { s.id = makeBrandId('sw'); });
    setBrands((all) => [copy, ...all]); setActiveId(copy.id); setMessage('Duplicated ' + active.name);
  };
  const remove = () => {
    if (brands.length <= 1) { setMessage('Keep at least one brand. Duplicate or rename it instead.'); return; }
    if (!window.confirm('Delete "' + active.name + '"? This cannot be undone. Export it first to keep a copy.')) return;
    const next = brands.filter((b) => b.id !== active.id); setBrands(next); setActiveId(next[0].id); setMessage('Deleted ' + active.name);
  };
  const exportJson = (all: boolean) => {
    const list = all ? brands : [active];
    download(all ? 'brands.brand-canvas.json' : fileSafe(active.name) + '.brand.json', JSON.stringify({ schema: BRAND_EXPORT_SCHEMA, exportedAt: new Date().toISOString(), brands: list }, null, 2), 'application/json'); setMenu('');
  };
  const exportCss = () => { download(fileSafe(active.name) + '.tokens.css', brandCss(active), 'text/css'); setMenu(''); };
  const copyCss = async () => { try { await navigator.clipboard.writeText(brandCss(active)); setMessage('Copied CSS variables'); } catch { setMessage('Copy is blocked here. Use Download CSS instead.'); } setMenu(''); };
  const importFile = async (file?: File) => {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.schema !== BRAND_EXPORT_SCHEMA) throw Error('format');
      const incoming = normalizeBrands(data.brands).map((b) => ({ ...b, id: brands.some((x) => x.id === b.id) ? makeBrandId() : b.id }));
      if (!incoming.length) throw Error('empty');
      setBrands((all) => [...incoming, ...all]); setActiveId(incoming[0].id); setMessage('Imported ' + incoming.length + (incoming.length === 1 ? ' brand' : ' brands'));
    } catch { setMessage('That file is not a Brand Canvas export.'); }
  };

  const primary = active.brand[0]?.hex || '#2563eb';
  const ground = active.mode === 'dark' ? active.neutral[0]?.hex : active.neutral[active.neutral.length - 1]?.hex;
  const surface = active.mode === 'dark' ? active.neutral[1]?.hex : '#ffffff';
  const line = active.mode === 'dark' ? active.neutral[2]?.hex : active.neutral[2]?.hex;
  const ink = active.mode === 'dark' ? active.neutral[active.neutral.length - 1]?.hex : active.neutral[0]?.hex;
  const muted = active.neutral[3]?.hex;
  const sh = active.elevation / 100;
  const vars = {
    '--b-primary': primary, '--b-on-primary': onColor(primary), '--b-deep': active.brand[1]?.hex || primary,
    '--b-ground': ground, '--b-surface': surface, '--b-line': line, '--b-ink': ink, '--b-muted': muted,
    '--b-success': active.brand[2]?.hex || '#10b981', '--b-warning': active.brand[3]?.hex || '#f59e0b', '--b-danger': active.brand[4]?.hex || '#ef4444', '--b-accent': active.brand[5]?.hex || primary,
    '--b-radius': active.radius + 'px', '--b-space': active.space + 'px', '--b-display': active.fonts.display, '--b-body': active.fonts.body, '--b-mono': active.fonts.mono,
    '--b-sh': String(sh),
  } as CSSProperties;
  const ratio = (step: number) => Math.round(16 * Math.pow(active.typeRatio, step));
  const swatchRow = (group: 'brand' | 'neutral') => active[group].map((s) => (
    <div className="bc-swatch" key={s.id}>
      <label className="bc-chip" style={{ '--c': s.hex } as CSSProperties} title={'Change ' + s.name}>
        <input type="color" aria-label={'Color for ' + s.name} value={isHex(s.hex) ? s.hex : '#000000'} onChange={(e) => setSwatch(group, s.id, { hex: e.target.value })}/>
      </label>
      <input className="bc-swatch-name" aria-label="Color name" value={s.name} onChange={(e) => setSwatch(group, s.id, { name: e.target.value })}/>
      <input className="bc-swatch-hex" aria-label={'Hex for ' + s.name} value={s.hex} spellCheck={false} onChange={(e) => { const v = e.target.value.startsWith('#') ? e.target.value : '#' + e.target.value; if (/^#[0-9a-f]{0,6}$/i.test(v)) setSwatch(group, s.id, { hex: v.toLowerCase() }); }} onBlur={(e) => { if (!isHex(e.target.value)) setSwatch(group, s.id, { hex: '#000000' }); }}/>
    </div>
  ));
  const buttonStates: Array<[string, string]> = [['Default', ''], ['Hover', 'is-hover'], ['Pressed', 'is-pressed'], ['Disabled', 'is-disabled']];
  const ratioText = contrast(ink, ground).toFixed(1);

  return <div className={'bc-root' + (railOpen ? ' rail-open' : '')} style={vars} data-specialty-canvas="brand">
    <header className="bc-top">
      {onExit ? <Tooltip label="Back to Design"><button className="bc-icon" aria-label="Back to Design" onClick={onExit}><ArrowLeft size={17}/></button></Tooltip> : null}
      <Tooltip label="Brands"><button className="bc-icon bc-rail-toggle" aria-label="Show brands" aria-expanded={railOpen} onClick={() => setRailOpen((v) => !v)}><ChevronDown size={17}/></button></Tooltip>
      <div className="bc-title"><strong>Brand Canvas</strong><span>{brands.length} {brands.length === 1 ? 'brand' : 'brands'}</span></div>
      <div className="bc-spacer"/>
      <div className="bc-menu">
        <button className="bc-btn" aria-haspopup="menu" aria-expanded={menu === 'new'} onClick={() => setMenu(menu === 'new' ? '' : 'new')}><Plus size={15}/><span>New brand</span></button>
        {menu === 'new' ? <div className="bc-pop" role="menu">{STARTERS.map((s) => <button key={s.id} role="menuitem" onClick={() => create(s.id)}><b>{s.label}</b><small>{s.note}</small></button>)}</div> : null}
      </div>
      <div className="bc-menu">
        <button className="bc-btn primary" aria-haspopup="menu" aria-expanded={menu === 'export'} onClick={() => setMenu(menu === 'export' ? '' : 'export')}><Download size={15}/><span>Export</span></button>
        {menu === 'export' ? <div className="bc-pop right" role="menu">
          <button role="menuitem" onClick={() => exportJson(false)}><b>This brand</b><small>JSON you can import again</small></button>
          <button role="menuitem" onClick={() => exportJson(true)}><b>All brands</b><small>One JSON file</small></button>
          <button role="menuitem" onClick={exportCss}><b>CSS variables</b><small>Download :root tokens</small></button>
          <button role="menuitem" onClick={copyCss}><b>Copy CSS</b><small>To the clipboard</small></button>
          <button role="menuitem" onClick={() => { setMenu(''); fileInput.current?.click(); }}><b>Import file</b><small>Add brands from JSON</small></button>
        </div> : null}
      </div>
      {canvasTools}
      <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ''; }}/>
    </header>
    <div className="bc-body">
      <aside className="bc-rail" aria-label="Brands">
        <div className="bc-search"><Search size={14}/><input aria-label="Search brands" placeholder="Search brands" value={query} onChange={(e) => setQuery(e.target.value)}/></div>
        <nav>{visible.map((b) => <button key={b.id} className={b.id === active.id ? 'on' : ''} aria-current={b.id === active.id ? 'true' : undefined} onClick={() => { setActiveId(b.id); setRailOpen(false); }}>
          <span className="bc-dots" aria-hidden="true">{b.brand.slice(0, 3).map((s) => <i key={s.id} style={{ '--c': s.hex } as CSSProperties}/>)}</span>
          <span className="bc-nm">{b.name}</span><small>v{b.version}</small></button>)}
          {!visible.length ? <p className="bc-none">No brands match.</p> : null}
        </nav>
        {!persistent ? <p className="bc-warn"><CircleAlert size={14}/> Browser storage is off. Export to keep your brands.</p> : null}
      </aside>
      <main className="bc-main">
        <section className="bc-hero" aria-label="Brand details">
          <div className="bc-hero-fields">
            <input className="bc-name" aria-label="Brand name" value={active.name} onChange={(e) => update({ name: e.target.value })}/>
            <input className="bc-tag" aria-label="Tagline" placeholder="One line on what this brand stands for" value={active.tagline} onChange={(e) => update({ tagline: e.target.value })}/>
          </div>
          <div className="bc-hero-actions">
            <label className="bc-ver">v<input aria-label="Version" value={active.version} onChange={(e) => update({ version: e.target.value })}/></label>
            <div className="seg" role="group" aria-label="Preview mode"><button aria-pressed={active.mode === 'dark'} onClick={() => update({ mode: 'dark' })}>Dark</button><button aria-pressed={active.mode === 'light'} onClick={() => update({ mode: 'light' })}>Light</button></div>
            <Tooltip label="Duplicate brand"><button className="bc-icon" aria-label="Duplicate brand" onClick={duplicate}><Copy size={16}/></button></Tooltip>
            <Tooltip label="Delete brand"><button className="bc-icon danger" aria-label="Delete brand" onClick={remove}><Trash2 size={16}/></button></Tooltip>
          </div>
        </section>
        <div className="bc-board">
          <Card title="Colors" note={'Ink on ground ' + ratioText + ' : 1'} wide>
            <h3>Brand</h3><div className="bc-swatches">{swatchRow('brand')}</div>
            <h3>Neutrals</h3><div className="bc-swatches">{swatchRow('neutral')}</div>
          </Card>
          <Card title="Typography">
            <div className="bc-fonts">
              {(['display', 'body', 'mono'] as const).map((k) => <label key={k}><span>{k}</span><input list="bc-fonts" value={active.fonts[k]} onChange={(e) => update({ fonts: { ...active.fonts, [k]: e.target.value } })}/></label>)}
              <datalist id="bc-fonts">{FONT_SUGGESTIONS.map((f) => <option key={f} value={f}/>)}</datalist>
            </div>
            <p className="bc-aa" style={{ '--f': active.fonts.display } as CSSProperties}>Aa</p>
            <p className="bc-sample">The quick brown fox jumps over the lazy dog.</p>
            <div className="bc-scale-head"><span>Scale</span><select aria-label="Type scale ratio" value={active.typeRatio} onChange={(e) => update({ typeRatio: Number(e.target.value) })}>{[[1.2, 'Minor third'], [1.25, 'Major third'], [1.333, 'Perfect fourth'], [1.5, 'Perfect fifth']].map(([v, l]) => <option key={String(v)} value={v as number}>{l} {v}</option>)}</select></div>
            <table className="bc-scale"><tbody>{TYPE_STEPS.map(([n, step, lh]) => <tr key={n}><td>{n}</td><td>{ratio(step)}px</td><td>{Math.round(ratio(step) * lh)}px</td></tr>)}</tbody></table>
          </Card>
          <Card title="Buttons">
            {(['Primary', 'Secondary', 'Tertiary'] as const).map((kind) => <div className="bc-btn-row" key={kind}><small>{kind}</small><div>{buttonStates.map(([label, state]) => <button key={label} className={'bc-demo ' + kind.toLowerCase() + ' ' + state} disabled={state === 'is-disabled'} tabIndex={-1}>{label}</button>)}</div></div>)}
            <div className="bc-btn-row"><small>Icon</small><div>{[Search, Heart, Bell, Settings].map((Ic, i) => <span key={i} className={'bc-demo icon' + (i === 3 ? ' is-disabled' : '')} aria-hidden="true"><Ic size={17}/></span>)}</div></div>
          </Card>
          <Card title="Inputs">
            <label className="bc-field"><span>Text field</span><input className="bc-in" placeholder="Enter text…" tabIndex={-1}/></label>
            <label className="bc-field"><span>Focused</span><input className="bc-in is-focus" placeholder="Enter text…" tabIndex={-1}/></label>
            <label className="bc-field"><span>With icon</span><span className="bc-in with-icon"><Search size={15}/><input placeholder="Search" tabIndex={-1}/></span></label>
            <div className="bc-checks"><label><i className="box on"><Check size={12}/></i>Checkbox</label><label><i className="box"/>Checkbox</label><label><i className="radio on"/>Radio</label><label><i className="radio"/>Radio</label></div>
          </Card>
          <Card title="Icons" note="Drawn in your primary color">
            <div className="bc-icons">{ICONS.map((Ic, i) => <span key={i}><Ic size={20}/></span>)}</div>
          </Card>
          <Card title="Components" wide>
            <div className="bc-components">
              <div className="bc-alerts">{([['success', 'Success!', 'Your changes have been saved.'], ['warning', 'Warning!', 'Please check your input.'], ['danger', 'Error!', 'Something went wrong.']] as const).map(([k, t, m]) => <div key={k} className={'bc-alert ' + k}><b>{t}</b> {m}</div>)}</div>
              <div className="bc-misc">
                <div className="bc-avatars"><span style={{ '--c': active.brand[0]?.hex, '--on': onColor(active.brand[0]?.hex || '#000000') } as CSSProperties}>AB</span><span style={{ '--c': active.brand[5]?.hex, '--on': onColor(active.brand[5]?.hex || '#000000') } as CSSProperties}>CD</span><span className="add"><Plus size={16}/></span></div>
                <div className="bc-badges">{['New', 'Active', 'Pending', 'Error'].map((l, i) => <em key={l} className={['primary', 'success', 'warning', 'danger'][i]}>{l}</em>)}</div>
                <div className="bc-progress"><small>Progress 72%</small><i><b/></i></div>
              </div>
            </div>
          </Card>
          <Card title="Spacing" note={active.space + 'px base'}>
            <div className="bc-seg-row"><div className="seg" role="group" aria-label="Spacing base">{([4, 8] as const).map((v) => <button key={v} aria-pressed={active.space === v} onClick={() => update({ space: v })}>{v}px</button>)}</div></div>
            <div className="bc-space">{SPACE_STEPS.map((m) => <div key={m}><i style={{ '--px': Math.max(4, m * active.space) + 'px' } as CSSProperties}/><small>{m * active.space}</small></div>)}</div>
          </Card>
          <Card title="Shape and depth">
            <label className="bc-range"><span>Corner radius <b>{active.radius}px</b></span><input type="range" min={0} max={32} value={active.radius} onChange={(e) => update({ radius: Number(e.target.value) })}/></label>
            <label className="bc-range"><span>Shadow strength <b>{active.elevation}%</b></span><input type="range" min={0} max={100} value={active.elevation} onChange={(e) => update({ elevation: Number(e.target.value) })}/></label>
            <div className="bc-elev">{[0, 1, 2, 3, 4, 5].map((l) => <div key={l}><i style={{ '--sh': l ? `0 ${l * 2}px ${l * 6}px rgba(0,0,0,${Math.min(.7, sh * (.12 + l * .08))})` : 'none' } as CSSProperties}/><small>L{l}</small></div>)}</div>
          </Card>
          <Card title="Breakpoints and grid" wide>
            <div className="bc-devices">{DEVICES.map(([n, , cols], i) => {
              const value = i === 0 ? active.breakpoints.mobile : i === 1 ? active.breakpoints.tablet : i === 2 ? active.breakpoints.laptop : active.breakpoints.laptop;
              const key = (['mobile', 'tablet', 'laptop'] as const)[i];
              return <div key={n}><span className={'bc-frame f' + i}>{Array.from({ length: cols }).map((_, c) => <i key={c}/>)}</span><b>{n}</b><small>{cols} columns</small>
                {key ? <label className="bc-bp">{i === 0 ? '<' : '≤'}<input type="number" aria-label={n + ' breakpoint'} value={value} onChange={(e) => update({ breakpoints: { ...active.breakpoints, [key]: Number(e.target.value) || value } })}/>px</label> : <small>&gt; {active.breakpoints.laptop}px</small>}
              </div>;
            })}</div>
          </Card>
        </div>
      </main>
    </div>
    {message ? <div className="bc-toast" role="status">{message}<Tooltip label="Dismiss"><button aria-label="Dismiss" onClick={() => setMessage('')}><X size={14}/></button></Tooltip></div> : null}
  </div>;
}
