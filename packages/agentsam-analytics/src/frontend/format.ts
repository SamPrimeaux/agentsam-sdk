import type { Unit } from "./dashboard-types";

export const pct = (v: number | null | undefined) =>
  v == null ? "—" : `${(v * 100).toFixed(1)}%`;

export const rate = (r: number | null | undefined, successes: number, samples: number) =>
  pct(r ?? (samples > 0 ? successes / samples : null));

export const money = (v: number | null | undefined) =>
  v == null ? "—" : `$${v.toFixed(v < 1 ? 4 : 2)}`;

export const ms = (v: number | null | undefined) => {
  if (v == null) return "—";
  if (v >= 60_000) return `${(v / 60_000).toFixed(1)}m`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}s`;
  return `${Math.round(v)}ms`;
};

export const short = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, "")}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(n * 100) / 100);
};

export const num = (n: number | null | undefined) =>
  n == null ? "—" : n.toLocaleString("en-US");

/** Axis labels are compact; tooltip values are exact. */
export function axisValue(v: number, unit: Unit): string {
  if (unit === "usd") return `$${short(v)}`;
  if (unit === "ms") return v >= 1000 ? `${(v / 1000).toFixed(1).replace(/\.0$/, "")}s` : `${Math.round(v)}ms`;
  if (unit === "pct") return `${Math.round(v)}%`;
  return short(v);
}

export function exactValue(v: number, unit: Unit): string {
  if (unit === "usd") return `$${v.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  if (unit === "ms") return `${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}ms`;
  if (unit === "pct") return `${v.toFixed(1)}%`;
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** Axis ceiling on a 1/2/2.5/5/10 ladder so gridlines land on round numbers. */
export function niceMax(peak: number): number {
  if (!(peak > 0)) return 4;
  const raw = peak / 4;
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((q) => q * magnitude).find((q) => q >= raw) ?? raw;
  return step * 4;
}

export function bucketLabel(bucket: string | null | undefined): string {
  if (!bucket || typeof bucket !== "string") return "—";
  const d = new Date(bucket.length <= 10 ? `${bucket}T00:00:00` : bucket.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return bucket;
  return bucket.length > 10
    ? d.toLocaleTimeString("en-US", { hour: "numeric" })
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Operation ids already carry their domain in some ledgers; never repeat it. */
export const opName = (domain: string, operation: string) =>
  operation.startsWith(`${domain}.`) ? operation : `${domain}.${operation}`;

/** Registry host, account id and full digest are noise in a table; the full value stays in the title and CSV. */
export const shortImage = (image: string) =>
  image
    .replace(/^registry\.cloudflare\.com\/[0-9a-f]{32}\//, "")
    .replace(/(@sha256:[0-9a-f]{12})[0-9a-f]+$/, "$1");

/** Adds zero rows for missing calendar days so time is evenly spaced on the x axis. */
export function fillDays<T>(rows: T[], day: (row: T) => string, empty: (day: string) => T): T[] {
  if (rows.length < 2 || !rows.every((row) => /^\d{4}-\d{2}-\d{2}$/.test(day(row)))) return rows;
  const byDay = new Map(rows.map((row) => [day(row), row]));
  const keys = [...byDay.keys()].sort();
  const out: T[] = [];
  const end = Date.parse(`${keys[keys.length - 1]}T00:00:00Z`);
  for (let t = Date.parse(`${keys[0]}T00:00:00Z`); t <= end && out.length < 1000; t += 86_400_000) {
    const key = new Date(t).toISOString().slice(0, 10);
    out.push(byDay.get(key) ?? empty(key));
  }
  return out;
}
