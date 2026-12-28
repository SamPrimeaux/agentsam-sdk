import { createFileRoute } from "@tanstack/react-router";
import { EcommerceAppView } from "./apps/ecommerce-cms-agentsam";

const safeId = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value) ? value : undefined;
export const Route = createFileRoute("/(apps)/admin/preferences")({
  validateSearch: (search: Record<string, unknown>) => ({ site_id: safeId(search.site_id), site_slug: safeId(search.site_slug) }),
  component: function CommercePage() {
    const search = Route.useSearch();
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(search)) if (value) params.set(key, value);
    return <EcommerceAppView search={{ page: "/admin/preferences" + (params.size ? "?" + params : "") }} />;
  },
});
