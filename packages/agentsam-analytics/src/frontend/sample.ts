import type { Cell, DashboardSpec, Row, SeriesColor, SeriesSpec, Tone } from "./dashboard-types";

/**
 * Illustrative dashboards. They only render behind the explicit "Preview with
 * sample data" toggle and are always labelled as sample data by the page.
 * Every dashboard also has a live read model; nothing here is measured.
 */
export type SampleSection =
  | "overview" | "usage" | "tools" | "performance" | "health" | "scores" | "finance" | "security";

const N = 30;
const series = (base: number, amp: number, trend: number, phase: number) =>
  Array.from({ length: N }, (_, i) => Math.max(0, Math.round(base + amp * Math.sin(i / 3.2 + phase) + i * trend)));
const S = (name: string, color: SeriesColor, ...a: [number, number, number, number]): SeriesSpec =>
  ({ name, color, data: series(...a) });
const labels = () => {
  const end = new Date();
  return Array.from({ length: N }, (_, i) => {
    const d = new Date(end);
    d.setDate(end.getDate() - (N - 1 - i));
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  });
};
const trend = (seed: number, dir = 0.4) => series(50, 18, dir, seed);
const text = (value: string | number | undefined, weight?: "strong"): Cell => ({ kind: "text", value: value ?? "", weight });
const right = (value: string | number | undefined): Cell => ({ kind: "text", value: value ?? "", align: "right" });
const muted = (value: string | number | undefined, r = false): Cell => ({ kind: "muted", value: value ?? "", ...(r ? { align: "right" as const } : {}) });
const pill = (value: string | undefined, tone: Tone): Cell => ({ kind: "pill", value: value ?? "", tone });
const bar = (value: number): Cell => ({ kind: "bar", value, label: `${value.toFixed(1)}%` });
const row = (...cells: Cell[]): Row => ({ cells });
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

