import { normalizeSettingsView, settingsUnitDefinition } from "./localStudioSettingsManifest";

/** Display name for a settings pane, read from the manifest so labels never drift from Settings. */
export function settingsPaneLabel(unitId: string, viewId?: string): string {
  const unit = settingsUnitDefinition(unitId);
  const canonicalView = normalizeSettingsView(unitId, viewId);
  const view = unit?.views?.find((candidate) => candidate.id === canonicalView);
  return view?.label ?? unit?.label ?? "Settings";
}
