import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { SettingsShell, type SettingsUnitId } from "@inneranimalmedia/agentsam-settings";
import {
  localStudioSettingsManifest,
  normalizeSettingsUnit,
} from "./localStudioSettingsManifest";

export function SettingsLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  const segments = pathname.split("/").filter(Boolean);
  const activeUnit = normalizeSettingsUnit(
    segments[0] === "admin" && segments[1] === "settings" ? segments[2] : undefined,
  );

  return (
    <SettingsShell
      manifest={localStudioSettingsManifest}
      activeUnit={activeUnit}
      onNavigate={(unit: SettingsUnitId) => {
        // Clicking the active unit from one of its deeper pages returns to its root.
        if (unit === activeUnit && segments.length <= 3) return;
        void navigate({
          to: "/admin/settings/$unit",
          params: { unit },
          // A view (and any OAuth return status) belongs to its original unit.
          search: {},
        });
      }}
    >
      <Outlet />
    </SettingsShell>
  );
}
