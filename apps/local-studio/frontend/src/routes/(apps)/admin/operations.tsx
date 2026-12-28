import { createFileRoute, Navigate } from "@tanstack/react-router";
import { normalizeBuildSearch } from "../../../../../shared/build-search.mjs";

/** Historical operation links and OAuth returns now open the same Build workspace. */
export const Route = createFileRoute("/(apps)/admin/operations")({
  validateSearch: (search: Record<string, unknown>) => normalizeBuildSearch({ ...search, view: "operations" }),
  component: OperationsPage,
});

function OperationsPage() {
  return <Navigate to="/admin/build" search={Route.useSearch()} replace />;
}
