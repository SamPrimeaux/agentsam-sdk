import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { SettingsShell, type SettingsUnitId } from "@inneranimalmedia/agentsam-settings";
import {
  localStudioSettingsManifest,
  normalizeSettingsUnit,
} from "./localStudioSettingsManifest";

const CUSTOMIZE_VIEW_LABELS: Record<string, string> = {
  plugins: "Plugins",
  apps: "Apps",
  companions: "Companions",
  widgets: "Widgets",
  mcps: "MCPs",
  mcp: "MCPs",
  skills: "Skills",
  subagents: "Subagents",
  rules: "Rules",
  commands: "Commands",
  hooks: "Hooks",
};

export function SettingsLayout() {
  const location = useRouterState({ select: (state) => state.location });
  const pathname = location.pathname;
  const search = location.search as Record<string, unknown>;
  const navigate = useNavigate();
  const segments = pathname.split("/").filter(Boolean);
  const activeUnit = normalizeSettingsUnit(
    segments[0] === "admin" && segments[1] === "settings" ? segments[2] : undefined,
  );
  const activeLabel =
    localStudioSettingsManifest.units.find((unit) => unit.id === activeUnit)?.label ?? "Settings";
  const view = typeof search.view === "string" ? search.view.toLowerCase() : "plugins";
  const [pluginKeyOverride, setPluginKeyOverride] = useState(() =>
    typeof search.plugin === "string" ? search.plugin : "",
  );
  useEffect(() => {
    setPluginKeyOverride(typeof search.plugin === "string" ? search.plugin : "");
  }, [search.plugin]);
  useEffect(() => {
    const syncPlugin = () =>
      setPluginKeyOverride(new URLSearchParams(window.location.search).get("plugin") ?? "");
    window.addEventListener("popstate", syncPlugin);
    window.addEventListener("agentsam:settings-breadcrumb-change", syncPlugin);
    return () => {
      window.removeEventListener("popstate", syncPlugin);
      window.removeEventListener("agentsam:settings-breadcrumb-change", syncPlugin);
    };
  }, []);
  const pluginKey = pluginKeyOverride;
  const pluginLabel = pluginKey
    .replace(/[-_.]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

  const breadcrumbs =
    activeUnit === "customize"
      ? pluginKey
        ? [
            {
              label: CUSTOMIZE_VIEW_LABELS[view] ?? "Plugins",
              onClick: () =>
                void navigate({
                  to: "/admin/settings/customize",
                  search: { view },
                } as never),
            },
            { label: pluginLabel || "Plugin" },
          ]
        : [
            {
              label: "Settings",
              onClick: () => void navigate({ to: "/admin/settings/account" } as never),
            },
            {
              label: "Customize",
              onClick: () => void navigate({ to: "/admin/settings/customize" } as never),
            },
            { label: CUSTOMIZE_VIEW_LABELS[view] ?? "Plugins" },
          ]
      : [
          {
            label: "Settings",
            onClick: () => void navigate({ to: "/admin/settings/account" } as never),
          },
          { label: activeLabel },
        ];

  return (
    <SettingsShell
      manifest={localStudioSettingsManifest}
      activeUnit={activeUnit}
      onNavigate={(unit: SettingsUnitId) => {
        void navigate({ to: "/admin/settings/" + unit } as never);
      }}
      breadcrumbs={breadcrumbs}
    >
      <Outlet />
    </SettingsShell>
  );
}
