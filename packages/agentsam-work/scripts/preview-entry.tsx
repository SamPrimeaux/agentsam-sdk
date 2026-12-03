import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Menu, X } from "lucide-react";
import { createRoot } from "react-dom/client";
import { WorkProduct } from "../src/frontend/WorkProduct";
import * as appearanceHost from "../../agentsam-workbench/src/shell/appearance.mjs";
import "../src/frontend/theme.css";
import "./preview.css";
import { createPreviewWorkHost } from "./preview-host";

type ThemeRecord = { id: string; themeFamily?: string; cssVars?: Record<string, string> };

function systemTheme(): "light" | "dark" {
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyAppearance(record: ThemeRecord | null) {
  const appearance = appearanceHost.projectStudioShellAppearance(record, { theme: systemTheme() });
  appearanceHost.applyStudioShellAppearance(appearance, document.documentElement);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", appearance.tokens.canvas);
}

async function syncCmsTheme(): Promise<void> {
  const response = await fetch("/api/studio/themes", {
    credentials: "same-origin",
    cache: "no-store",
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error("cms_theme_registry_" + response.status);
  const registry = await response.json();
  const activeId = registry?.activeThemeId ? String(registry.activeThemeId) : "";
  const themes: ThemeRecord[] = Array.isArray(registry?.themes) ? registry.themes : [];
  const active = activeId ? themes.find((theme) => String(theme.id) === activeId) ?? null : null;
  applyAppearance(active);
  window.dispatchEvent(new CustomEvent("agentsam:theme-applied", { detail: active }));
}

function routePath(): string {
  return window.location.pathname === "/" ? "/projects" : window.location.pathname;
}

function WorkPreviewApp() {
  const host = useMemo(() => createPreviewWorkHost(), []);
  const [path, setPath] = useState(routePath);
  const [navOpen, setNavOpen] = useState(false);
  const projectId = path.startsWith("/projects/")
    ? decodeURIComponent(path.slice("/projects/".length).split("/")[0])
    : undefined;

  const navigate = useCallback((next: string) => {
    const url = new URL(next, window.location.origin);
    const nextPath = `${url.pathname}${url.search}${url.hash}`;
    window.history.pushState({}, "", nextPath);
    setPath(url.pathname);
  }, []);

  useEffect(() => {
    if (window.location.pathname === "/") window.history.replaceState({}, "", "/projects");
    const syncRoute = () => setPath(routePath());
    window.addEventListener("popstate", syncRoute);
    return () => window.removeEventListener("popstate", syncRoute);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      try {
        await syncCmsTheme();
      } catch (error) {
        if (!cancelled) console.info("[AgentSam Work preview] CMS theme unavailable; using shared host defaults", error);
      }
    };
    void sync();
    const onFocus = () => void sync();
    const onThemeChanged = () => void sync();
    window.addEventListener("focus", onFocus);
    window.addEventListener("agentsam:theme-registry-changed", onThemeChanged);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("agentsam:theme-registry-changed", onThemeChanged);
    };
  }, []);

  const navigationToggle = projectId ? (
    <button type="button" className="aw-project-topbar__nav" aria-label="Toggle navigation" aria-expanded={navOpen} onClick={() => setNavOpen((open) => !open)}>
      {navOpen ? <X size={18}/> : <Menu size={18}/>}
    </button>
  ) : undefined;

  return (
    <main className="work-preview-app">
      <section className="work-preview-content">
        <WorkProduct
          host={host}
          onNavigate={navigate}
          surface={projectId ? "project-detail" : "projects"}
          projectId={projectId}
          presentation="embedded"
          navigationToggle={navigationToggle}
        />
      </section>
      {navOpen ? (
        <div className="work-preview-nav" role="dialog" aria-label="Work navigation">
          <button type="button" onClick={() => { setNavOpen(false); navigate("/projects"); }}>Projects</button>
          <button type="button" onClick={() => setNavOpen(false)}>Close navigation</button>
          <small>Isolated local preview</small>
        </div>
      ) : null}
    </main>
  );
}

// Paint the same shared host default before React's first frame, then replace
// it with the account's active cms_themes record when the local Worker replies.
applyAppearance(null);

const root = document.getElementById("root");
if (!root) throw new Error("AgentSam Work preview root element is missing");
createRoot(root).render(<WorkPreviewApp />);
