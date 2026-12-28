import { createFileRoute } from "@tanstack/react-router";
import { normalizeAnalyticsDashboardSection, type AnalyticsDashboardSection } from "@inneranimalmedia/agentsam-analytics/frontend";
import { StudioAnalyticsPage } from "@/components/analytics/StudioAnalyticsPage";

export const Route = createFileRoute("/(apps)/admin/analytics/")({
  validateSearch: (search: Record<string, unknown>): { section?: AnalyticsDashboardSection } => ({
    section: search.section === undefined ? undefined : normalizeAnalyticsDashboardSection(search.section),
  }),
  component: AnalyticsPage,
});

function AnalyticsPage() {
  const { section } = Route.useSearch();
  return <StudioAnalyticsPage section={normalizeAnalyticsDashboardSection(section)} />;
}
