import { createFileRoute } from "@tanstack/react-router";
import { EcommerceAppView } from "../apps/ecommerce-cms-agentsam";

export const Route = createFileRoute("/(apps)/admin/analytics/security")({
  validateSearch: (search: Record<string, unknown>) => ({
    range: typeof search.range === "string" && ["24h", "7d", "30d", "90d", "YTD", "All"].includes(search.range) ? search.range : undefined,
  }),
  component: function CommerceAnalytics() {
    const { range } = Route.useSearch();
    return <EcommerceAppView search={{ page: "/admin/analytics/security" + (range ? "?range=" + range : "") }} />;
  },
});
