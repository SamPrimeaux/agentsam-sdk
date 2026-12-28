import { createFileRoute } from "@tanstack/react-router";
import { StudioAnalyticsPage } from "@/components/analytics/StudioAnalyticsPage";

export const Route = createFileRoute("/(apps)/admin/analytics/overview")({
  component: () => <StudioAnalyticsPage section="overview" />,
});
