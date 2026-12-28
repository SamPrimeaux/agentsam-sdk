import { useNavigate } from "@tanstack/react-router";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import {
  AgentSamAnalyticsPage,
  type AnalyticsDashboardSection,
} from "@inneranimalmedia/agentsam-analytics/frontend";
import "@inneranimalmedia/agentsam-analytics/theme.css";

/** Platform analytics uses a query namespace: the four similarly named
 * /admin/analytics/* paths remain owned by the embedded commerce console. */
export function StudioAnalyticsPage({ section }: { section: AnalyticsDashboardSection }) {
  const navigate = useNavigate();
  const user = useCurrentUser();
  // No cross-session snapshot retention for the unverified dev fallback.
  const accountScope = user && !user.isDevFallback && user.accountId
    ? JSON.stringify([user.accountId, user.id])
    : null;
  return (
    <AgentSamAnalyticsPage
      settingsHref="/admin/settings"
      commerceHref="/admin/analytics/overview"
      accountScope={accountScope}
      navigation={{
        section,
        href: (next) => `/admin/analytics?section=${encodeURIComponent(next)}`,
        onNavigate: (next) => { void navigate({ to: "/admin/analytics", search: { section: next } }); },
      }}
    />
  );
}
