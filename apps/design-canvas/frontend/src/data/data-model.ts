/** Data artifact: a table (imported file, pasted rows or a connector result) told as a dashboard, analysis, scroll story or short. */
export type DataFormat = 'dashboard' | 'visual-analysis' | 'scrollyteller' | 'visual-short';
export type DataSource = { kind: 'file' | 'paste' | 'connector'; name: string; columns: string[]; rows: Record<string, string>[]; at: string };
export type DataDocument = { format: DataFormat | null; headline: string; kicker: string; category: string; measures: string[]; source: DataSource | null };
export type DataBeat = { id: string; kind: 'intro' | 'totals' | 'chart' | 'peak' | 'trend' | 'table'; heading: string; body: string };

export const DATA_FORMATS: { id: DataFormat; label: string; description: string }[] = [
  { id: 'dashboard', label: 'Dashboard', description: 'Metrics, charts and filters' },
  { id: 'visual-analysis', label: 'Visual analysis', description: 'Explore trends and explain findings' },
  { id: 'scrollyteller', label: 'Scrollyteller', description: 'A narrative told through scrolling' },
  { id: 'visual-short', label: 'Visual short', description: 'A data-driven short presentation' },
];

export const blankData = (): DataDocument => ({ format: null, headline: '', kicker: '', category: '', measures: [], source: null });

export function isDataDocument(value: unknown): value is DataDocument {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<DataDocument>;
  return typeof v.headline === 'string' && Array.isArray(v.measures) && (v.source === null || (typeof v.source === 'object' && Array.isArray((v.source as DataSource).rows)));
}

export function toNumber(raw: string | undefined): number | null {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const negative = /^\(.*\)$/.test(text);
  const n = Number(text.replace(/^\(|\)$/g, '').replace(/[$€£,%\s]/g, ''));
  return Number.isFinite(n) ? (negative ? -n : n) : null;
}

function splitDelimited(text: string, delimiter: string): string[][] {
  const out: string[][] = [];
  let row: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(c => c.trim())) out.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some(c => c.trim())) out.push(row);
  return out;
}

/** CSV / TSV / semicolon text, or JSON (array of objects, or array of arrays with a header row). Throws a plain-language Error. */
export function parseTable(text: string, name: string, kind: DataSource['kind']): DataSource {
  const body = text.replace(/^﻿/, '').trim();
  if (!body) throw new Error('That file is empty.');
  let grid: string[][];
  if (body.startsWith('[') || body.startsWith('{')) {
    let json: unknown;
    try { json = JSON.parse(body); } catch { throw new Error('That JSON could not be read.'); }
    const list = Array.isArray(json) ? json : (json as { rows?: unknown }).rows;
    if (!Array.isArray(list) || !list.length) throw new Error('Expected a list of rows in the JSON.');
    if (Array.isArray(list[0])) grid = (list as unknown[][]).map(r => r.map(c => String(c ?? '')));
    else {
      const keys: string[] = []; (list as Record<string, unknown>[]).forEach(r => Object.keys(r || {}).forEach(k => { if (!keys.includes(k)) keys.push(k); }));
      grid = [keys, ...(list as Record<string, unknown>[]).map(r => keys.map(k => { const v = r?.[k]; return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); }))];
    }
  } else {
    const head = body.split(/\r?\n/, 1)[0];
    const delimiter = [',', '\t', ';'].map(d => [d, head.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
    grid = splitDelimited(body, delimiter);
  }
  if (grid.length < 2) throw new Error('Need a header row and at least one data row.');
  const seen = new Set<string>();
  const columns = grid[0].map((h, i) => { let label = h.trim() || 'Column ' + (i + 1); while (seen.has(label)) label += '_'; seen.add(label); return label; });
  const rows = grid.slice(1, 5001).map(r => Object.fromEntries(columns.map((c, i) => [c, (r[i] ?? '').trim()])));
  return { kind, name, columns, rows, at: new Date().toISOString() };
}

export const numericColumns = (source: DataSource): string[] =>
  source.columns.filter(c => { const vals = source.rows.map(r => r[c]).filter(v => v !== ''); return vals.length > 0 && vals.filter(v => toNumber(v) !== null).length / vals.length >= 0.8; });

/** First text-like column is the category axis; the first few numeric columns are the measures. */
export function defaultShape(source: DataSource): { category: string; measures: string[] } {
  const numeric = numericColumns(source);
  const category = source.columns.find(c => !numeric.includes(c)) || source.columns[0] || '';
  return { category, measures: numeric.filter(c => c !== category).slice(0, 3) };
}

export type Stat = { sum: number; avg: number; min: number; max: number; minAt: string; maxAt: string; first: number; last: number; count: number };
export function statOf(source: DataSource, category: string, measure: string): Stat | null {
  const points = source.rows.map(r => ({ at: r[category] ?? '', v: toNumber(r[measure]) })).filter((p): p is { at: string; v: number } => p.v !== null);
  if (!points.length) return null;
  const sum = points.reduce((a, p) => a + p.v, 0);
  const lo = points.reduce((a, p) => (p.v < a.v ? p : a)); const hi = points.reduce((a, p) => (p.v > a.v ? p : a));
  return { sum, avg: sum / points.length, min: lo.v, max: hi.v, minAt: lo.at, maxAt: hi.at, first: points[0].v, last: points[points.length - 1].v, count: points.length };
}

export const fmt = (n: number): string => Math.abs(n) >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 0 }) : Number(n.toFixed(2)).toString();

/** Story beats written only from the numbers in the table, so nothing is invented. */
export function buildBeats(doc: DataDocument): DataBeat[] {
  const s = doc.source; if (!s) return [];
  const primary = doc.measures[0]; const st = primary ? statOf(s, doc.category, primary) : null;
  const beats: DataBeat[] = [{ id: 'intro', kind: 'intro', heading: doc.headline || s.name, body: s.rows.length + ' rows' + (doc.measures.length ? ' across ' + doc.measures.join(', ') : '') + ', read from ' + s.name + '.' }];
  const totals = doc.measures.map(m => { const x = statOf(s, doc.category, m); return x ? m + ' totals ' + fmt(x.sum) + ' (average ' + fmt(x.avg) + ')' : ''; }).filter(Boolean);
  if (totals.length) beats.push({ id: 'totals', kind: 'totals', heading: 'The totals', body: totals.join('. ') + '.' });
  if (primary) beats.push({ id: 'chart', kind: 'chart', heading: primary + ' by ' + doc.category, body: 'Each ' + doc.category.toLowerCase() + ' on one axis, ' + doc.measures.join(' and ') + ' side by side.' });
  if (st) beats.push({ id: 'peak', kind: 'peak', heading: 'High and low', body: primary + ' peaks at ' + fmt(st.max) + ' in ' + st.maxAt + ' and bottoms out at ' + fmt(st.min) + ' in ' + st.minAt + '.' });
  if (st && st.count > 1) { const d = st.last - st.first; beats.push({ id: 'trend', kind: 'trend', heading: 'Over the whole range', body: primary + ' went from ' + fmt(st.first) + ' to ' + fmt(st.last) + ' (' + (d >= 0 ? 'up ' : 'down ') + fmt(Math.abs(d)) + ').' }); }
  beats.push({ id: 'table', kind: 'table', heading: 'The numbers', body: 'Every row behind the story.' });
  return beats;
}
