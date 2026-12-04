import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowUp, FolderOpen, Menu, MoreHorizontal, Plus, Sparkles, X } from "lucide-react";
import { createRoot } from "react-dom/client";
import type { WorkHost, WorkProject } from "../src/contracts/index";
import { WorkProduct } from "../src/frontend/WorkProduct";
import * as appearanceHost from "../../agentsam-workbench/src/shell/appearance.mjs";
import "../src/frontend/theme.css";
import "./preview.css";
import { createPreviewWorkHost } from "./preview-host";

type ThemeRecord = { id: string; themeFamily?: string; cssVars?: Record<string, string> };
type PreviewRoute = { path: string; search: string };
type PreviewMessage = { role: "user" | "assistant"; text: string };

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

function routeState(): PreviewRoute {
  return {
    path: window.location.pathname === "/" ? "/projects" : window.location.pathname,
    search: window.location.search,
  };
}

function PreviewSessionSurface({
  host,
  chatId,
  projectId,
  onNavigate,
}: {
  host: WorkHost;
  chatId: string;
  projectId?: string;
  onNavigate: (href: string) => void;
}) {
  const [project, setProject] = useState<WorkProject | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [messages, setMessages] = useState<PreviewMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const snapshot = await host.snapshot({ surface: "projects" });
        const candidates = projectId
          ? snapshot.projects.filter((item) => item.id === projectId)
          : snapshot.projects;
        for (const candidate of candidates) {
          const chats = await host.listProjectChats?.(candidate.id) ?? [];
          const match = chats.find((item) => item.id === chatId);
          if (match) {
            if (cancelled) return;
            setProject(candidate);
            setMessages(match.messageCount
              ? [
                  { role: "user", text: match.title },
                  { role: "assistant", text: "I have the project context ready. What would you like to work on next?" },
                ]
              : []);
            return;
          }
        }
        if (!cancelled) {
          setProject(candidates[0] ?? null);
          setMessages([{ role: "assistant", text: "This conversation is no longer available. Return to the project to start another chat." }]);
        }
      } catch {
        if (!cancelled) setMessages([{ role: "assistant", text: "Project details could not be loaded. Return to Projects and try again." }]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [host, chatId, projectId]);

  const send = useCallback(() => {
    const message = draft.trim();
    if (!message) return;
    setMessages((items) => [
      ...items,
      { role: "user", text: message },
      { role: "assistant", text: "Got it. I'll keep this conversation connected to the project." },
    ]);
    setDraft("");
  }, [draft]);

  return (
    <div className="aw-preview-session">
      <header className="aw-preview-session__topbar">
        <button type="button" className="aw-preview-session__back" aria-label="Back to project"
          onClick={() => onNavigate(project ? "/projects/" + encodeURIComponent(project.id) : "/projects")}>
          <ArrowLeft size={20}/>
        </button>
        <button type="button" className="aw-preview-session__project" aria-label="Open project"
          onClick={() => onNavigate(project ? "/projects/" + encodeURIComponent(project.id) : "/projects")}>
          <FolderOpen size={17}/><span>{project?.name || "Project"}</span>
        </button>
        <div className="aw-preview-session__menu">
          <button type="button" className="aw-preview-session__more" aria-label="More project options"
            aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
            <MoreHorizontal size={20}/>
          </button>
          {menuOpen ? (
            <div className="aw-preview-session__menu-popover" role="menu">
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onNavigate(project ? "/projects/" + encodeURIComponent(project.id) : "/projects"); }}>Open project</button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onNavigate(project ? "/projects/" + encodeURIComponent(project.id) + "?tab=files" : "/projects"); }}>View sources</button>
            </div>
          ) : null}
        </div>
      </header>
      <div className="aw-preview-session__body">
        <div className="aw-preview-session__messages">
          {loading ? <div className="aw-preview-session__loading">Opening project session…</div> : (
            <>
              {messages.length ? messages.map((message, index) => (
                <article key={index} className={"aw-preview-message aw-preview-message--" + message.role}>
                  {message.role === "assistant" ? <span className="aw-preview-message__mark"><Sparkles size={16}/></span> : null}
                  <p>{message.text}</p>
                </article>
              )) : (
                <div className="aw-preview-session__empty">
                  <span><FolderOpen size={22}/></span>
                  <strong>Start a conversation</strong>
                  <p>Your chats stay connected to this project's context and sources.</p>
                </div>
              )}
            </>
          )}
        </div>
        <form className="aw-preview-session__composer" onSubmit={(event) => { event.preventDefault(); send(); }}>
          <textarea
            rows={3}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); } }}
            placeholder={"Message " + (project?.name || "this project") + "…"}
            aria-label="Message this project session"
          />
          <footer>
            <button type="button" className="aw-preview-session__attach" aria-label="Open project sources"
              onClick={() => onNavigate(project ? "/projects/" + encodeURIComponent(project.id) + "?tab=files" : "/projects")}>
              <Plus size={19}/>
            </button>
            <span className="aw-preview-session__model">Default</span>
            <button type="submit" className="aw-preview-session__send" disabled={!draft.trim()} aria-label="Send message"><ArrowUp size={18}/></button>
          </footer>
        </form>
      </div>
    </div>
  );
}

function WorkPreviewApp() {
  const host = useMemo(() => createPreviewWorkHost(), []);
  const [route, setRoute] = useState<PreviewRoute>(routeState);
  const [navOpen, setNavOpen] = useState(false);
  const path = route.path;
  const projectId = path.startsWith("/projects/")
    ? decodeURIComponent(path.slice("/projects/".length).split("/")[0])
    : undefined;
  const chatId = path.startsWith("/chats/")
    ? decodeURIComponent(path.slice("/chats/".length).split("/")[0])
    : undefined;
  const chatProjectId = useMemo(() => new URLSearchParams(route.search).get("project") || undefined, [route.search]);

  const navigate = useCallback((next: string) => {
    const url = new URL(next, window.location.origin);
    const nextRoute = { path: url.pathname, search: url.search };
    window.history.pushState({}, "", nextRoute.path + nextRoute.search + url.hash);
    setRoute(nextRoute);
  }, []);

  useEffect(() => {
    if (window.location.pathname === "/") window.history.replaceState({}, "", "/projects");
    const syncRoute = () => setRoute(routeState());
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
    <main className="work-preview-app aw-preview-app">
      <section className="work-preview-content">
        {chatId ? (
          <PreviewSessionSurface host={host} chatId={chatId} projectId={chatProjectId} onNavigate={navigate}/>
        ) : (
          <WorkProduct
            host={host}
            onNavigate={navigate}
            surface={projectId ? "project-detail" : "projects"}
            projectId={projectId}
            presentation="embedded"
            navigationToggle={navigationToggle}
          />
        )}
      </section>
      {navOpen ? (
        <div className="work-preview-nav" role="dialog" aria-label="Work navigation">
          <button type="button" onClick={() => { setNavOpen(false); navigate("/projects"); }}>Projects</button>
          <button type="button" onClick={() => setNavOpen(false)}>Close navigation</button>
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
