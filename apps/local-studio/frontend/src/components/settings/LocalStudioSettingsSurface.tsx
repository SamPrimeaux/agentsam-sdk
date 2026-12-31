import { useEffect, useState, type ComponentProps } from "react";
import { loadSettingsPageModule } from "@/lib/settings-page-loader.js";
import { normalizeSettingsUnit, normalizeSettingsView } from "./localStudioSettingsManifest";
import { settingsPaneLabel } from "./settingsPaneLabel";

type SettingsPage = typeof import("./LocalStudioSettingsPage").LocalStudioSettingsPage;
type Props = ComponentProps<SettingsPage>;

/** Load settings only when a settings surface is opened. */
export function LocalStudioSettingsSurface(props: Props) {
  const [Page, setPage] = useState<SettingsPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    loadSettingsPageModule(() => import("./LocalStudioSettingsPage"))
      .then(module => { if (active) setPage(() => module.LocalStudioSettingsPage); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [attempt]);
  const unitId = normalizeSettingsUnit(props.unitId);
  const requestedView = normalizeSettingsView(props.unitId, props.requestedView);
  const title = settingsPaneLabel(unitId, requestedView);
  if (Page) return <Page {...props} unitId={unitId} requestedView={requestedView}
    initialPluginKey={props.initialPluginKey || (props.unitId === "git-prs" ? "github" : undefined)} />;
  return <main className="flex min-h-[300px] items-center justify-center px-6 py-10" role={failed ? "alert" : "status"}>
    <section className="w-full max-w-md rounded-2xl border border-border bg-card p-6">
      <h1 className="text-lg font-semibold text-foreground">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{failed ? "This settings section could not be loaded. No preferences were changed." : "Loading settings…"}</p>
      {failed ? <button type="button" className="mt-4 rounded-lg border border-border px-3 py-2 text-sm" onClick={() => setAttempt(n => n + 1)}>Try again</button>
        : <div aria-hidden="true" className="mt-5 h-1 overflow-hidden rounded-full bg-muted"><div className="h-full w-1/3 animate-pulse rounded-full bg-primary"/></div>}
    </section>
  </main>;
}