export function sampleSpec(section: SampleSection): DashboardSpec {
  const xs = labels();
  const base = { sample: true as const };
  switch (section) {
    case "overview": {
      const ok = S("Succeeded", "s2", 48, 18, 0.5, 0), bad = S("Failed", "bad", 2, 1.5, 0.02, 1.7);
      const total = sum(ok.data) + sum(bad.data);
      return { ...base, id: "overview", title: "Overview", subtitle: "Activity, reliability and recorded cost across your account.",
        kpis: [
          { label: "Events", value: total.toLocaleString("en-US"), delta: "+12%", tone: "ok", trend: trend(0), color: "s1" },
          { label: "Success rate", value: `${((sum(ok.data) / total) * 100).toFixed(1)}%`, delta: "+0.6%", tone: "ok", trend: trend(1), color: "s2" },
          { label: "Recorded cost", value: "$4.82", delta: "+8%", tone: "warn", trend: trend(2), color: "s3" },
          { label: "Avg duration", value: "1.3s", delta: "-4%", tone: "ok", trend: trend(3, -0.3), color: "s4" },
        ],
        chart: { head: "Total events", unit: "count", stack: true, allowBar: true, total: "sum", labels: xs, series: [ok, bad] },
        tables: [
          { id: "runs", label: "Recent runs", columns: [{ label: "Run" }, { label: "Source" }, { label: "Status" }, { label: "Duration", align: "right" }, { label: "Cost", align: "right" }, { label: "When", align: "right" }],
            rows: [["Plan sync", "Agent runs", "Succeeded", "ok", "1.2s", "$0.0031", "2m ago"], ["Catalog update", "Agent runs", "Succeeded", "ok", "2.4s", "$0.0058", "14m ago"], ["Chat reply", "Direct calls", "Succeeded", "ok", "0.8s", "$0.0012", "31m ago"], ["Web fetch", "Agent runs", "Failed", "bad", "30.0s", "$0.0004", "1h ago"]]
              .map((r) => row(text(r[0], "strong"), muted(r[1]), pill(r[2], r[3] as Tone), right(r[4]), right(r[5]), muted(r[6], true))) },
          { id: "tools", label: "Top tools", columns: [{ label: "Tool" }, { label: "Trend", align: "right" }, { label: "Calls", align: "right" }, { label: "Success", width: "220px" }],
            rows: [["catalog.search", 482, 99.2], ["file.read", 311, 98.7], ["shell.run", 204, 94.1], ["db.query", 143, 97.9]]
              .map((r, i) => row({ kind: "mono", value: r[0] as string }, { kind: "spark", values: trend(i) }, right((r[1] as number).toLocaleString("en-US")), bar(r[2] as number))) },
        ] };
    }
    case "usage": {
      const input = S("Input", "s1", 5200, 2600, 40, 0), cached = S("Cached input", "s2", 2100, 1200, 15, 1.4), out = S("Output", "s3", 1400, 700, 25, 2.6);
      const g = (name: string, kids: Array<[string, number, string, string, string, string]>): Row => ({
        cells: [text(name, "strong"), { kind: "spark", values: trend(1) }, right(kids.reduce((a, k) => a + k[1], 0)), muted(""), muted(""), muted(""), muted("")],
        children: kids.map((k) => row(muted(k[0]), { kind: "spark", values: trend(2) }, right(k[1]), right(k[2]), right(k[3]), right(k[4]), right(k[5]))),
      });
      return { ...base, id: "usage", title: "Usage and cost", subtitle: "Token volume and cost by capability and model.",
        kpis: [
          { label: "Total tokens", value: `${(sum(input.data) + sum(cached.data) + sum(out.data) > 1e5 ? ((sum(input.data) + sum(cached.data) + sum(out.data)) / 1000).toFixed(1) + "K" : "0")}`, delta: "+9%", tone: "ok", trend: trend(0), color: "s1" },
          { label: "Requests", value: "1,637", delta: "+12%", tone: "ok", trend: trend(1), color: "s2" },
          { label: "Cached share", value: "23.9%", delta: "+2.1%", tone: "ok", trend: trend(2), color: "s3" },
          { label: "Recorded cost", value: "$4.82", delta: "+8%", tone: "warn", trend: trend(3), color: "s4" },
        ],
        chart: { head: "Total tokens", unit: "count", stack: true, allowBar: true, total: "sum", labels: xs, series: [input, cached, out] },
        tables: [{ id: "usage", label: "Detailed usage", columns: [{ label: "Source / capability" }, { label: "Trend", align: "right" }, { label: "Requests", align: "right" }, { label: "Input", align: "right" }, { label: "Output", align: "right" }, { label: "Total", align: "right" }, { label: "Cost", align: "right" }],
          rows: [g("Agent runs", [["Responses", 412, "1,540", "2,210", "3,750", "$0.0015"], ["Tool planning", 188, "920", "640", "1,560", "$0.0006"]]), g("Direct calls", [["Chat completions", 301, "1,220", "1,890", "3,110", "$0.0012"], ["Embeddings", 640, "2,480", "—", "2,480", "$0.0010"]])] }] };
    }
    case "tools": {
      const okS = S("Succeeded", "s2", 38, 14, 0.4, 0.5), bad = S("Failed", "bad", 1, 1, 0.02, 2);
      return { ...base, id: "tools", title: "Tools", subtitle: "Measured tool calls, success rates and latency.",
        kpis: [
          { label: "Measured calls", value: "1,204", delta: "+15%", tone: "ok", trend: trend(0), color: "s1" },
          { label: "Success rate", value: "97.1%", delta: "+0.4%", tone: "ok", trend: trend(1), color: "s2" },
          { label: "Avg execution", value: "412ms", delta: "-6%", tone: "ok", trend: trend(2, -0.3), color: "s3" },
          { label: "Slowest p95", value: "2.1s", delta: "+3%", tone: "warn", trend: trend(3), color: "s4" },
        ],
        chart: { head: "Tool calls", unit: "count", stack: true, allowBar: true, total: "sum", labels: xs, series: [okS, bad] },
        tables: [{ id: "tools", label: "Tool calls", columns: [{ label: "Tool" }, { label: "Calls", align: "right" }, { label: "Success", width: "220px" }, { label: "Avg duration", align: "right" }],
          rows: [["catalog.search", 482, 99.2, "340ms"], ["file.read", 311, 98.7, "85ms"], ["shell.run", 204, 94.1, "2.1s"], ["db.query", 143, 97.9, "220ms"], ["web.fetch", 64, 88.5, "1.5s"]]
            .map((r) => row({ kind: "mono", value: r[0] as string }, right(r[1]), bar(r[2] as number), right(r[3]))) }] };
    }
    case "performance": {
      return { ...base, id: "performance", title: "Performance", subtitle: "Latency percentiles and error rate by operation.",
        kpis: [
          { label: "p50 latency", value: "320ms", delta: "-2%", tone: "ok", trend: trend(0, -0.2), color: "s2" },
          { label: "p95 latency", value: "1.1s", delta: "+4%", tone: "warn", trend: trend(1), color: "s1" },
          { label: "p99 latency", value: "2.4s", delta: "+6%", tone: "warn", trend: trend(2), color: "s4" },
          { label: "Error rate", value: "2.6%", delta: "-0.5%", tone: "ok", trend: trend(3, -0.3), color: "s3" },
        ],
        chart: { head: "p95 latency", unit: "ms", stack: false, allowBar: false, total: "avg", headline: 1, labels: xs,
          series: [S("p50", "s2", 320, 60, 1, 0), S("p95", "s1", 1100, 220, 2, 1), S("p99", "s4", 2400, 420, 3, 2)] },
        tables: [{ id: "ops", label: "Operations", columns: [{ label: "Operation" }, { label: "Requests", align: "right" }, { label: "p50", align: "right" }, { label: "p95", align: "right" }, { label: "p99", align: "right" }],
          rows: [["Responses", 412, "280ms", "0.9s", "1.9s"], ["Tool planning", 188, "350ms", "1.2s", "2.6s"], ["Embeddings", 640, "90ms", "210ms", "480ms"]]
            .map((r) => row(text(r[0] as string, "strong"), right(r[1]), right(r[2]), right(r[3]), right(r[4]))) }] };
    }
    case "health":
      return { ...base, id: "health", title: "Health", subtitle: "Failure patterns and operational evidence.",
        kpis: [
          { label: "Success rate", value: "97.4%", delta: "+0.6%", tone: "ok", trend: trend(0), color: "s2" },
          { label: "Failures", value: "43", delta: "-12%", tone: "ok", trend: trend(1, -0.4), color: "s1" },
          { label: "Retries", value: "18", delta: "+2", tone: "warn", trend: trend(2), color: "s3" },
          { label: "Open incidents", value: "0", tone: "ok", trend: trend(3, 0), color: "s4" },
        ],
        tables: [{ id: "patterns", label: "Failure patterns", columns: [{ label: "Operation" }, { label: "Error" }, { label: "Count", align: "right" }, { label: "Last seen", align: "right" }],
          rows: [["web.fetch", "upstream_timeout", 21, "2h ago"], ["shell.run", "exit_code_1", 14, "5h ago"], ["db.query", "permission_denied", 8, "Yesterday"]]
            .map((r) => row({ kind: "mono", value: r[0] as string }, pill(r[1] as string, "bad"), right(r[2]), muted(r[3] as string, true))) }] };
    case "scores": {
      return { ...base, id: "scores", title: "Scores", subtitle: "Evaluation results by family over time.",
        kpis: [
          { label: "Overall", value: "86", delta: "+1.2", tone: "ok", trend: trend(0), color: "s1" },
          { label: "Accuracy", value: "88", delta: "+0.8", tone: "ok", trend: trend(1), color: "s2" },
          { label: "Safety", value: "94", delta: "+0.3", tone: "ok", trend: trend(2), color: "s3" },
          { label: "Tool use", value: "79", delta: "+2.1", tone: "ok", trend: trend(3), color: "s4" },
        ],
        chart: { head: "Overall score", unit: "score", stack: false, allowBar: false, total: "avg", labels: xs, max: 100,
          series: [S("Accuracy", "s1", 86, 4, 0.05, 0), S("Safety", "s2", 93, 2, 0.02, 1), S("Tool use", "s3", 78, 5, 0.08, 2)] },
        tables: [{ id: "fam", label: "By family", columns: [{ label: "Family" }, { label: "Score", width: "220px" }, { label: "Runs", align: "right" }],
          rows: [["Accuracy", 88, 412], ["Safety", 94, 380], ["Tool use", 79, 291]].map((r) => row(text(r[0] as string, "strong"), { kind: "bar", value: r[1] as number, label: String(r[1]) }, right(r[2]))) }] };
    }
    case "finance":
      return { ...base, id: "finance", title: "Finance", subtitle: "Sales, orders and refunds from connected sources.",
        kpis: [
          { label: "Revenue", value: "$12,480", delta: "+14%", tone: "ok", trend: trend(0), color: "s1" },
          { label: "Orders", value: "214", delta: "+9%", tone: "ok", trend: trend(1), color: "s2" },
          { label: "Refunds", value: "$310", delta: "+1%", tone: "warn", trend: trend(2, 0), color: "s3" },
          { label: "Net", value: "$12,170", delta: "+14%", tone: "ok", trend: trend(3), color: "s4" },
        ],
        chart: { head: "Total revenue", unit: "usd", stack: true, allowBar: true, total: "sum", labels: xs, series: [S("Product sales", "s1", 300, 160, 4, 0), S("Services", "s4", 110, 70, 1.5, 1.2)] },
        tables: [{ id: "orders", label: "Orders", columns: [{ label: "Order" }, { label: "Channel" }, { label: "Status" }, { label: "Total", align: "right" }, { label: "Date", align: "right" }],
          rows: [["#1042", "Online store", "Paid", "ok", "$84.00", "Dec 19"], ["#1041", "Online store", "Paid", "ok", "$126.50", "Dec 18"], ["#1040", "Invoice", "Pending", "warn", "$1,200.00", "Dec 18"], ["#1039", "Online store", "Refunded", "bad", "$42.00", "Dec 17"]]
            .map((r) => row({ kind: "mono", value: String(r[0] ?? "") }, muted(r[1]), pill(r[2], r[3] as Tone), right(r[4]), muted(r[5], true))) }] };
    case "security":
      return { ...base, id: "security", title: "Security", subtitle: "Sign-ins, key use and blocked requests.",
        kpis: [
          { label: "Sign-ins", value: "342", delta: "+5%", tone: "ok", trend: trend(0), color: "s1" },
          { label: "Failed sign-ins", value: "7", delta: "-30%", tone: "ok", trend: trend(1, -0.4), color: "s3" },
          { label: "Active keys", value: "2", tone: "ok", trend: trend(2, 0), color: "s2" },
          { label: "Blocked requests", value: "19", delta: "+4", tone: "warn", trend: trend(3), color: "s4" },
        ],
        tables: [{ id: "events", label: "Events", columns: [{ label: "Event" }, { label: "Actor" }, { label: "Method" }, { label: "Result" }, { label: "When", align: "right" }],
          rows: [["Sign-in", "Owner", "Password and code", "Succeeded", "ok", "12m ago"], ["Key used", "CI runner", "API key", "Succeeded", "ok", "1h ago"], ["Sign-in", "Unknown", "Password", "Failed", "bad", "3h ago"], ["Key used", "Old deploy script", "API key", "Blocked", "warn", "Yesterday"]]
            .map((r) => row(text(r[0], "strong"), muted(r[1]), muted(r[2]), pill(r[3], r[4] as Tone), muted(r[5], true))) }] };
  }
}
