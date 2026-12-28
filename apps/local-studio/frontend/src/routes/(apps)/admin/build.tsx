import { createFileRoute } from "@tanstack/react-router";
import { BuildPage } from "@/components/build/BuildPage";
import { normalizeBuildSearch } from "../../../../../shared/build-search.mjs";

export const Route = createFileRoute("/(apps)/admin/build")({
  validateSearch: normalizeBuildSearch,
  component: BuildRoute,
});

function BuildRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return <BuildPage search={search} onChange={(next) => { void navigate({ search: next }); }} />;
}
