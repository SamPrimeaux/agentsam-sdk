import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FileUp, FolderOpen, Layers, Plus, Trash2, Upload, X } from 'lucide-react';
import { contrastRatio, makeId, type AssetToken, type DesignSystemDocument } from '../creative-model';
import './design-system-page.css';

type Kind = 'color' | 'type' | 'spacing' | 'radii' | 'shadow' | 'layout' | 'component' | 'assetSet';
type Layout = NonNullable<DesignSystemDocument['layout']>;
export type SystemSectionId = 'overview' | 'colors' | 'typography' | 'spacing' | 'radii' | 'shadows' | 'layout' | 'components' | 'assets' | 'files';
export const SYSTEM_NAV: { id: SystemSectionId; label: string }[] = [
  { id: 'overview', label: 'Overview' }, { id: 'colors', label: 'Colors' }, { id: 'typography', label: 'Typography' }, { id: 'spacing', label: 'Spacing' },
  { id: 'layout', label: 'Layout' }, { id: 'radii', label: 'Corner radius' }, { id: 'shadows', label: 'Shadows' }, { id: 'components', label: 'Components' },
  { id: 'assets', label: 'Assets' }, { id: 'files', label: 'Files' },
];
const FONTS = ['Inter', 'Helvetica Neue', 'Georgia', 'Menlo', 'system-ui'];
const WEIGHTS: [number, string][] = [[300, 'Light'], [400, 'Regular'], [500, 'Medium'], [600, 'Semibold'], [700, 'Bold'], [800, 'Extra bold']];

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(file); });
}

