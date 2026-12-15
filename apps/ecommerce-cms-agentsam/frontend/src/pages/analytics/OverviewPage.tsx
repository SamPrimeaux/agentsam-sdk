import { useEffect, useState } from "react";
import { FinancialMetricDeck, FinancialSourceCoverage } from "@inneranimalmedia/financial-analytics/ui";
import { fetchFinanceAnalytics } from "../../lib/api";
import type { FinancialAnalyticsReadModel } from "@inneranimalmedia/financial-analytics";
import type { RangeKey } from "../../lib/types";

type PageProps = { range: RangeKey; tenant?: string };

export default function OverviewPage({ range }: PageProps) {
  const [data, setData] = useState<FinancialAnalyticsReadModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchFinanceAnalytics(range)
      .then((result) => { if (!cancelled) setData(result); })
      .catch((cause) => { if (!cancelled) setError(cause?.message || "Analytics data unavailable"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [range, refresh]);

  const updated = data ? new Date(data.generatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
  const stale = Boolean(data && data.range !== range);

  return (
    <section className="analytics-overview">
      <div className="page-head finance-head">
        <div>
          <h1 className="page-title">Overview</h1>
          <p className="page-sub">A concise view of recorded business activity and source coverage · {range}</p>
          {updated && <p className="finance-updated">Updated {updated}{stale ? ` · refreshing ${range}` : ""}</p>}
        </div>
        <div className="page-actions">
          <button className="btn" type="button" onClick={() => setRefresh((value) => value + 1)} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>
      {error && <div className="card finance-error" role="alert">{error}</div>}
      {!data && loading && <div className="card finance-loading" role="status">Loading account snapshot…</div>}
      {data && <>
        <FinancialMetricDeck model={data} variant="overview" />
        <FinancialSourceCoverage model={data} />
      </>}
    </section>
  );
}
