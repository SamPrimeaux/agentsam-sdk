import { createFileRoute } from "@tanstack/react-router";
import { StudioAnalyticsPage } from "@/components/analytics/StudioAnalyticsPage";

export const Route = createFileRoute("/(apps)/admin/analytics/security")({
  component: () => <StudioAnalyticsPage section="security" />,
});
