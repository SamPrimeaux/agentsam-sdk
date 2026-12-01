import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { Database, Upload, ClipboardPaste, Plug, Play, Pause, ChevronLeft, ChevronRight, ChevronDown, Link2, Check, LayoutDashboard, ChartNoAxesCombined, ScrollText, Clapperboard, RefreshCw, Trash2 } from 'lucide-react';
import { Frame, askContext, type ChromeProps } from '../components/StructuredEditors';
import type { CreativeArtifact, DesignCanvasAgentContext } from '../creative-model';
import { DataChart, DataTable } from './DataCharts';
import { DATA_FORMATS, blankData, buildBeats, defaultShape, fmt, isDataDocument, numericColumns, parseTable, statOf, type DataBeat, type DataDocument, type DataFormat, type DataSource } from './data-model';
import './data-editor.css';

const ICON: Record<DataFormat, typeof LayoutDashboard> = { dashboard: LayoutDashboard, 'visual-analysis': ChartNoAxesCombined, scrollyteller: ScrollText, 'visual-short': Clapperboard };
const titleCase = (value: string) => value.replace(/[-_]+/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase());

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) close(); };
    document.addEventListener('mousedown', away); return () => document.removeEventListener('mousedown', away);
  }, [open, close]);
  return ref;
}

function Kpis({ doc }: { doc: DataDocument }) {
  const s = doc.source; if (!s) return null;
  return <div className="pt-kpis">{doc.measures.map(m => { const st = statOf(s, doc.category, m); return st ? <div className="pt-kpi" key={m}><span>{m}</span><strong>{fmt(st.sum)}</strong><small>avg {fmt(st.avg)} · peak {fmt(st.max)} in {st.maxAt}</small></div> : null; })}</div>;
}

function BeatVisual({ doc, beat }: { doc: DataDocument; beat: DataBeat }) {
  if (beat.kind === 'intro') return <div className="pt-beat-intro"><small>{doc.kicker}</small><h2>{beat.heading}</h2><p>{beat.body}</p></div>;
  const text = <p className="pt-beat-text">{beat.body}</p>;
  if (beat.kind === 'totals') return <div className="pt-beat"><h3>{beat.heading}</h3><Kpis doc={doc} />{text}</div>;
  if (beat.kind === 'table') return <div className="pt-beat"><h3>{beat.heading}</h3><DataTable doc={doc} limit={10} /></div>;
  return <div className="pt-beat"><h3>{beat.heading}</h3><DataChart doc={doc} kind={beat.kind === 'trend' ? 'line' : 'bar'} highlight={beat.kind === 'peak' ? 'max' : undefined} />{text}</div>;
}

function Segments({ count, active, onPick, playing }: { count: number; active: number; onPick: (i: number) => void; playing?: boolean }) {
  return <div className="pt-segs" role="tablist" aria-label="Story progress">{Array.from({ length: count }, (_, i) => <button key={i} role="tab" aria-selected={i === active} aria-label={'Part ' + (i + 1)} className={(i < active ? 'is-done ' : '') + (i === active ? 'is-active' + (playing ? ' is-playing' : '') : '')} onClick={() => onPick(i)} />)}</div>;
}

function Transport({ playing, onPlay, onPrev, onNext, canPrev, canNext }: { playing: boolean; onPlay: () => void; onPrev: () => void; onNext: () => void; canPrev: boolean; canNext: boolean }) {
  return <div className="pt-transport"><button type="button" aria-label={playing ? 'Pause' : 'Play'} onClick={onPlay}>{playing ? <Pause size={15} /> : <Play size={15} />}</button><button type="button" aria-label="Previous" disabled={!canPrev} onClick={onPrev}><ChevronLeft size={16} /></button><button type="button" aria-label="Next" disabled={!canNext} onClick={onNext}><ChevronRight size={16} /></button></div>;
}

