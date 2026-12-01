import type { ReactNode } from 'react';
import { fmt, toNumber, type DataDocument } from './data-model';

const W = 720; const PAD = { l: 52, r: 10, t: 12, b: 30 };

/** Grouped bars or lines for the chosen measures. Colours come from the theme (--pt-s0..2 map to chart/primary tokens). */
export function DataChart({ doc, kind = 'bar', height = 260, highlight }: { doc: DataDocument; kind?: 'bar' | 'line'; height?: number; highlight?: 'max' | 'min' }) {
  const s = doc.source; if (!s || !doc.measures.length) return null;
  const cats = s.rows.map(r => r[doc.category] ?? '');
  const series = doc.measures.map(m => s.rows.map(r => toNumber(r[m])));
  const all = series.flat().filter((v): v is number => v !== null);
  if (!all.length) return null;
  const hi = Math.max(0, ...all); const lo = Math.min(0, ...all); const span = hi - lo || 1;
  const pw = W - PAD.l - PAD.r; const ph = height - PAD.t - PAD.b;
  const y = (v: number) => PAD.t + ph - ((v - lo) / span) * ph;
  const step = pw / Math.max(cats.length, 1);
  const every = Math.ceil(cats.length / 12);
  const ticks = [0, 1, 2, 3, 4].map(i => lo + (span * i) / 4);
  const firstSeries = series[0];
  let extreme = -1;
  if (highlight && firstSeries) firstSeries.forEach((v, i) => { if (v === null) return; if (extreme < 0) { extreme = i; return; } const cur = firstSeries[extreme] as number; if (highlight === 'max' ? v > cur : v < cur) extreme = i; });
  const bars: ReactNode[] = [];
  if (kind === 'bar') {
    const bw = (step * 0.72) / series.length;
    series.forEach((vals, si) => vals.forEach((v, i) => { if (v === null) return; const x = PAD.l + i * step + step * 0.14 + si * bw; const top = y(Math.max(v, 0)); const base = y(Math.min(v, 0)) ;
      bars.push(<rect key={si + '-' + i} className={'pt-s' + si + (si === 0 && i === extreme ? ' is-hot' : '')} x={x} y={top} width={Math.max(bw - 1, 1)} height={Math.max(base - top, 1)} rx={2}><title>{cats[i]} · {doc.measures[si]}: {fmt(v)}</title></rect>); }));
  } else {
    series.forEach((vals, si) => {
      const pts = vals.map((v, i) => v === null ? null : [PAD.l + i * step + step / 2, y(v)] as const);
      let d = ''; let pen = false;
      pts.forEach(p => { if (!p) { pen = false; return; } d += (pen ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1) + ' '; pen = true; });
      bars.push(<path key={'l' + si} className={'pt-line pt-l' + si} d={d.trim()} />);
      if (cats.length <= 48) pts.forEach((p, i) => { if (p) bars.push(<circle key={si + 'd' + i} className={'pt-dot pt-s' + si + (si === 0 && i === extreme ? ' is-hot' : '')} cx={p[0]} cy={p[1]} r={extreme === i && si === 0 ? 5 : 3}><title>{cats[i]} · {doc.measures[si]}: {fmt(vals[i] as number)}</title></circle>); });
    });
  }
  return <figure className="pt-chart">
    <svg viewBox={'0 0 ' + W + ' ' + height} role="img" aria-label={doc.measures.join(', ') + ' by ' + doc.category}>
      {ticks.map((t, i) => <g key={i}><line className="pt-grid" x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} /><text className="pt-tick" x={PAD.l - 8} y={y(t) + 4} textAnchor="end">{fmt(t)}</text></g>)}
      {bars}
      {cats.map((c, i) => i % every === 0 ? <text key={i} className="pt-tick" x={PAD.l + i * step + step / 2} y={height - 10} textAnchor="middle">{c.length > 10 ? c.slice(0, 9) + '…' : c}</text> : null)}
    </svg>
    <figcaption className="pt-legend">{doc.measures.map((m, i) => <span key={m}><i className={'pt-s' + i} />{m}</span>)}</figcaption>
  </figure>;
}

export function DataTable({ doc, limit = 12 }: { doc: DataDocument; limit?: number }) {
  const s = doc.source; if (!s) return null;
  return <div className="pt-table-wrap"><table className="pt-table"><thead><tr>{s.columns.map(c => <th key={c}>{c}</th>)}</tr></thead>
    <tbody>{s.rows.slice(0, limit).map((r, i) => <tr key={i}>{s.columns.map(c => <td key={c}>{r[c]}</td>)}</tr>)}</tbody></table>
    {s.rows.length > limit ? <p className="pt-table-more">{s.rows.length - limit} more rows in {s.name}</p> : null}</div>;
}
