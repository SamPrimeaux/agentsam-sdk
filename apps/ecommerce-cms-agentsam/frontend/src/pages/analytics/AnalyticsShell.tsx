import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { RangePicker } from "@inneranimalmedia/analytics-ui";
import type { AnalyticsOutletContext } from "../../App";
import type { RangeKey } from "../../lib/types";

const TITLES: Record<string, string> = {
  overview: "Overview",
  finance: "Finance",
  health: "Health",
  security: "Security",
};

export default function AnalyticsShell() {
  const location = useLocation();
  const selectedRange = new URLSearchParams(location.search).get("range");
  const [range, setRange] = useState<RangeKey>(() => (
    ["24h", "7d", "30d", "90d", "YTD", "All"].includes(selectedRange || "") ? selectedRange as RangeKey : "30d"
  ));
  const navigate = useNavigate();
  // Only Local Studio's console host injects this bridge. A standalone commerce
  // installation resolves /admin/analytics to its own overview, not Platform.
  const hostNavigate = (window as Window & { __agentsamAdminNavigate?: (href: string) => boolean }).__agentsamAdminNavigate;
  const hostNavigationAvailable = typeof hostNavigate === "function";
  const hostedFrame = hostNavigationAvailable && window.parent !== window;
  const segment = location.pathname.split("/").pop() || "overview";

  useEffect(() => {
    const title = TITLES[segment] || "Analytics";
    document.title = `${title} — Ecommerce Analytics`;
  }, [segment]);

  return (
    <div className="embed embed--light-shell" style={{ minHeight: "100%" }}>
      <div className="embed-bar embed-bar--range-only">
        <div className="commerce-analytics-views">
          <span className="commerce-analytics-label">Commerce analytics</span>
          <nav aria-label="Commerce analytics views">
            {Object.entries(TITLES).map(([key, label]) => {
              const to = "/analytics/" + key;
              // Embedded views retain the canonical parent URL, including the chosen range.
              // Standalone commerce keeps its own router.
              return hostedFrame ? (
                <button
                  key={key}
                  type="button"
                  className={segment === key ? "btn active" : "btn"}
                  aria-current={segment === key ? "page" : undefined}
                  onClick={() => { if (segment !== key && !hostNavigate?.("/admin" + to + "?range=" + encodeURIComponent(range))) navigate(to); }}
                >
                  {label}
                </button>
              ) : (
                <NavLink key={key} to={to} className={({ isActive }) => isActive ? "btn active" : "btn"}>
                  {label}
                </NavLink>
              );
            })}
          </nav>
        </div>
        <div className="commerce-analytics-actions">
          <RangePicker value={range} onChange={setRange} />
          {hostNavigationAvailable && (
            <a href="/admin/analytics" className="btn analytics-platform-link">
              Platform analytics <span aria-hidden="true">↗</span>
            </a>
          )}
        </div>
      </div>
      <div className="page">
        <Outlet context={{ range, setRange } satisfies AnalyticsOutletContext} />
      </div>
    </div>
  );
}
