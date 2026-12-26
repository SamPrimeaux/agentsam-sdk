import { createFileRoute } from "@tanstack/react-router";
import { AgentSamAnalyticsPage } from "@inneranimalmedia/agentsam-analytics/frontend";
import "@inneranimalmedia/agentsam-analytics/theme.css";

export const Route = createFileRoute("/(apps)/admin/analytics/finance")({
  component: AnalyticsSectionPage,
});

function AnalyticsSectionPage() {
  return <AgentSamAnalyticsPage settingsHref="/admin/settings" initialSection="finance" />;
}
