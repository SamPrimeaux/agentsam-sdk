import { Component, useEffect, useRef, useState, type CSSProperties, type ErrorInfo, type ReactNode } from "react";
import type { Cell, ChartSpec, DashboardSpec, KpiSpec, Row, SeriesColor, TableSpec, Tone } from "./dashboard-types";
import { axisValue, exactValue, niceMax } from "./format.js";

const color = (c: SeriesColor | undefined) => `var(--aa-${c ?? "s1"})`;
const toneVar = (t: Tone | undefined) =>
  t === "ok" ? "var(--aa-ok)" : t === "warn" ? "var(--aa-warn)" : t === "bad" ? "var(--aa-bad)" : "var(--aa-muted)";

function sparkPath(values: number[], w: number, h: number, pad: number): string {
  if (values.length < 2) return `M0 ${h / 2} L${w} ${h / 2}`;
  const max = Math.max(...values), min = Math.min(...values), span = max - min || 1;
  return values
    .map((v, i) => `${i ? "L" : "M"}${((i * w) / (values.length - 1)).toFixed(1)} ${(h - pad - ((v - min) / span) * (h - pad * 2)).toFixed(1)}`)
    .join(" ");
}

export function KpiTile({ kpi }: { kpi: KpiSpec }) {
  const c = color(kpi.color);
  const path = kpi.trend && kpi.trend.length > 1 ? sparkPath(kpi.trend, 300, 40, 4) : null;
  return (
    <div className="aa-card aa-kpi">
      <div className="aa-kpi-label">{kpi.label}</div>
      <div className="aa-kpi-row">
        <span className="aa-kpi-value">{kpi.value}</span>
        {kpi.delta ? <span className="aa-kpi-delta" style={{ color: toneVar(kpi.tone) }}>{kpi.delta}</span> : null}
      </div>
      {kpi.hint ? <div className="aa-kpi-hint">{kpi.hint}</div> : null}
      {path ? (
        <svg viewBox="0 0 300 40" width="100%" height="40" preserveAspectRatio="none" role="img" aria-label={`${kpi.label} trend`}>
          <path d={`${path} L300 40 L0 40 Z`} fill={c} opacity="0.12" />
          <path d={path} fill="none" stroke={c} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        </svg>
      ) : null}
    </div>
  );
}

const X0 = 48, Y0 = 12, Y1 = 212, H = 240;