function Scrollyteller({ doc, beats }: { doc: DataDocument; beats: DataBeat[] }) {
  const [active, setActive] = useState(0); const [playing, setPlaying] = useState(false);
  const refs = useRef<(HTMLElement | null)[]>([]);
  useEffect(() => {
    const io = new IntersectionObserver(entries => entries.forEach(e => { if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.i)); }), { threshold: 0.55 });
    refs.current.forEach(el => el && io.observe(el)); return () => io.disconnect();
  }, [beats.length]);
  const go = useCallback((i: number) => refs.current[Math.max(0, Math.min(beats.length - 1, i))]?.scrollIntoView({ behavior: 'smooth', block: 'center' }), [beats.length]);
  useEffect(() => { if (!playing) return; if (active >= beats.length - 1) { setPlaying(false); return; } const t = window.setTimeout(() => go(active + 1), 4200); return () => window.clearTimeout(t); }, [playing, active, beats.length, go]);
  return <div className="pt-story">
    <div className="pt-story-top"><Segments count={beats.length} active={active} onPick={go} playing={playing} /><Transport playing={playing} onPlay={() => setPlaying(p => !p)} onPrev={() => go(active - 1)} onNext={() => go(active + 1)} canPrev={active > 0} canNext={active < beats.length - 1} /></div>
    <div className="pt-story-grid">
      <div className="pt-story-text">{beats.map((b, i) => <section key={b.id} data-i={i} ref={el => { refs.current[i] = el; }} className={i === active ? 'is-active' : ''}><h3>{b.heading}</h3><p>{b.body}</p></section>)}</div>
      <aside className="pt-story-visual"><BeatVisual doc={doc} beat={beats[Math.min(active, beats.length - 1)]} /></aside>
    </div>
  </div>;
}

function VisualShort({ doc, beats }: { doc: DataDocument; beats: DataBeat[] }) {
  const [i, setI] = useState(0); const [playing, setPlaying] = useState(false);
  useEffect(() => { if (!playing) return; const t = window.setTimeout(() => { if (i >= beats.length - 1) { setPlaying(false); } else setI(i + 1); }, 4500); return () => window.clearTimeout(t); }, [playing, i, beats.length]);
  return <div className="pt-short"><div className="pt-story-top"><Segments count={beats.length} active={i} onPick={setI} playing={playing} /><Transport playing={playing} onPlay={() => { if (i >= beats.length - 1) setI(0); setPlaying(p => !p); }} onPrev={() => setI(Math.max(0, i - 1))} onNext={() => setI(Math.min(beats.length - 1, i + 1))} canPrev={i > 0} canNext={i < beats.length - 1} /></div>
    <div className="pt-short-stage" data-agent-target="canvas"><BeatVisual doc={doc} beat={beats[i]} /></div></div>;
}

function FormatArt({ id }: { id: DataFormat }) {
  return <svg viewBox="0 0 96 64" aria-hidden="true"><rect className="pt-art-frame" x="2" y="2" width="92" height="60" rx="8" />
    {id === 'dashboard' && <><rect className="pt-art-block" x="10" y="10" width="46" height="44" rx="4" /><rect className="pt-art-block" x="62" y="10" width="24" height="20" rx="4" /><rect className="pt-art-block" x="62" y="34" width="24" height="20" rx="4" />{[16, 28, 38].map((h, k) => <rect key={k} className="pt-art-ink" x={16 + k * 13} y={48 - h} width="8" height={h} rx="2" />)}</>}
    {id === 'visual-analysis' && <><rect className="pt-art-block" x="14" y="10" width="68" height="44" rx="4" /><path className="pt-art-stroke" d="M22 42 Q34 30 44 35 T66 20" /><circle className="pt-art-ink" cx="66" cy="20" r="3.5" /></>}
    {id === 'scrollyteller' && <><rect className="pt-art-block" x="46" y="10" width="40" height="44" rx="4" /><path className="pt-art-stroke" d="M12 22h24M12 30h30M12 38h18" /><rect className="pt-art-ink" x="12" y="14" width="14" height="4" rx="2" /></>}
    {id === 'visual-short' && <><rect className="pt-art-block" x="10" y="10" width="76" height="44" rx="4" />{[14, 22, 18, 26].map((h, k) => <rect key={k} className="pt-art-ink" x={20 + k * 15} y={44 - h} width="8" height={h} rx="2" />)}<path className="pt-art-stroke" d="M16 50h40" /></>}
  </svg>;
}