function Auto({ value, onChange, placeholder, className = '' }: { value: string; onChange: (value: string) => void; placeholder: string; className?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => { const n = ref.current; if (n) { n.style.height = 'auto'; n.style.height = n.scrollHeight + 'px'; } };
  useEffect(fit, [value]);
  return <textarea ref={ref} rows={1} className={'pt-sys-text ' + className} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onInput={fit}/>;
}

function Card({ id, title, description, actions, children }: { id: SystemSectionId; title: string; description: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="pt-sys-card" data-system-section={id} id={'pt-sys-' + id}>
    <header><div><h2>{title}</h2><p>{description}</p></div><div className="pt-sys-actions">{actions}</div></header>
    {children}
  </section>;
}
const AddBtn = ({ label = 'Add', onClick, agentTarget }: { label?: string; onClick: () => void; agentTarget?: string }) => <button type="button" className="pt-sys-add" data-agent-target={agentTarget} onClick={onClick}><Plus size={13}/> {label}</button>;
const Empty = ({ children }: { children: ReactNode }) => <div className="pt-sys-empty">{children}</div>;
const Del = ({ label, onClick }: { label: string; onClick: () => void }) => <button type="button" className="pt-sys-del" aria-label={label} title={label} onClick={onClick}><Trash2 size={13}/></button>;

function Dialog({ title, preview, children, onClose, onSubmit, canSubmit, submitLabel = 'Add' }: { title: string; preview?: ReactNode; children: ReactNode; onClose: () => void; onSubmit: () => void; canSubmit: boolean; submitLabel?: string }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return <div className="pt-dlg-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <form className="pt-dlg" role="dialog" aria-modal="true" aria-label={title} onSubmit={(e) => { e.preventDefault(); if (canSubmit) onSubmit(); }}>
      <header><strong>{title}</strong><button type="button" aria-label="Close" onClick={onClose}><X size={15}/></button></header>
      {preview ? <div className="pt-dlg-preview">{preview}</div> : null}
      <div className="pt-dlg-body">{children}</div>
      <footer><button type="button" className="pt-dlg-ghost" onClick={onClose}>Cancel</button><button type="submit" className="pt-dlg-solid" disabled={!canSubmit}>{submitLabel}</button></footer>
    </form>
  </div>;
}
const Row = ({ label, children }: { label: string; children: ReactNode }) => <label className="pt-dlg-row"><span>{label}</span><div>{children}</div></label>;

type Props = {
  title: string; data: DesignSystemDocument; update: (patch: Partial<DesignSystemDocument>) => void;
  onAsk?: (kind: 'github' | 'connectors') => void; onUploadFont: () => void; onUploadBrand: () => void; onImportTokens: () => void; notify: (message: string) => void;
};

export function DesignSystemPage({ title, data, update, onAsk, onUploadFont, onUploadBrand, onImportTokens, notify }: Props) {
  const [kind, setKind] = useState<Kind | null>(null);
  const layout: Layout = data.layout || { breakpoints: [], gridColumns: [], containerWidths: [] };
  const guidance = data.guidance || { tokens: '', components: '', accessibility: '' };
  const setGuidance = (patch: Partial<typeof guidance>) => update({ guidance: { ...guidance, ...patch } });
  const colorGroups = Array.from(new Set(data.colors.map((c) => c.group || 'Palette')));
  const assetSets = Array.from(new Set(data.assets.map((a) => a.set || 'Assets')));

  return <div className="pt-sys-page">
    <article className="pt-sys-hero" data-system-section="overview" id="pt-sys-overview">
      <h1>{title}</h1>
      <Auto className="lead" value={data.description} onChange={(description) => update({ description })} placeholder="Write what this system is for, the rules it follows, and how to use its tokens and components. AgentSam reads this before it designs anything."/>
      <h3>Principles</h3>
      <ul>{data.principles.map((p, i) => <li key={i}><Auto value={p} placeholder="A short rule the whole system follows" onChange={(v) => update({ principles: data.principles.map((x, j) => j === i ? v : x) })}/><button type="button" className="pt-sys-del" aria-label="Remove principle" onClick={() => update({ principles: data.principles.filter((_, j) => j !== i) })}><X size={12}/></button></li>)}</ul>
      <button type="button" className="pt-sys-link" onClick={() => update({ principles: [...data.principles, ''] })}><Plus size={13}/> Add a principle</button>
      <h3>Using tokens</h3><Auto value={guidance.tokens} onChange={(tokens) => setGuidance({ tokens })} placeholder="Which colors, type and spacing to reach for, and when."/>
      <h3>Using components</h3><Auto value={guidance.components} onChange={(components) => setGuidance({ components })} placeholder="Where the components come from, and the one or two that are easy to misuse."/>
      <h3>Accessibility</h3><Auto value={guidance.accessibility} onChange={(accessibility) => setGuidance({ accessibility })} placeholder="Which text and background pairs are guaranteed legible, the focus ring, and what never relies on color alone."/>
    </article>

    <section className="pt-sys-start">
      <h3>Not sure where to start?</h3>
      <div>
        {onAsk ? <button type="button" data-agent-target="sync-github" onClick={() => onAsk('github')}><span className="g"><FolderOpen size={15}/></span><strong>Sync from GitHub</strong><small>Point AgentSam at a repository; it imports tokens and components from code.</small></button> : null}
        {onAsk ? <button type="button" data-agent-target="build-connectors" onClick={() => onAsk('connectors')}><span className="c"><Layers size={15}/></span><strong>Build from connectors</strong><small>AgentSam builds from your connected tools, or asks you a few questions first.</small></button> : null}
        <button type="button" data-agent-target="upload-brand" onClick={onUploadBrand}><span className="u"><Upload size={15}/></span><strong>Upload brand files</strong><small>Drop in logos, fonts, guidelines and token files. They land in Assets, Typography and Files.</small></button>
      </div>
      <button type="button" className="pt-sys-link" onClick={onImportTokens}><FileUp size={13}/> Import a tokens JSON file</button>
    </section>

    <Card id="colors" title="Colors" description="Ask AgentSam for a palette, a dark or high-contrast theme, a check for contrast and color-blind safety, or add groups by hand." actions={<AddBtn agentTarget="add-color" onClick={() => setKind('color')}/>}>
      {data.colors.length ? colorGroups.map((g) => <div className="pt-sys-group" key={g}><h4>{g}</h4>{data.colors.filter((c) => (c.group || 'Palette') === g).map((c) => <div className="pt-sys-row" key={c.id}>
        <input type="color" className="sw" value={/^#[0-9a-f]{6}$/i.test(c.value) ? c.value : '#000000'} aria-label="Pick color" onChange={(e) => update({ colors: data.colors.map((v) => v.id === c.id ? { ...v, value: e.target.value } : v) })}/>
        <input aria-label="Color name" value={c.name} onChange={(e) => update({ colors: data.colors.map((v) => v.id === c.id ? { ...v, name: e.target.value } : v) })}/>
        <input aria-label="Color value" className="mono" value={c.value} onChange={(e) => update({ colors: data.colors.map((v) => v.id === c.id ? { ...v, value: e.target.value } : v) })}/>
        <span className="meta">{Math.max(contrastRatio(c.value, '#ffffff'), contrastRatio(c.value, '#000000')).toFixed(1)}:1</span>
        <Del label="Delete color" onClick={() => update({ colors: data.colors.filter((v) => v.id !== c.id) })}/></div>)}</div>) : <Empty>No colors yet.</Empty>}
    </Card>

    <Card id="typography" title="Typography" description="Ask AgentSam to pick a type pairing, set up display, heading and body styles, or load your brand fonts. Or add styles yourself." actions={<><AddBtn agentTarget="add-type" onClick={() => setKind('type')}/><button type="button" className="pt-sys-add" onClick={onUploadFont}><Upload size={13}/> Upload font</button></>}>
      {data.typography.length ? data.typography.map((t) => <div className="pt-sys-row type" key={t.id}>
        <span className="aa" style={{ fontFamily: '"' + t.family + '", system-ui, sans-serif', fontWeight: t.weight }}>Aa</span>
        <input aria-label="Style name" value={t.role} onChange={(e) => update({ typography: data.typography.map((v) => v.id === t.id ? { ...v, role: e.target.value } : v) })}/>
        <input aria-label="Font" value={t.family} onChange={(e) => update({ typography: data.typography.map((v) => v.id === t.id ? { ...v, family: e.target.value } : v) })}/>
        <input aria-label="Size" className="num" type="number" min={8} max={200} value={t.size} onChange={(e) => update({ typography: data.typography.map((v) => v.id === t.id ? { ...v, size: Number(e.target.value) } : v) })}/>
        <span className="meta">{t.fontData ? 'Uploaded' : WEIGHTS.find((w) => w[0] === t.weight)?.[1] || t.weight}</span>
        <Del label="Delete type style" onClick={() => update({ typography: data.typography.filter((v) => v.id !== t.id) })}/></div>) : <Empty>No type styles or font files yet.</Empty>}
    </Card>

    {(['spacing', 'radii'] as const).map((key) => <Card key={key} id={key} title={key === 'spacing' ? 'Spacing' : 'Corner radius'} description={key === 'spacing' ? 'Ask AgentSam for a spacing scale: a few steps from tight to roomy. Or add values yourself, with a note on when to use each.' : 'Ask AgentSam for the corner radii, from sharp to fully round, or add them yourself.'} actions={<AddBtn agentTarget={'add-' + key} onClick={() => setKind(key)}/>}>
      {data[key].length ? data[key].map((t) => <div className="pt-sys-row" key={t.id}>
        <span className={'scale ' + key} style={key === 'spacing' ? { width: Math.min(160, Math.max(4, t.value)) } : { borderRadius: Math.min(24, t.value) }}/>
        <input aria-label="Token name" value={t.name} onChange={(e) => update({ [key]: data[key].map((v) => v.id === t.id ? { ...v, name: e.target.value } : v) })}/>
        <input aria-label="Value" className="num" type="number" min={0} value={t.value} onChange={(e) => update({ [key]: data[key].map((v) => v.id === t.id ? { ...v, value: Number(e.target.value) } : v) })}/>
        <span className="meta">{t.unit}</span>
        <Del label="Delete token" onClick={() => update({ [key]: data[key].filter((v) => v.id !== t.id) })}/></div>) : <Empty>{key === 'spacing' ? 'No spacing values yet.' : 'No corner radii yet.'}</Empty>}
    </Card>)}

    <Card id="layout" title="Layout" description="Breakpoints, grid columns and container widths your layouts snap to." actions={<AddBtn agentTarget="add-layout" onClick={() => setKind('layout')}/>}>
      {(['breakpoints', 'gridColumns', 'containerWidths'] as const).some((k) => layout[k].length) ? (['breakpoints', 'gridColumns', 'containerWidths'] as const).filter((k) => layout[k].length).map((k) => <div className="pt-sys-group" key={k}><h4>{k === 'breakpoints' ? 'Breakpoints' : k === 'gridColumns' ? 'Grid columns' : 'Container widths'}</h4>{layout[k].map((t) => <div className="pt-sys-row" key={t.id}>
        <input aria-label="Name" value={t.name} onChange={(e) => update({ layout: { ...layout, [k]: layout[k].map((v) => v.id === t.id ? { ...v, name: e.target.value } : v) } })}/>
        <input aria-label="Value" className="num" type="number" value={t.value} onChange={(e) => update({ layout: { ...layout, [k]: layout[k].map((v) => v.id === t.id ? { ...v, value: Number(e.target.value) } : v) } })}/>
        <span className="meta">{t.unit}</span><Del label="Delete layout token" onClick={() => update({ layout: { ...layout, [k]: layout[k].filter((v) => v.id !== t.id) } })}/></div>)}</div>) : <Empty>No layout values yet.</Empty>}
    </Card>

    <Card id="shadows" title="Shadows" description="Ask AgentSam for an elevation scale, one shadow per level in each theme, or add them yourself." actions={<AddBtn agentTarget="add-shadow" onClick={() => setKind('shadow')}/>}>
      {data.shadows.length ? data.shadows.map((s) => <div className="pt-sys-row" key={s.id}>
        <span className="shadow" style={{ boxShadow: `${s.x}px ${s.y}px ${s.blur}px ${s.spread}px ${s.color}` }}/>
        <input aria-label="Shadow name" value={s.name} onChange={(e) => update({ shadows: data.shadows.map((v) => v.id === s.id ? { ...v, name: e.target.value } : v) })}/>
        <span className="meta mono">{s.x} {s.y} {s.blur} {s.spread}</span><Del label="Delete shadow" onClick={() => update({ shadows: data.shadows.filter((v) => v.id !== s.id) })}/></div>) : <Empty>No shadows yet.</Empty>}
    </Card>

    <Card id="components" title="Components" description="Ask AgentSam to build components from your code or a description: buttons, inputs, cards and their previews, with usage notes beside each." actions={<AddBtn label="Create" agentTarget="add-component" onClick={() => setKind('component')}/>}>
      {data.components.length ? data.components.map((c) => <div className="pt-sys-row comp" key={c.id}>
        <input aria-label="Component name" value={c.name} onChange={(e) => update({ components: data.components.map((v) => v.id === c.id ? { ...v, name: e.target.value } : v) })}/>
        <input aria-label="Variant" value={c.variant} onChange={(e) => update({ components: data.components.map((v) => v.id === c.id ? { ...v, variant: e.target.value } : v) })}/>
        <input aria-label="Description" className="wide" value={c.description} placeholder="Usage notes" onChange={(e) => update({ components: data.components.map((v) => v.id === c.id ? { ...v, description: e.target.value } : v) })}/>
        <Del label="Delete component" onClick={() => update({ components: data.components.filter((v) => v.id !== c.id) })}/></div>) : <Empty>No components yet.</Empty>}
    </Card>

    <Card id="assets" title="Assets" description="Ask AgentSam to gather your logos and icons from a repo, or drop files into a set." actions={<AddBtn label="New set" agentTarget="add-asset-set" onClick={() => setKind('assetSet')}/>}>
      {data.assets.length ? assetSets.map((set) => <div className="pt-sys-group" key={set}><h4>{set}</h4><div className="pt-sys-tiles">{data.assets.filter((a) => (a.set || 'Assets') === set).map((a) => <figure key={a.id}>
        {a.kind.startsWith('image/') ? <img src={a.dataUrl} alt={a.name}/> : <div className="file">{a.name.split('.').pop()}</div>}<figcaption>{a.name}</figcaption>
        <Del label="Delete asset" onClick={() => update({ assets: data.assets.filter((v) => v.id !== a.id) })}/></figure>)}</div></div>) : <Empty>No files yet.</Empty>}
    </Card>

    <Card id="files" title="Files" description="Guidelines, brand books and token files you've added." actions={<button type="button" className="pt-sys-add" onClick={onUploadBrand}><Upload size={13}/> Upload</button>}>
      {data.files.length ? data.files.map((f) => <div className="pt-sys-row" key={f.id}><span className="file-ico">{f.name.split('.').pop()}</span><span className="grow">{f.name}</span><span className="meta">{Math.max(1, Math.round(f.size / 1024))} KB</span><Del label="Remove file" onClick={() => update({ files: data.files.filter((v) => v.id !== f.id) })}/></div>) : <Empty>No files added.</Empty>}
    </Card>

    {kind ? <SystemDialog kind={kind} data={data} groups={colorGroups} update={update} onClose={() => setKind(null)} notify={notify}/> : null}
  </div>;
}

function SystemDialog({ kind, data, groups, update, onClose, notify }: { kind: Kind; data: DesignSystemDocument; groups: string[]; update: Props['update']; onClose: () => void; notify: (m: string) => void }) {
  const [name, setName] = useState('');
  const [value, setValue] = useState(kind === 'color' ? '#397ff2' : kind === 'type' ? '16' : '8');
  const [group, setGroup] = useState(groups[0] || '__new');
  const [groupName, setGroupName] = useState('');
  const [note, setNote] = useState('');
  const [family, setFamily] = useState('Inter');
  const [weight, setWeight] = useState(400);
  const [lineHeight, setLineHeight] = useState('1.4');
  const [unit, setUnit] = useState('px');
  const [shadow, setShadow] = useState({ x: '0', y: '4', blur: '16', spread: '0', color: '#000000' });
  const [layoutGroup, setLayoutGroup] = useState<'breakpoints' | 'gridColumns' | 'containerWidths'>('breakpoints');
  const [variant, setVariant] = useState('Default');
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const layout: Layout = data.layout || { breakpoints: [], gridColumns: [], containerWidths: [] };
  const num = (v: string) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const effectiveGroup = group === '__new' ? groupName.trim() || 'Palette' : group;

  const submit = async () => {
    if (kind === 'color') update({ colors: [...data.colors, { id: makeId('color'), name: name.trim(), value, group: effectiveGroup, note }] });
    else if (kind === 'type') update({ typography: [...data.typography, { id: makeId('type'), role: name.trim(), family, size: num(value) || 16, weight, lineHeight: num(lineHeight) || 1.4 }] });
    else if (kind === 'spacing' || kind === 'radii') update({ [kind]: [...data[kind], { id: makeId('scale'), name: name.trim(), value: num(value), unit }] });
    else if (kind === 'shadow') update({ shadows: [...data.shadows, { id: makeId('shadow'), name: name.trim(), x: num(shadow.x), y: num(shadow.y), blur: num(shadow.blur), spread: num(shadow.spread), color: shadow.color }] });
    else if (kind === 'layout') update({ layout: { ...layout, [layoutGroup]: [...layout[layoutGroup], { id: makeId('layout'), name: name.trim(), value: num(value), unit: layoutGroup === 'gridColumns' ? 'columns' : unit }] } });
    else if (kind === 'component') update({ components: [...data.components, { id: makeId('component'), name: name.trim(), description: note, variant: variant || 'Default' }] });
    else if (kind === 'assetSet') {
      const accepted = files.filter((f) => f.size <= 3_000_000);
      const added: AssetToken[] = [];
      for (const f of accepted) added.push({ id: makeId('asset'), name: f.name, kind: f.type || 'file', dataUrl: await readDataUrl(f), size: f.size, set: name.trim() });
      if (accepted.length < files.length) notify('Skipped ' + (files.length - accepted.length) + ' file(s) over 3 MB.');
      update({ assets: [...data.assets, ...added] });
      notify('Added ' + added.length + ' file' + (added.length === 1 ? '' : 's') + ' to ' + name.trim() + '.');
    }
    onClose();
  };
  const titles: Record<Kind, string> = { color: 'New color', type: 'New type style', spacing: 'New spacing value', radii: 'New corner radius', shadow: 'New shadow', layout: 'New layout value', component: 'New component', assetSet: 'New set' };
  const preview = kind === 'color' ? <span className="pv-swatch" style={{ background: value }}/>
    : kind === 'type' ? <span className="pv-aa" style={{ fontFamily: '"' + family + '", system-ui, sans-serif', fontWeight: weight }}>Aa</span>
    : kind === 'shadow' ? <span className="pv-shadow" style={{ boxShadow: `${num(shadow.x)}px ${num(shadow.y)}px ${num(shadow.blur)}px ${num(shadow.spread)}px ${shadow.color}` }}/>
    : kind === 'radii' ? <span className="pv-radius" style={{ borderRadius: num(value) }}/>
    : kind === 'spacing' ? <span className="pv-space" style={{ width: Math.min(220, Math.max(4, num(value))) }}/> : undefined;
  const placeholders: Record<Kind, string> = { color: 'e.g. brand-500', type: 'e.g. heading-lg', spacing: 'e.g. space-4', radii: 'e.g. radius-md', shadow: 'e.g. elevation-2', layout: 'e.g. tablet', component: 'e.g. Button', assetSet: 'e.g. Logos' };
  return <Dialog title={titles[kind]} preview={preview} onClose={onClose} onSubmit={() => void submit()} canSubmit={!!name.trim() && (kind !== 'assetSet' || files.length > 0) && (kind !== 'color' || /^#[0-9a-f]{6}$/i.test(value))}>
    {kind === 'color' ? <>
      <Row label="Group"><select value={group} onChange={(e) => setGroup(e.target.value)}>{groups.map((g) => <option key={g} value={g}>{g}</option>)}<option value="__new">New group…</option></select></Row>
      {group === '__new' ? <Row label="Group name"><input autoFocus placeholder="e.g. brand" value={groupName} onChange={(e) => setGroupName(e.target.value)}/></Row> : null}
    </> : null}
    <Row label={kind === 'type' ? 'Style name' : kind === 'color' ? 'Color name' : kind === 'assetSet' ? 'Name' : 'Name'}><input autoFocus={!(kind === 'color' && group === '__new')} placeholder={placeholders[kind]} value={name} onChange={(e) => setName(e.target.value)}/></Row>
    {kind === 'color' ? <Row label="Value"><span className="pt-dlg-color"><input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} onChange={(e) => setValue(e.target.value)} aria-label="Pick color"/><input className="mono" value={value} onChange={(e) => setValue(e.target.value)}/></span></Row> : null}
    {kind === 'type' ? <>
      <Row label="Font"><select value={family} onChange={(e) => setFamily(e.target.value)}>{Array.from(new Set([...FONTS, ...data.typography.filter((t) => t.fontData).map((t) => t.family)])).map((f) => <option key={f}>{f}</option>)}</select></Row>
      <div className="pt-dlg-grid"><Row label="Weight"><select value={weight} onChange={(e) => setWeight(Number(e.target.value))}>{WEIGHTS.map(([w, l]) => <option key={w} value={w}>{l}</option>)}</select></Row><Row label="Size"><input type="number" min={8} max={200} value={value} onChange={(e) => setValue(e.target.value)}/></Row><Row label="Line height"><input type="number" min={0.8} max={3} step={0.1} value={lineHeight} onChange={(e) => setLineHeight(e.target.value)}/></Row></div>
    </> : null}
    {kind === 'spacing' || kind === 'radii' ? <div className="pt-dlg-grid two"><Row label="Value"><input type="number" min={0} step={0.5} value={value} onChange={(e) => setValue(e.target.value)}/></Row><Row label="Unit"><select value={unit} onChange={(e) => setUnit(e.target.value)}><option>px</option><option>rem</option></select></Row></div> : null}
    {kind === 'shadow' ? <><div className="pt-dlg-grid four">{(['x', 'y', 'blur', 'spread'] as const).map((k) => <Row key={k} label={k.toUpperCase()}><input type="number" value={shadow[k]} onChange={(e) => setShadow({ ...shadow, [k]: e.target.value })}/></Row>)}</div><Row label="Color"><span className="pt-dlg-color"><input type="color" value={shadow.color} onChange={(e) => setShadow({ ...shadow, color: e.target.value })}/><input className="mono" value={shadow.color} onChange={(e) => setShadow({ ...shadow, color: e.target.value })}/></span></Row></> : null}
    {kind === 'layout' ? <>
      <Row label="Kind"><select value={layoutGroup} onChange={(e) => setLayoutGroup(e.target.value as typeof layoutGroup)}><option value="breakpoints">Breakpoint</option><option value="gridColumns">Grid columns</option><option value="containerWidths">Container width</option></select></Row>
      <div className="pt-dlg-grid two"><Row label="Value"><input type="number" min={0} value={value} onChange={(e) => setValue(e.target.value)}/></Row><Row label="Unit">{layoutGroup === 'gridColumns' ? <input value="columns" readOnly/> : <select value={unit} onChange={(e) => setUnit(e.target.value)}><option>px</option><option>rem</option></select>}</Row></div>
    </> : null}
    {kind === 'component' ? <Row label="Variant"><input value={variant} onChange={(e) => setVariant(e.target.value)}/></Row> : null}
    {kind === 'assetSet' ? <div className={'pt-dlg-drop' + (over ? ' over' : '')} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); setFiles((cur) => [...cur, ...Array.from(e.dataTransfer.files)]); }}>
      <Upload size={14}/> {files.length ? files.length + ' file' + (files.length === 1 ? '' : 's') + ' ready' : 'Drop files here or'} <button type="button" onClick={() => pick.current?.click()}>Choose files…</button>
      <input ref={pick} hidden multiple type="file" accept="image/*,.svg,.pdf" onChange={(e) => { setFiles((cur) => [...cur, ...Array.from(e.target.files || [])]); e.currentTarget.value = ''; }}/></div> : null}
    {kind !== 'assetSet' && kind !== 'spacing' && kind !== 'radii' && kind !== 'shadow' && kind !== 'layout' ? <Row label={kind === 'component' ? 'Usage notes' : 'Usage note'}><textarea rows={2} placeholder="Optional. When should AgentSam use it?" value={note} onChange={(e) => setNote(e.target.value)}/></Row> : null}
  </Dialog>;
}
