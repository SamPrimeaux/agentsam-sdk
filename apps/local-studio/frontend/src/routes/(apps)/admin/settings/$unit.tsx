import { createFileRoute } from "@tanstack/react-router";
import { LocalStudioSettingsPage } from "@/components/settings/DeferredLocalStudioSettingsPage";
import { normalizeSettingsUnit } from "@/components/settings/localStudioSettingsManifest";

type SettingsSearch = {
  view?: string;
  fixture?: string;
  connected?: string;
  github_app_status?: string;
};

export const Route = createFileRoute("/(apps)/admin/settings/$unit")({
  validateSearch: (search: Record<string, unknown>): SettingsSearch => ({
    view: typeof search.view === "string" ? search.view : undefined,
    fixture: typeof search.fixture === "string" ? search.fixture : undefined,
    connected: typeof search.connected === "string"
      && /^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(search.connected)
      ? search.connected : undefined,
    github_app_status: typeof search.github_app_status === "string"
      && ["verified", "not_installed", "unavailable", "repository_scope_incomplete", "verification_failed"].includes(search.github_app_status)
      ? search.github_app_status : undefined,
  }),
  component: SettingsUnitRoute,
});

function SettingsUnitRoute() {
  const { unit } = Route.useParams();
  const { view, connected, github_app_status } = Route.useSearch();
  return (
    <LocalStudioSettingsPage
      unitId={normalizeSettingsUnit(unit)}
      requestedView={view}
      connectedPluginKey={connected}
      githubAppStatus={github_app_status}
    />
  );
}
