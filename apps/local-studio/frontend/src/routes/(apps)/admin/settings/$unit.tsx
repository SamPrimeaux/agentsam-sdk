import { createFileRoute, redirect } from "@tanstack/react-router";
import { normalizeSettingsUnit } from "@/components/settings/localStudioSettingsManifest";
import { LocalStudioSettingsSurface } from "@/components/settings/LocalStudioSettingsSurface";

type SettingsSearch = {
  view?: string;
  fixture?: string;
  connected?: string;
  plugin?: string;
  page?: string;
  github_app_status?: string;
  code?: string;
};

export const Route = createFileRoute("/(apps)/admin/settings/$unit")({
  validateSearch: (search: Record<string, unknown>): SettingsSearch => ({
    view: typeof search.view === "string" ? search.view : undefined,
    fixture: typeof search.fixture === "string" ? search.fixture : undefined,
    connected: typeof search.connected === "string"
      && /^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(search.connected)
      ? search.connected : undefined,
    plugin: typeof search.plugin === "string" && /^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(search.plugin) ? search.plugin : undefined,
    page: search.page === "settings" ? "settings" : undefined,
    github_app_status: typeof search.github_app_status === "string"
      && ["verified", "not_installed", "unavailable", "repository_scope_incomplete", "verification_failed", "installation_return"].includes(search.github_app_status)
      ? search.github_app_status : undefined,
    // Router search parsing turns digits into a number; leading zeros survive as a string.
    code: /^\d{8}$/.test(String(search.code ?? "").padStart(8, "0")) && search.code !== undefined
      ? String(search.code).padStart(8, "0") : undefined,
  }),
  beforeLoad: ({ params }) => {
    if (params.unit === "git-prs") throw redirect({
      to: "/admin/settings/$unit",
      params: { unit: "customize" },
      search: { view: "plugins", plugin: "github" },
      replace: true,
    });
  },
  component: SettingsUnitRoute,
});

function SettingsUnitRoute() {
  const { unit } = Route.useParams();
  const { view, connected, plugin, github_app_status, code } = Route.useSearch();
  return <LocalStudioSettingsSurface
    unitId={normalizeSettingsUnit(unit)}
    requestedView={view}
    connectedPluginKey={connected}
    initialPluginKey={plugin}
    githubAppStatus={github_app_status}
    connectionCode={code}
  />;
}
