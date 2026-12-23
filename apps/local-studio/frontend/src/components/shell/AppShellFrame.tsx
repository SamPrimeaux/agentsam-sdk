import { useEffect, useState } from "react";
import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { Toaster } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CommandPalette } from "@/components/workbench/command-palette";
import { ConnectionFixHost } from "@/components/workbench/connection-fix-modal";
import { NavRail } from "@/components/shell/nav-rail";
import { OfflineBanner } from "@/components/shell/offline-banner";
import { LocalStudioRuntimeField } from "@/components/runtime/LocalStudioRuntimeField";
import { CliDrawer } from "@/components/shell/cli-drawer";
import { registerOfflineShell } from "@/lib/offline/register-sw";
import { startOfflineSync } from "@/lib/offline/sync";
import { captureInstallPrompt } from "@/lib/offline/install";
import { startNotificationInboxSync } from "@/lib/notifications/inbox-sync";
import { useOnline } from "@/hooks/use-online";
import { cn } from "@/lib/utils";
import { useWorkStore } from "@/lib/work/store";
import { applyActiveStudioTheme, subscribeToActiveStudioTheme } from "@/lib/themes/inventory";
import { Nav } from "@inneranimalmedia/agentsam-nav";
import "./app-shell.css";

/**
 * Canonical Local Studio dashboard/workbench shell.
 *
 * This is the Local Studio adaptation seam for the production
 * inneranimalmedia AppShellFrame. Keep app-specific routing/state here and
 * move reusable panes into @inneranimalmedia/agentsam-workbench.
 */
export function AppShellFrame() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const isProjectDetailRoute = /^\/(?:admin\/)?projects\/[^/]+\/?$/.test(pathname);
  const online = useOnline();
  const flushOfflineQueue = useWorkStore((s) => s.flushOfflineQueue);
  const hydrated = useWorkStore((s) => s.hydrated);
  const [shellMode, setShellMode] = useState<"dark" | "light">(() =>
    typeof document !== "undefined" && document.documentElement.dataset.theme === "light" ? "light" : "dark",
  );

  useEffect(() => {
    void useWorkStore.persist.rehydrate();
    const unsub = useWorkStore.persist.onFinishHydration(() => {
      useWorkStore.getState().setHydrated(true);
    });
    if (useWorkStore.persist.hasHydrated()) useWorkStore.getState().setHydrated(true);

    // cms_themes is the only appearance authority for the Local Studio shell.
    // Subscribe before fetching so an active theme change cannot race startup.
    const unsubscribeTheme = subscribeToActiveStudioTheme((theme) => {
      setShellMode(theme.isDark === false || theme.themeFamily?.toLowerCase() === "light" ? "light" : "dark");
    });
    void applyActiveStudioTheme().catch((error) => {
      console.warn("[Local Studio] Could not load the active CMS theme", error);
    });
    registerOfflineShell();
    startOfflineSync();
    captureInstallPrompt();
    startNotificationInboxSync();
    return () => {
      unsub();
      unsubscribeTheme();
    };
  }, []);

  useEffect(() => {
    if (online) void flushOfflineQueue();
  }, [online, flushOfflineQueue]);

  useEffect(() => {
    function onNav(event: Event) {
      const detail = (event as CustomEvent<{ to: string; params?: Record<string, string> }>).detail;
      if (!detail?.to) return;
      // TanStack expects search parameters separately from the route pathname.
      const [to, query] = detail.to.split("?", 2);
      const search = query ? Object.fromEntries(new URLSearchParams(query)) : undefined;
      void navigate({ to, params: detail.params, ...(search ? { search } : {}) } as never);
    }
    window.addEventListener("agentsam:navigate", onNav);
    return () => window.removeEventListener("agentsam:navigate", onNav);
  }, [navigate]);

  useEffect(() => {
    function onOpenSideTab(event: Event) {
      const detail = (event as CustomEvent<{ kind?: string; title?: string }>).detail;
      const kind = detail?.kind;
      if (!kind) return;
      const { openSideTab, setSideOpen } = useWorkStore.getState();
      openSideTab(kind as never, { ephemeral: false, title: detail.title });
      setSideOpen(true);
    }
    window.addEventListener("agentsam:open-side-tab", onOpenSideTab);
    return () => window.removeEventListener("agentsam:open-side-tab", onOpenSideTab);
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const meta = event.metaKey || event.ctrlKey;
      // New Chat (mod+n) is the shared `chat.new` command: see NativeCommandBridge.
      if (meta && event.key === "`") {
        event.preventDefault();
        useWorkStore.getState().toggleTerminal();
      }
      // Standard IDE shortcut: toggle the integrated CLI without switching
      // away from Monaco or requiring a project to be selected first.
      if (meta && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "j") {
        event.preventDefault();
        useWorkStore.getState().toggleTerminal();
      }
      if (meta && event.key.toLowerCase() === "b") {
        event.preventDefault();
        void navigate({ to: "/admin/chats" });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  // Legacy settingsOpen → real Settings product (no jank dialog).
  const settingsOpen = useWorkStore((s) => s.settingsOpen);
  const setSettingsOpen = useWorkStore((s) => s.setSettingsOpen);
  useEffect(() => {
    if (!settingsOpen) return;
    setSettingsOpen(false);
    void navigate({ to: "/admin/settings/general" as never });
  }, [settingsOpen, setSettingsOpen, navigate]);

  return (
    <TooltipProvider>
      <Nav.Provider defaultOpen={false} mobileBreakpoint={768} resizable>
        <div className="flex h-dvh overflow-hidden bg-background text-foreground" data-agentsam-app-shell="local-studio" data-qa-region="application-shell">
          <NavRail />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {!isProjectDetailRoute ? (
              <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-3" data-qa-region="global-header">
                <Nav.Trigger />
              </header>
            ) : null}
            <OfflineBanner />
            <main className="relative min-h-0 flex-1 overflow-hidden" data-qa-region="main-workspace">
              <div className="relative z-10 h-full min-h-0">
                <Outlet />
              </div>
              <LocalStudioRuntimeField blocking={!hydrated} />
            </main>
          </div>
          <CliDrawer />
          <CommandPalette />
          <ConnectionFixHost />
          <Toaster
            theme={shellMode}
            position="bottom-center"
            toastOptions={{
              className: cn("border-border bg-card text-foreground"),
            }}
          />
        </div>
      </Nav.Provider>
    </TooltipProvider>
  );
}
