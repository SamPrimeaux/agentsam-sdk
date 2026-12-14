import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SecretInput } from "@/components/ui/input";
import { clearSecrets, readSecrets, writeSecrets } from "@/lib/work/secrets";
import { useWorkStore } from "@/lib/work/store";
import {
  applyActiveStudioTheme,
  getActiveStudioTheme,
  listStudioThemes,
  subscribeToActiveStudioTheme,
  themeManagement,
} from "@/lib/themes/inventory";
import type { SettingsTheme } from "@inneranimalmedia/agentsam-settings/contracts";

type Tab = "appearance" | "credentials";

export function SettingsDialog() {
  const open = useWorkStore((s) => s.settingsOpen);
  const setSettingsOpen = useWorkStore((s) => s.setSettingsOpen);
  const [tab, setTab] = useState<Tab>("appearance");
  const [github, setGithub] = useState("");
  const [cloudflare, setCloudflare] = useState("");
  const [activeTheme, setActiveTheme] = useState<SettingsTheme | null>(() => getActiveStudioTheme());
  const [themes, setThemes] = useState<SettingsTheme[]>([]);
  const [themeLoading, setThemeLoading] = useState(false);
  const [themeError, setThemeError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const secrets = readSecrets();
    setGithub(secrets.githubToken);
    setCloudflare(secrets.cloudflareToken);
    const unsubscribe = subscribeToActiveStudioTheme(setActiveTheme);
    const current = getActiveStudioTheme();
    if (current) setActiveTheme(current);
    setThemeLoading(true);
    void listStudioThemes().then((items) => {
      setThemes(items.filter((item) => item.status !== "archived"));
      setActiveTheme(getActiveStudioTheme() || items.find((item) => item.active) || null);
      setThemeError(null);
    }).catch((error) => {
      console.warn("[Local Studio] Could not load CMS themes", error);
      setThemeError("The account theme registry could not be loaded.");
      void applyActiveStudioTheme().then(setActiveTheme).catch(() => undefined);
    }).finally(() => setThemeLoading(false));
    return unsubscribe;
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={setSettingsOpen}>
      <DialogContent className="w-[min(40rem,calc(100vw-2rem))] max-h-[min(40rem,calc(100dvh-2rem))] overflow-hidden p-0">
        <div className="border-b border-border px-5 py-4">
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>AgentSam appearance follows your account's active CMS theme. Provider credentials are managed separately.</DialogDescription>
          <div className="mt-3 flex gap-1">
            {(["appearance", "credentials"] as Tab[]).map((id) => (
              <Button key={id} type="button" size="sm" variant={tab === id ? "secondary" : "ghost"} className="h-7 rounded-full capitalize" onClick={() => setTab(id)}>
                {id}
              </Button>
            ))}
          </div>
        </div>

        {tab === "appearance" ? (
          <div className="flex max-h-[28rem] flex-col gap-4 overflow-y-auto px-5 py-4">
            <div className="rounded-2xl border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Active CMS theme</p>
                  <p className="mt-2 truncate text-sm font-semibold text-foreground">{activeTheme?.name || (themeLoading ? "Loading themes…" : "No active theme")}</p>
                  {activeTheme && <p className="mt-1 text-xs text-muted-foreground">{activeTheme.themeFamily || activeTheme.category} · {activeTheme.slug}</p>}
                </div>
                <span className="rounded-full border border-border px-2 py-1 text-[11px] text-muted-foreground">cms_themes</span>
              </div>
              <label className="mt-4 flex flex-col gap-1.5 text-xs text-muted-foreground">
                Select account theme
                <select
                  value={activeTheme?.id || ""}
                  disabled={themeLoading || themes.length === 0}
                  onChange={async (event) => {
                    const id = event.currentTarget.value;
                    if (!id || id === activeTheme?.id) return;
                    setThemeLoading(true);
                    setThemeError(null);
                    try {
                      await themeManagement.applyTheme(id);
                      setActiveTheme(getActiveStudioTheme());
                    } catch (error) {
                      setThemeError(error instanceof Error ? error.message : "Could not apply the selected theme.");
                    } finally {
                      setThemeLoading(false);
                    }
                  }}
                  className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">Choose a CMS theme…</option>
                  {themes.map((theme) => <option key={theme.id} value={theme.id}>{theme.name}</option>)}
                </select>
              </label>
              {themeError && <p className="mt-2 text-xs text-destructive">{themeError}</p>}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Theme colors, component surfaces, composer controls, terminal colors, and Monaco syntax styling are sourced from the selected <code>cms_themes</code> record. Local presets and per-device color overrides are intentionally disabled here.
            </p>
          </div>
        ) : (
          <form
            className="flex flex-col gap-3 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              writeSecrets({ githubToken: github.trim(), cloudflareToken: cloudflare.trim() });
              setSettingsOpen(false);
            }}
          >
            <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
              GitHub token
              <SecretInput value={github} onChange={(e) => setGithub(e.target.value)} placeholder="ghp_…" />
            </label>
            <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
              Cloudflare API token
              <SecretInput value={cloudflare} onChange={(e) => setCloudflare(e.target.value)} placeholder="Pages edit permission" />
            </label>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  clearSecrets();
                  setGithub("");
                  setCloudflare("");
                }}
              >
                Clear
              </Button>
              <Button type="submit">Save credentials</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