type Props = ChromeProps & { artifact: CreativeArtifact; onChange: (data: CreativeArtifact['data']) => void; onAsk?: (context: DesignCanvasAgentContext) => void };

export function DataEditor({ artifact, onChange, onAsk, ...chrome }: Props) {
  const doc: DataDocument = isDataDocument(artifact.data) ? artifact.data : blankData();
  const set = (patch: Partial<DataDocument>) => onChange({ ...doc, ...patch });
  const [error, setError] = useState(''); const [paste, setPaste] = useState(false); const [pasted, setPasted] = useState('');
  const [menu, setMenu] = useState<'' | 'format' | 'source'>(''); const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const closeMenu = useCallback(() => setMenu(''), []);
  const menuRef = useOutside(Boolean(menu), closeMenu);

  const load = (text: string, name: string, kind: DataSource['kind']) => {
    try {
      const source = parseTable(text, name, kind); const shape = defaultShape(source);
      set({ source, category: shape.category, measures: shape.measures, format: doc.format || 'dashboard', headline: doc.headline || titleCase(name.replace(/\.[^.]+$/, '')), kicker: doc.kicker || 'Data' });
      setError(''); setPaste(false); setPasted('');
    } catch (e) { setError(e instanceof Error ? e.message : 'That data could not be read.'); }
  };
  const onFile = async (event: ChangeEvent<HTMLInputElement>) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) load(await file.text(), file.name, 'file'); };
  const copyLink = () => { try { void navigator.clipboard.writeText(window.location.href).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1600); }); } catch { /* non-fatal */ } };
  const format = doc.format || 'dashboard'; const FormatIcon = ICON[format];
  const beats = buildBeats(doc);
  const numeric = doc.source ? numericColumns(doc.source) : [];

  const head: ReactNode = <header className="pt-head"><input className="pt-kicker" aria-label="Kicker" value={doc.kicker} placeholder="Kicker" onChange={e => set({ kicker: e.target.value })} /><input className="pt-headline" aria-label="Headline" value={doc.headline} placeholder="Headline" onChange={e => set({ headline: e.target.value })} /></header>;

  const chooser = <div className="pt-empty"><h2>Nothing here yet</h2><p>Choose a format.</p>
    <div className="pt-formats">{DATA_FORMATS.map(f => <button key={f.id} type="button" data-agent-target={'format-' + f.id} aria-pressed={doc.format === f.id} className={doc.format === f.id ? 'is-on' : ''} onClick={() => set({ format: f.id })} title={f.description}><FormatArt id={f.id} /><span>{f.label}</span></button>)}</div>
    <div className="pt-sources">
      <button type="button" data-agent-target="import" data-agent-label="Import a file" onClick={() => fileRef.current?.click()}><Upload size={18} /><span><b>Import a file</b><small>CSV, TSV or JSON</small></span></button>
      <button type="button" data-agent-target="paste" data-agent-label="Paste data" onClick={() => setPaste(p => !p)}><ClipboardPaste size={18} /><span><b>Paste data</b><small>Rows copied from a sheet</small></span></button>
      {onAsk ? <button type="button" data-agent-target="connector" data-agent-label="Use a connector" onClick={() => onAsk(askContext(artifact, 'data-source', 'Connect a data source'))}><Plug size={18} /><span><b>Use a connector</b><small>Numbers stay up to date</small></span></button> : null}
    </div>
    {paste ? <form className="pt-paste" onSubmit={e => { e.preventDefault(); load(pasted, 'Pasted data', 'paste'); }}><textarea autoFocus rows={8} value={pasted} placeholder={'month,income,spending\nJan,4200,3100'} aria-label="Paste rows with a header line" onChange={e => setPasted(e.target.value)} /><button type="submit" disabled={!pasted.trim()}>Use this data</button></form> : null}
  </div>;

  let body: ReactNode = chooser;
  if (doc.source) {
    if (format === 'scrollyteller') body = <Scrollyteller doc={doc} beats={beats} />;
    else if (format === 'visual-short') body = <VisualShort doc={doc} beats={beats} />;
    else body = <article className="pt-article" data-agent-target="canvas">{head}<Kpis doc={doc} />
      {format === 'visual-analysis' ? <section className="pt-findings">{beats.filter(b => b.kind === 'peak' || b.kind === 'trend' || b.kind === 'totals').map(b => <p key={b.id}><b>{b.heading}.</b> {b.body}</p>)}</section> : null}
      <section><h3>{doc.measures.join(' and ')} by {doc.category}</h3><DataChart doc={doc} kind={format === 'visual-analysis' ? 'line' : 'bar'} highlight={format === 'visual-analysis' ? 'max' : undefined} /></section>
      {format === 'dashboard' ? <section><h3>Trend</h3><DataChart doc={doc} kind="line" height={200} /></section> : null}
      <section><h3>Rows</h3><DataTable doc={doc} /></section></article>;
  }

  const pageBar = <div className="pt-bar" ref={menuRef}>
    <div className="pt-menu-wrap"><button type="button" className="pt-chip" aria-haspopup="menu" aria-expanded={menu === 'format'} data-agent-target="format" data-agent-label="Choose a format" onClick={() => setMenu(m => m === 'format' ? '' : 'format')}><FormatIcon size={15} />{DATA_FORMATS.find(f => f.id === format)?.label}<ChevronDown size={14} /></button>
      {menu === 'format' ? <div className="pt-menu" role="menu">{DATA_FORMATS.map(f => { const I = ICON[f.id]; return <button key={f.id} role="menuitemradio" aria-checked={format === f.id} onClick={() => { set({ format: f.id }); setMenu(''); }}><I size={15} /><span><b>{f.label}</b><small>{f.description}</small></span>{format === f.id ? <Check size={14} /> : null}</button>; })}</div> : null}</div>
    {doc.source ? <div className="pt-menu-wrap"><button type="button" className="pt-chip" aria-haspopup="dialog" aria-expanded={menu === 'source'} data-agent-target="source" data-agent-label="Data source" onClick={() => setMenu(m => m === 'source' ? '' : 'source')}><Database size={15} />{doc.source.rows.length} rows<ChevronDown size={14} /></button>
      {menu === 'source' ? <div className="pt-menu pt-source-panel" role="dialog" aria-label="Data source">
        <p><b>{doc.source.name}</b><small>{doc.source.rows.length} rows · {doc.source.columns.length} columns</small></p>
        <label>Category<select value={doc.category} onChange={e => set({ category: e.target.value })}>{doc.source.columns.map(c => <option key={c}>{c}</option>)}</select></label>
        <fieldset><legend>Measures</legend>{numeric.filter(c => c !== doc.category).map(c => <label key={c} className="pt-check"><input type="checkbox" checked={doc.measures.includes(c)} onChange={e => set({ measures: e.target.checked ? [...doc.measures, c] : doc.measures.filter(m => m !== c) })} />{c}</label>)}</fieldset>
        <div className="pt-source-actions"><button type="button" onClick={() => fileRef.current?.click()}><RefreshCw size={14} />Replace file</button><button type="button" className="danger" onClick={() => { set({ source: null, measures: [], category: '' }); setMenu(''); }}><Trash2 size={14} />Remove data</button></div></div> : null}</div> : null}
  </div>;
  const pageActions = <button type="button" className="pt-chip" data-agent-target="share" data-agent-label="Invite people to view, comment, or edit." onClick={copyLink}>{copied ? <Check size={15} /> : <Link2 size={15} />}{copied ? 'Link copied' : 'Copy link'}</button>;

  return <Frame artifact={artifact} stageLabel="Data" selection={{ id: artifact.id, kind: 'data' }} chrome={chrome} pageBar={pageBar} pageActions={pageActions}>
    <div className="pt-data">{error ? <p className="pt-error" role="alert">{error}</p> : null}{body}</div>
    <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.json,text/csv,application/json" hidden onChange={onFile} />
  </Frame>;
}