/** Draws in real pixels so text stays the same size on every screen width. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(880);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

const clip = (label: string, chars: number) => (label.length > chars ? `${label.slice(0, Math.max(1, chars - 1))}…` : label);

export function TimeSeries({ chart }: { chart: ChartSpec }) {
  const [kind, setKind] = useState<"line" | "bar">("line");
  const [hover, setHover] = useState<number | null>(null);
  const [ref, width] = useWidth();
  const n = chart.labels.length;
  const mode = chart.bars ? "bar" : chart.allowBar ? kind : "line";
  const X1 = Math.max(X0 + 40, width - 12);
  // Bars sit in equal slots; lines run from edge to edge.
  const slotW = (X1 - X0) / Math.max(n, 1);
  const X = (i: number) => (mode === "bar" || n < 2 ? X0 + slotW * (i + 0.5) : X0 + (i * (X1 - X0)) / (n - 1));
  const sums = Array.from({ length: n }, (_, i) => chart.series.reduce((t, s) => t + (s.data[i] ?? 0), 0));
  const peak = mode === "bar" && chart.stack ? Math.max(0, ...sums) : Math.max(0, ...chart.series.flatMap((s) => s.data));
  const max = chart.max ?? niceMax(peak);
  const Y = (v: number) => Y1 - (v / max) * (Y1 - Y0);
  const headline = (() => {
    const idx = chart.headline ?? 0;
    if (chart.total === "sum") return chart.stack ? sums.reduce((a, b) => a + b, 0) : (chart.series[idx]?.data.reduce((a, b) => a + b, 0) ?? 0);
    const d = chart.series[idx]?.data ?? [];
    if (!d.length) return 0;
    return chart.total === "last" ? (d[d.length - 1] ?? 0) : d.reduce((a, b) => a + b, 0) / d.length;
  })();
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor((X1 - X0) / 88))));
  const labelChars = Math.max(6, Math.floor((slotW * every) / 6.5));
  const barW = Math.max(2, Math.min(28, slotW * 0.6));
  const tipW = 180;
  const tipX = hover == null ? 0 : X(hover) + 12 + tipW > width ? Math.max(0, X(hover) - 12 - tipW) : X(hover) + 12;

  return (
    <div className="aa-card aa-chart">
      <div className="aa-chart-head">
        <div className="aa-chart-title">
          <div className="aa-muted-12">{chart.head}</div>
          <div className="aa-chart-total">{exactValue(Math.round(headline * 100) / 100, chart.unit)}</div>
        </div>
        {chart.allowBar && !chart.bars ? (
          <div className="aa-seg-group" role="group" aria-label="Chart type">
            {(["line", "bar"] as const).map((k) => (
              <button key={k} type="button" className="aa-seg" aria-pressed={kind === k} onClick={() => setKind(k)}>{k === "line" ? "Line" : "Bar"}</button>
            ))}
          </div>
        ) : null}
      </div>
      <div ref={ref} className="aa-chart-plot">
        <svg viewBox={`0 0 ${width} ${H}`} width="100%" height={H} role="img" aria-label={`${chart.head}, ${chart.series.length} series`}>
          {[0, 1, 2, 3, 4].map((i) => (
            <g key={i}>
              <line x1={X0} x2={X1} y1={Y1 - i * 50} y2={Y1 - i * 50} stroke="var(--aa-line)" />
              <text x={X0 - 8} y={Y1 - i * 50 + 4} textAnchor="end" fontSize="11" fill="var(--aa-muted)">{axisValue((max / 4) * i, chart.unit)}</text>
            </g>
          ))}
          {chart.labels.map((label, i) => (i % every ? null : (
            <text key={i} x={X(i)} y={H - 6} textAnchor={mode === "line" && n > 1 && i === 0 ? "start" : mode === "line" && n > 1 && i === n - 1 ? "end" : "middle"} fontSize="11" fill="var(--aa-muted)">{clip(label, labelChars)}</text>
          )))}
          {mode === "line"
            ? chart.series.map((s) => (
                <g key={s.name}>
                  <path d={s.data.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join(" ")} fill="none" stroke={color(s.color)} strokeWidth="1.75" strokeLinejoin="round" />
                  {n <= 31 ? s.data.map((v, i) => <circle key={i} cx={X(i)} cy={Y(v)} r={n === 1 ? 4 : 2.25} fill={color(s.color)} />) : null}
                </g>
              ))
            : Array.from({ length: n }, (_, i) => {
                let base = Y1;
                return chart.series.map((s, k) => {
                  const v = s.data[i] ?? 0;
                  const h = (v / max) * (Y1 - Y0);
                  const slot = chart.stack ? 0 : (k - (chart.series.length - 1) / 2) * (barW / chart.series.length);
                  const w = chart.stack ? barW : barW / chart.series.length;
                  if (chart.stack) base -= h;
                  const y = chart.stack ? base : Y1 - h;
                  return <rect key={`${i}-${s.name}`} x={(X(i) - w / 2 + slot).toFixed(1)} y={y.toFixed(1)} width={w.toFixed(1)} height={Math.max(0, h).toFixed(1)} fill={color(s.color)} />;
                });
              })}
          {Array.from({ length: n }, (_, i) => (
            <rect key={i} x={X(i) - slotW / 2} y={Y0} width={slotW} height={Y1 - Y0} fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
          ))}
          {hover != null && hover < n ? (
            <g pointerEvents="none">
              <line x1={X(hover)} x2={X(hover)} y1={Y0} y2={Y1} stroke="var(--aa-muted)" strokeDasharray="3 3" />
              <g transform={`translate(${tipX} 20)`}>
                <rect width={tipW} height={34 + 16 * chart.series.length} rx="8" fill="var(--aa-panel2)" stroke="var(--aa-line)" />
                <text x="12" y="20" fontSize="11" fontWeight="600" fill="var(--aa-text)">{clip(chart.labels[hover] ?? "", 26)}</text>
                {chart.series.map((s, k) => (
                  <g key={s.name}>
                    <circle cx="16" cy={36 + k * 16} r="3.5" fill={color(s.color)} />
                    <text x="26" y={40 + k * 16} fontSize="11" fill="var(--aa-muted)">{s.name}</text>
                    <text x={tipW - 12} y={40 + k * 16} fontSize="11" fill="var(--aa-text)" textAnchor="end">{exactValue(s.data[hover] ?? 0, chart.unit)}</text>
                  </g>
                ))}
              </g>
            </g>
          ) : null}
        </svg>
      </div>
      <div className="aa-legend">
        {chart.series.map((s) => {
          const swatch = { "--aa-swatch": color(s.color) };
          return <span key={s.name}><i style={swatch as CSSProperties} />{s.name}</span>;
        })}
      </div>
    </div>
  );
}

function CellView({ cell }: { cell: Cell }) {
  if (typeof cell === "string" || typeof cell === "number") return <span>{cell}</span>;
  switch (cell.kind) {
    case "text": return <span style={cell.weight === "strong" ? { fontWeight: 500 } : undefined}>{cell.value}</span>;
    case "muted": return <span className="aa-dim">{cell.value}</span>;
    case "mono": return <span className="aa-mono" title={cell.display ? String(cell.value) : undefined}>{cell.display ?? cell.value}</span>;
    case "pill": return <span className="aa-pill" style={{ color: toneVar(cell.tone) }}><i style={{ background: toneVar(cell.tone) }} />{cell.value}</span>;
    case "bar": {
      const v = Math.max(0, Math.min(100, cell.value));
      const tone: Tone = v > 97 ? "ok" : v > 92 ? "warn" : "bad";
      return (
        <div className="aa-barcell">
          <div className="aa-bartrack"><div style={{ width: `${v}%`, background: toneVar(tone) }} /></div>
          <span>{cell.label ?? `${v.toFixed(1)}%`}</span>
        </div>
      );
    }
    case "spark":
      return <svg viewBox="0 0 60 18" width="60" height="18" aria-hidden="true"><path d={sparkPath(cell.values, 60, 18, 2)} fill="none" stroke="var(--aa-s2)" strokeWidth="1.5" /></svg>;
  }
}

const cellAlign = (cell: Cell, fallback: "left" | "right") =>
  typeof cell === "object" && "align" in cell && cell.align ? cell.align : fallback;

export function cellText(cell: Cell): string {
  if (typeof cell === "string" || typeof cell === "number") return String(cell);
  if (cell.kind === "spark") return "";
  if (cell.kind === "bar") return cell.label ?? `${cell.value.toFixed(1)}%`;
  return String(cell.value);
}

export function tableToCsv(table: TableSpec): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [table.columns.map((c) => esc(c.label)).join(",")];
  const walk = (rows: Row[]) => rows.forEach((r) => { lines.push(r.cells.map((c) => esc(cellText(c))).join(",")); if (r.children) walk(r.children); });
  walk(table.rows);
  return lines.join("\n");
}

function RowView({ row, columns, depth }: { row: Row; columns: TableSpec["columns"]; depth: number }) {
  const [open, setOpen] = useState(true);
  const expandable = !!row.children?.length;
  return (
    <>
      <tr className={expandable ? "aa-group-row" : undefined}>
        {row.cells.map((cell, i) => {
          const align = cellAlign(cell, columns[i]?.align ?? "left");
          return (
            <td key={i} style={{ textAlign: align, paddingLeft: i === 0 ? 12 + depth * 22 : undefined }}>
              {i === 0 && expandable ? (
                <button type="button" className="aa-disclose" aria-expanded={open} onClick={() => setOpen(!open)}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true" style={{ transform: `rotate(${open ? 90 : 0}deg)` }}><path d="M9 6l6 6-6 6" /></svg>
                  <CellView cell={cell} />
                </button>
              ) : <CellView cell={cell} />}
            </td>
          );
        })}
      </tr>
      {expandable && open ? row.children!.map((child, i) => <RowView key={i} row={child} columns={columns} depth={depth + 1} />) : null}
    </>
  );
}

export function SkeletonRows() {
  return (
    <div className="aa-skeleton" role="status" aria-label="Loading table">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i}><span style={{ flex: 3 }} /><span /><span /><span /></div>
      ))}
    </div>
  );
}

export function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="aa-empty-state">
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--aa-muted)" strokeWidth="1.6" aria-hidden="true"><path d="M4 12h4l2-6 4 12 2-6h4" /></svg>
      <div className="aa-empty-title">{title}</div>
      <div className="aa-empty-body">{body}</div>
    </div>
  );
}

export function TableCard({ tables, loading, active, onActive }: { tables: TableSpec[]; loading: boolean; active: number; onActive: (i: number) => void }) {
  const table = tables[Math.min(active, tables.length - 1)];
  if (!table) return null;
  return (
    <div className="aa-card aa-tablecard">
      <div role="tablist" className="aa-tabs-row">
        {tables.map((t, i) => (
          <button key={t.id} type="button" role="tab" aria-selected={t === table} className="aa-tab" onClick={() => onActive(i)}>{t.label}</button>
        ))}
      </div>
      <div className="aa-tablewrap">
        {loading ? <SkeletonRows /> : table.rows.length === 0 ? (
          <EmptyState title={table.empty?.title ?? "Nothing to show"} body={table.empty?.body ?? "No rows for this period."} />
        ) : (
          <table className="aa-grid">
            <thead><tr>{table.columns.map((c) => <th key={c.label} style={{ textAlign: c.align ?? "left", width: c.width }}>{c.label}</th>)}</tr></thead>
            <tbody>{table.rows.map((r, i) => <RowView key={i} row={r} columns={table.columns} depth={0} />)}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function InlineNotice({ message, tone = "bad", onRetry }: { message: string; tone?: "bad" | "warn"; onRetry?: () => void }) {
  return (
    <div className={`aa-notice aa-notice-${tone}`} role="alert">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 16.5v.5" /></svg>
      <span>{message}</span>
      {onRetry ? <button type="button" className="aa-btn" onClick={onRetry}>Retry</button> : null}
    </div>
  );
}

export function DashboardView({ spec, loading }: { spec: DashboardSpec; loading: boolean }) {
  const [tab, setTab] = useState(0);
  const columns = { "--aa-cols": Math.min(Math.max(spec.kpis.length, 1), 4) };
  return (
    <>
      {spec.actions?.length ? (
        <div className="aa-actions">
          {spec.actions.map((a) => (
            <div key={a.href + a.label} className="aa-action-row">
              <a className="aa-btn aa-btn-primary" href={a.href}>{a.label}</a>
              {a.detail ? <span>{a.detail}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
      <div className="aa-kpis" style={columns as CSSProperties}>
        {spec.kpis.map((k) => <KpiTile key={k.label} kpi={k} />)}
      </div>
      {spec.chart && spec.chart.labels.length > 0 ? <TimeSeries chart={spec.chart} /> : null}
      {spec.tables.length ? <TableCard tables={spec.tables} loading={loading} active={tab} onActive={setTab} /> : null}
      {spec.notes?.length ? <div className="aa-notes">{spec.notes.map((n) => <p key={n}>{n}</p>)}</div> : null}
    </>
  );
}

/**
 * One bad panel must never take the page down: render failures stay inside the
 * panel as an inline notice with a retry, and navigation keeps working.
 */
export class PanelBoundary extends Component<{ resetKey: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error("analytics panel failed", error, info.componentStack); }
  componentDidUpdate(prev: { resetKey: string }) { if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false }); }
  render() {
    return this.state.failed
      ? <InlineNotice message="This dashboard couldn't be displayed. The rest of the page is unaffected." onRetry={() => this.setState({ failed: false })} />
      : this.props.children;
  }
}
