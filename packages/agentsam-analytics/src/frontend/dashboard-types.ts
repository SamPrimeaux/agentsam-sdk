/**
 * Presentation contract for one dashboard. Read models are mapped into this
 * shape (specs.ts) so every section renders through the same components and
 * a new data source only needs a mapper, not new UI.
 */
export type Tone = "ok" | "warn" | "bad" | "neutral";
export type SeriesColor = "s1" | "s2" | "s3" | "s4" | "ok" | "warn" | "bad";
export type Unit = "count" | "usd" | "ms" | "pct" | "score";

export type KpiSpec = {
  label: string;
  value: string;
  /** Change against the previous period, only when the source provides one. */
  delta?: string;
  tone?: Tone;
  trend?: number[];
  /** One line of context under the value, e.g. why it is empty. */
  hint?: string;
  color?: SeriesColor;
};

export type SeriesSpec = { name: string; color: SeriesColor; data: number[] };

export type ChartSpec = {
  head: string;
  unit: Unit;
  stack: boolean;
  allowBar: boolean;
  labels: string[];
  series: SeriesSpec[];
  /** How the headline number is derived from the series. */
  total: "sum" | "avg" | "last";
  /** Series the headline reads from when total is "avg" or "last". */
  headline?: number;
  max?: number;
  /** Set for categorical x axes, where a connecting line would imply a trend. */
  bars?: boolean;
};

export type Cell =
  | string
  | number
  | { kind: "text"; value: string | number; align?: "right"; weight?: "strong" }
  | { kind: "muted"; value: string | number; align?: "right" }
  | { kind: "mono"; value: string | number; display?: string }
  | { kind: "pill"; value: string; tone: Tone }
  | { kind: "bar"; value: number; label?: string }
  | { kind: "spark"; values: number[] };

export type Column = { label: string; align?: "left" | "right"; width?: string };
export type Row = { cells: Cell[]; children?: Row[] };

export type TableSpec = {
  id: string;
  label: string;
  columns: Column[];
  rows: Row[];
  empty?: { title: string; body: string };
  note?: string;
};

export type DashboardSpec = {
  id: string;
  title: string;
  subtitle: string;
  kpis: KpiSpec[];
  chart?: ChartSpec;
  tables: TableSpec[];
  /** Headline state shown beside the title. */
  status?: { label: string; tone: Tone };
  /** Short factual caveats shown under the content (coverage, pricing basis). */
  notes?: string[];
  /** Clickable next steps (connect/repair paths) — never a dead label. */
  actions?: Array<{ label: string; href: string; detail?: string }>;
  /** True when the numbers are illustrative, not measured. */
  sample?: boolean;
};
