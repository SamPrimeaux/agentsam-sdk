import { useNavigate } from "@tanstack/react-router";
import {
  AgentSamAnalyticsPage,
  type AnalyticsDashboardSection,
} from "@inneranimalmedia/agentsam-analytics/frontend";
import "@inneranimalmedia/agentsam-analytics/theme.css";

/** Platform analytics uses a query namespace: the four similarly named
 * /admin/analytics/* paths remain owned by the embedded commerce console. */
export function StudioAnalyticsPage({ section }: { section: AnalyticsDashboardSection }) {
  const navigate = useNavigate();
  return (
    <AgentSamAnalyticsPage
      settingsHref="/admin/settings"
      navigation={{
        section,
        href: (next) => `/admin/analytics?section=${encodeURIComponent(next)}`,
        onNavigate: (next) => { void navigate({ to: "/admin/analytics", search: { section: next } }); },
      }}
    />
  );
}
