import { useNavigate } from "@tanstack/react-router";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import {
  AgentSamAnalyticsPage,
  type AnalyticsDashboardSection,
} from "@inneranimalmedia/agentsam-analytics/frontend";
import "@inneranimalmedia/agentsam-analytics/theme.css";

/** Platform analytics uses a query namespace: the four similarly named
 * /admin/analytics/* paths remain owned by the embedded commerce console. */
export function StudioAnalyticsPage({ section }: { section: AnalyticsDashboardSection }) {
  const navigate = useNavigate();
  const { user, isPending } = useCurrentUserState();
  // Discard the package read cache when the host principal/account changes.
  const scope = user ? JSON.stringify([user.id, user.accountId ?? null]) : isPending ? "pending" : "signed-out";
  return (
    <AgentSamAnalyticsPage
      key={scope}
      settingsHref="/admin/settings"
      navigation={{
        section,
        href: (next) => `/admin/analytics?section=${encodeURIComponent(next)}`,
        onNavigate: (next) => { void navigate({ to: "/admin/analytics", search: { section: next } }); },
      }}
    />
  );
}
