import { Outlet, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(apps)/admin/analytics")({
  component: AnalyticsLayout,
});

function AnalyticsLayout() {
  return <Outlet />;
}
