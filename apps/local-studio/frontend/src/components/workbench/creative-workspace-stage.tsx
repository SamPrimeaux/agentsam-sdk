import { localTemplateDraftEnabled, saveTemplateDraft } from '@/lib/work/template-draft-workspace';
import { WorkspaceOpeningField } from "@/components/runtime/LocalStudioRuntimeField";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Check, LoaderCircle, Maximize2, MessageSquare, RefreshCw } from "lucide-react";
import type { SideTab } from "@inneranimalmedia/agentsam-local-shared";
import { useNav } from "@inneranimalmedia/agentsam-nav";
import {
  makeId,
  reidentifyCreativeData,
  getCreativeKind,
  isCreativeType,
  type CreativeArtifact,
  type CreativeType,
} from "@inneranimalmedia/agentsam-design-canvas/core";
import { AnnotationToggle } from "../../../agentsam/AnnotationHelper";
import { useWorkStore } from "@/lib/work/store";
import { workflowCreationSkill } from "@/lib/work/creation-skill";

const API = "/api/work/canvases";
const LazyDesignCanvasApp = lazy(() => import("@inneranimalmedia/agentsam-design-canvas/app").then((module) => ({ default: module.DesignCanvasApp })));
const LazyCanvasEntryStage = lazy(() => import("./canvas-entry-stage").then((module) => ({ default: module.CanvasEntryStage })));
const CREATIVE_SCHEMA = "agentsam.creative-workspace.v1";
type CanvasSummary = { id: string; contentHash: string; name: string; revision: number };
type CanvasRecord = { etag: string; serialized: string; serverSerialized: string };
type CanvasResponse = { ok: boolean; canvas?: CanvasSummary; document?: CreativeCanvasDocument; error?: string };
type CreativeCanvasDocument = {
  version: 1;
  name: string;
  host: string;
  brief: string;
  artboards: Array<{
    id: string; name: string; x: number; y: number; width: number; height: number;
    background: string; nodes: Array<Record<string, unknown>>;
  }>;
  tokens: Record<string, unknown>;
  components: Array<unknown>;
  assets: Array<unknown>;
  dataRequirements: Array<unknown>;
  provenance: Record<string, unknown>;
  creativeWorkspace?: { schema: string; artifact: CreativeArtifact };
};
type LoadResponse = { ok: boolean; canvases?: CanvasSummary[]; error?: string };

function canvasRevisionTag(payload: CanvasResponse, response: Response): string {
  const contentHash = payload.canvas?.contentHash;
  if (typeof contentHash === "string" && contentHash.trim()) return `"${contentHash}"`;
  return response.headers.get("etag") || "";
}

function canvasNode(object: Record<string, unknown>, fallbackId: string) {
  const type = object.type === "text" ? "text" : object.type === "image" ? "image" : "frame";
  const style: Record<string, string | number> = {};
  if (typeof object.fill === "string" && object.fill !== "transparent") style.backgroundColor = object.fill;
  if (typeof object.color === "string") style.color = object.color;
  if (typeof object.fontFamily === "string") style.fontFamily = object.fontFamily;
  if (typeof object.fontSize === "number") style.fontSize = object.fontSize;
  if (typeof object.weight === "number") style.fontWeight = object.weight;
  if (typeof object.align === "string") style.textAlign = object.align;
  if (typeof object.radius === "number") style.borderRadius = object.radius;
  if (typeof object.borderColor === "string") style.borderColor = object.borderColor;
  if (typeof object.borderWidth === "number") style.borderWidth = object.borderWidth;
  if (typeof object.borderStyle === "string") style.borderStyle = object.borderStyle;
  if (typeof object.opacity === "number") style.opacity = object.opacity;
  const node: Record<string, unknown> = {
    id: typeof object.id === "string" ? object.id : fallbackId,
    type,
    name: typeof object.name === "string" && object.name ? object.name : "Object",
    x: typeof object.x === "number" ? object.x : 0,
    y: typeof object.y === "number" ? object.y : 0,
    width: Math.max(1, typeof object.w === "number" ? object.w : 120),
    height: Math.max(1, typeof object.h === "number" ? object.h : 48),
    style,
  };
  if (typeof object.text === "string") node.text = object.text;
  if (typeof object.src === "string" && (/^https:\/\//i.test(object.src) || /^\/(?!\/)/.test(object.src))) node.src = object.src;
  return node;
}

function previewBoards(artifact: CreativeArtifact) {
  if (artifact.type === "slides") {
    const data = artifact.data as { slides: Array<{ id: string; name: string; background: string; objects: Array<Record<string, unknown>> }> };
    return data.slides.slice(0, 64).map((slide, index) => ({
      id: slide.id, name: slide.name, x: 0, y: index * 720, width: 1200, height: 675,
      background: slide.background, nodes: slide.objects.map((object, i) => canvasNode(object, "slide-object-" + index + "-" + i)),
    }));
  }
  if (artifact.type === "design" || artifact.type === "whiteboard") {
    const data = artifact.data as { artboards: Array<{ id: string; name: string; width: number; height: number; background: string; objects: Array<Record<string, unknown>> }> };
    return data.artboards.slice(0, 64).map((board) => ({
      id: board.id, name: board.name, x: 0, y: 0, width: board.width, height: board.height,
      background: board.background, nodes: board.objects.map((object, i) => canvasNode(object, board.id + "-object-" + i)),
    }));
  }
  if (artifact.type === "system") {
    const data = artifact.data as { colors?: Array<{ id: string; name: string; value: string }>; typography?: Array<{ id: string; role: string; family: string; size: number }> };
    const nodes: Array<Record<string, unknown>> = [{
      id: "system-title", type: "text", name: "Design System", x: 54, y: 42, width: 900, height: 68,
      text: artifact.name, style: { color: "#20252d", fontSize: 42, fontWeight: 650 },
    }];
    (data.colors || []).slice(0, 12).forEach((token, index) => {
      nodes.push({ id: "system-color-" + index, type: "frame", name: token.name, x: 56 + (index % 6) * 180, y: 150 + Math.floor(index / 6) * 150, width: 132, height: 92, style: { backgroundColor: token.value, borderRadius: 8 } });
    });
    (data.typography || []).slice(0, 4).forEach((token, index) => {
      nodes.push({ id: "system-type-" + index, type: "text", name: token.role, x: 56, y: 490 + index * 34, width: 1000, height: 30, text: token.role + " · " + token.family + " · " + token.size, style: { color: "#20252d", fontSize: 17 } });
    });
    return [{ id: "system-preview", name: "Overview", x: 0, y: 0, width: 1200, height: 675, background: "#ffffff", nodes }];
  }
  return [{
    id: "build-preview", name: "AgentSam build", x: 0, y: 0, width: 1200, height: 675, background: "#f6f7f8",
    nodes: [{ id: "build-title", type: "text", name: "Create in Code", x: 70, y: 70, width: 1000, height: 100, text: "AgentSam · CLI workflow", style: { color: "#20252d", fontSize: 42, fontWeight: 650 } }],
  }];
}

function toCanvasDocument(artifact: CreativeArtifact, project?: { id: string; name: string } | null): CreativeCanvasDocument {
  return {
    version: 1,
    name: artifact.name,
    host: artifact.type,
    brief: "Native editable AgentSam Creative Workspace document.",
    artboards: previewBoards(artifact),
    tokens: {},
    components: [],
    assets: [],
    dataRequirements: [],
    provenance: {
      appId: "agentsam-design-canvas",
      schema: CREATIVE_SCHEMA,
      projectId: project?.id || null,
      projectName: project?.name || null,
      workspace: artifact.type,
    },
    creativeWorkspace: { schema: CREATIVE_SCHEMA, artifact },
  };
}

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok || (body && typeof body === "object" && "ok" in body && body.ok === false)) {
    throw new Error(body?.error || "creative_workspace_request_failed_" + response.status);
  }
  return body;
}

function isCreativeArtifact(value: unknown): value is CreativeArtifact {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<CreativeArtifact>;
  return typeof item.id === "string" && item.id.startsWith("canvas_") &&
    isCreativeType(item.type) &&
    typeof item.name === "string" && !!item.data && typeof item.data === "object";
}

type CreativeWorkspaceStageProps = {
  tab: SideTab;
  chatVisible?: boolean;
  onToggleChat?: () => void;
  showStageChatToggle?: boolean;
  onShowChat?: () => void;
};

export function CreativeWorkspaceStage({ tab, ...presentation }: CreativeWorkspaceStageProps) {
  const params = new URL(tab.url || "/canvas", window.location.origin).searchParams;
  const host = params.get("host");
  const creativeHost = isCreativeType(host) ? host : null;
  if (params.has("site_id") || (host && !creativeHost)) {
    return <Suspense fallback={<div className="flex h-full min-h-0 items-center justify-center text-xs text-muted-foreground">Loading canvas…</div>}><LazyCanvasEntryStage tab={tab}/></Suspense>;
  }
  if (creativeHost && getCreativeKind(creativeHost).launch === "work-ide") {
    return <CreativeCodeHandoffStage tab={tab}/>;
  }
  return <CreativeDocumentStage tab={tab} {...presentation}/>;
}

/** Code is a Work IDE handoff, never a Creative Workspace canvas editor. */
function CreativeCodeHandoffStage({ tab }: { tab: SideTab }) {
  const started = useRef(false);
  const [handoffError, setHandoffError] = useState("");

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    try {
      const store = useWorkStore.getState();
      const project = store.projects.find((item) => item.id === store.activeProjectId && item.kind === "filesystem");
      store.setActiveCodeProject(project?.id || null);
      const chatId = store.createCodeSession();
      store.renameChat(chatId, "New code session");
      const annotation = {
        id: crypto.randomUUID(),
        label: "PrimeTech",
        page: "PrimeTech",
        tag: "creative-code-handoff",
        text: [
          "The user selected Code from PrimeTech. Continue in the single AgentSam Work IDE; do not create a code canvas.",
          project
            ? "Use the selected filesystem-backed project \"" + project.name + "\" at " + (project.workspaceRoot || "its connected filesystem root") + "."
            : "No filesystem-backed project is selected. Ask which existing repository to connect before making code changes.",
        ].join("\n\n"),
      };
      store.setPendingAnnotations(chatId, items => [...items.filter(item => item.tag !== "creative-code-handoff"), annotation].slice(-8));
      store.setWorkSurface("chat");
      window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/agentsam" } }));
    } catch (error) {
      setHandoffError(error instanceof Error ? error.message : "Code workspace could not be opened.");
    }
  }, [tab.id]);

  if (handoffError) return <div className="flex h-full items-center justify-center p-6 text-sm text-destructive">{handoffError}</div>;
  return <WorkspaceOpeningField label="Opening Code workspace"/>;
}

function CreativeDocumentStage({ tab, chatVisible, onToggleChat, showStageChatToggle = false, onShowChat }: CreativeWorkspaceStageProps) {
  const { data: navData } = useNav();
  const setTabUrl = useWorkStore((state) => state.setTabUrl);
  const outputsOpen = useWorkStore((state) => state.sideTabs.find((item) => item.id === state.activeSideTabId)?.kind === "files");
  const project = useWorkStore((state) => {
    const parent = state.chats.find((chat) => chat.id === tab.parentChatId);
    const projectId = parent?.projectId || state.activeProjectId;
    return state.projects.find((item) => item.id === projectId) || state.projects[0] || null;
  });
  const [ready, setReady] = useState(false);
  const [loadingError, setLoadingError] = useState("");
  const [legacyCanvas, setLegacyCanvas] = useState(false);
  const [localFallback, setLocalFallback] = useState(false);
  const [initialArtifacts, setInitialArtifacts] = useState<CreativeArtifact[]>([]);
  const [initialWorkspace, setInitialWorkspace] = useState<CreativeType | undefined>();
  const [initialName, setInitialName] = useState<string | undefined>();
  const [initialTemplateId, setInitialTemplateId] = useState<string | undefined>();
  const [initialTemplateEditId, setInitialTemplateEditId] = useState<string | undefined>();
  const [initialActiveId, setInitialActiveId] = useState<string | undefined>();
  const [initialRoute, setInitialRoute] = useState<"gallery" | "references" | "workflows" | "automations" | "templates">("gallery");
  const [workflowPreview, setWorkflowPreview] = useState(false);
  const [workflowPreviewEmpty, setWorkflowPreviewEmpty] = useState(false);
  const [initialReferenceBoardId, setInitialReferenceBoardId] = useState<string | undefined>();
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [documentActionMessage, setDocumentActionMessage] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const records = useRef(new Map<string, CanvasRecord>());
  const pending = useRef<CreativeArtifact[] | null>(null);
  const saveTimer = useRef<number | null>(null);
  const saving = useRef(false);
  const failed = useRef(false);
  const observed = useRef(false);
  const flushRef = useRef<() => Promise<void>>(async () => {});
  const urlPinned = useRef(false);

  useEffect(() => {
    let live = true;

    const hydrateCollection = async (requestedId: string) => {
      try {
        const list = await readJson<LoadResponse>(await fetch(API + "?workspace=creative", { credentials: "same-origin" }));
        const summaries = (list.canvases || []).filter((item) =>
          item.id !== requestedId && !records.current.has(item.id));
        const loaded: CreativeArtifact[] = [];

        for (let offset = 0; offset < summaries.length; offset += 8) {
          const batch = await Promise.all(summaries.slice(offset, offset + 8).map(async (summary) => {
            try {
              const response = await fetch(API + "/" + encodeURIComponent(summary.id), { credentials: "same-origin" });
              const payload = await readJson<CanvasResponse>(response);
              const artifact = payload.document?.creativeWorkspace?.schema === CREATIVE_SCHEMA
                ? payload.document.creativeWorkspace.artifact : null;
              if (!isCreativeArtifact(artifact) || records.current.has(artifact.id)) return null;
              const etag = canvasRevisionTag(payload, response);
              records.current.set(artifact.id, { etag, serialized: JSON.stringify(artifact), serverSerialized: JSON.stringify(artifact) });
              return artifact;
            } catch {
              return null;
            }
          }));
          loaded.push(...batch.filter((item): item is CreativeArtifact => !!item));
        }

        if (!live || !loaded.length) return;
        setInitialArtifacts((current) => {
          const merged = new Map(current.map((artifact) => [artifact.id, artifact]));
          for (const artifact of loaded) if (!merged.has(artifact.id)) merged.set(artifact.id, artifact);
          return [...merged.values()];
        });
      } catch (error) {
        if (!live) return;
        const message = error instanceof Error ? error.message : "creative_workspace_collection_unavailable";
        // The studio is already mounted. A saved-library failure is a non-blocking
        // collection warning, never a reason to hold the canvas behind a boot screen.
        if (import.meta.env.DEV && message.includes("_404")) {
          setLocalFallback(true);
          return;
        }
        setDocumentActionMessage("Saved canvases could not be loaded: " + message);
      }
    };

    const load = async () => {
      setReady(false);
      setLoadingError("");
      setDocumentActionMessage("");
      setLegacyCanvas(false);
      setLocalFallback(false);
      setInitialArtifacts([]);
      setInitialActiveId(undefined);
      setInitialWorkspace(undefined);
      setInitialName(undefined);
      records.current.clear();
      observed.current = false;
      failed.current = false;

      try {
        const params = new URL(tab.url || "/canvas", window.location.origin).searchParams;
        const browserParams = new URLSearchParams(window.location.search);
        const workflowPreviewParam = params.get("workflowPreview") ?? browserParams.get("workflowPreview");
        const requestedId = params.get("canvas") || "";
        const hostParam = params.get("host") || "";
        const view = workflowPreviewParam ? "workflows" : params.get("view");
        const requestedTemplate = params.get("template") || "";
        const requestedTemplateEdit = params.get("editTemplate") || "";
        const host = isCreativeType(hostParam) && getCreativeKind(hostParam).launch === "creative-workspace"
          ? hostParam : undefined;

        setInitialTemplateId(requestedTemplate && requestedTemplate !== "brand-guidelines" ? requestedTemplate : undefined);
        setInitialTemplateEditId(requestedTemplateEdit || undefined);
        setInitialRoute(view === "workflows" || view === "automations" || view === "templates" ? view : params.get("library") === "sources" ? "references" : "gallery");
        setWorkflowPreview(Boolean(import.meta.env.DEV && workflowPreviewParam));
        setWorkflowPreviewEmpty(workflowPreviewParam === "empty");
        setInitialReferenceBoardId(params.get("artboard") || undefined);
        setInitialWorkspace(!requestedId ? host : undefined);
        setInitialName(host === "slides" && requestedTemplate === "brand-guidelines" ? "Brand Guidelines" : undefined);
        urlPinned.current = Boolean(requestedId) || params.get("workspace") === "creative" || Boolean(workflowPreviewParam);

        if (!requestedId) {
          // Gallery, templates, workflows and new-document launches do not need
          // every saved canvas fetched before the editor can mount.
          setReady(true);
          void hydrateCollection("");
          return;
        }

        // A deep-linked document needs only its own record before the editor opens.
        const response = await fetch(API + "/" + encodeURIComponent(requestedId), { credentials: "same-origin" });
        const payload = await readJson<CanvasResponse>(response);
        const artifact = payload.document?.creativeWorkspace?.schema === CREATIVE_SCHEMA
          ? payload.document.creativeWorkspace.artifact : null;

        if (!isCreativeArtifact(artifact)) {
          if (payload.document) {
            setLegacyCanvas(true);
            setReady(true);
            void hydrateCollection(requestedId);
            return;
          }
          throw new Error(payload.error || "The requested canvas could not be loaded.");
        }

        const etag = canvasRevisionTag(payload, response);
        records.current.set(artifact.id, { etag, serialized: JSON.stringify(artifact), serverSerialized: JSON.stringify(artifact) });
        setInitialArtifacts([artifact]);
        setInitialActiveId(requestedId);
        setReady(true);
        urlPinned.current = true;
        void hydrateCollection(requestedId);
      } catch (error) {
        if (!live) return;
        const message = error instanceof Error ? error.message : "creative_workspace_load_failed";
        // Vite's local preview does not mount the Cloudflare Work Service router.
        // Keep its existing local fallback; hosted production uses account-owned Work Canvas.
        if (import.meta.env.DEV && message.includes("_404")) {
          const params = new URL(tab.url || "/canvas", window.location.origin).searchParams;
          const hostParam = params.get("host") || "";
          const host = isCreativeType(hostParam) && getCreativeKind(hostParam).launch === "creative-workspace"
            ? hostParam : undefined;
          setLocalFallback(true);
          setInitialWorkspace(!params.get("canvas") ? host : undefined);
          const requestedTemplate = params.get("template") || "";
        const requestedTemplateEdit = params.get("editTemplate") || "";
          setInitialTemplateId(requestedTemplate && requestedTemplate !== "brand-guidelines" ? requestedTemplate : undefined);
        setInitialTemplateEditId(requestedTemplateEdit || undefined);
          setInitialName(host === "slides" && requestedTemplate === "brand-guidelines" ? "Brand Guidelines" : undefined);
          setInitialActiveId(params.get("canvas") || undefined);
          setReady(true);
          return;
        }
        setLoadingError(message);
      }
    };

    void load();
    return () => { live = false; };
  }, [tab.id, tab.launchKey, loadAttempt]);

  const persistArtifacts = useCallback(async (items: CreativeArtifact[]) => {
    const ids = new Set(items.map((item) => item.id));
    for (const artifact of items) {
      const serialized = JSON.stringify(artifact);
      const previous = records.current.get(artifact.id);
      if (previous?.serialized === serialized) continue;
      const document = toCanvasDocument(artifact, project ? { id: project.id, name: project.name } : null);
      if (previous) {
        const url = API + "/" + encodeURIComponent(artifact.id);
        const put = (etag: string) => fetch(url, {
          method: "PUT", credentials: "same-origin",
          headers: { "content-type": "application/json", "if-match": etag },
          body: JSON.stringify({ document }),
        });
        let result = await put(previous.etag);
        let payload: CanvasResponse;
        if (result.status === 409 || result.status === 412) {
          const latest = await fetch(url, { credentials: "same-origin" });
          const remote = await readJson<CanvasResponse>(latest);
          const remoteSerialized = JSON.stringify(remote.document?.creativeWorkspace?.artifact);
          if (remoteSerialized === serialized) { result = latest; payload = remote; }
          else if (remoteSerialized === previous.serverSerialized) {
            // Only metadata/ETag changed. Retry once with the fresh revision;
            // never overwrite a different remote artifact.
            const fresh = canvasRevisionTag(remote, latest);
            if (!fresh) throw new Error("canvas_revision_missing");
            result = await put(fresh);
            payload = await readJson<CanvasResponse>(result);
          } else throw new Error("revision_conflict");
        } else payload = await readJson<CanvasResponse>(result);
        const etag = canvasRevisionTag(payload, result);
        if (!etag) throw new Error("canvas_revision_missing");
        records.current.set(artifact.id, { etag, serialized, serverSerialized: JSON.stringify(payload.document?.creativeWorkspace?.artifact ?? artifact) });
      } else {
        const response = await fetch(API, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: artifact.id, document }),
        });
        const payload = await readJson<CanvasResponse>(response);
        if (response.status === 200 && JSON.stringify(payload.document?.creativeWorkspace?.artifact) !== serialized) {
          throw new Error("revision_conflict");
        }
        const etag = canvasRevisionTag(payload, response);
        if (!etag) throw new Error("canvas_revision_missing");
        records.current.set(artifact.id, { etag, serialized, serverSerialized: JSON.stringify(payload.document?.creativeWorkspace?.artifact ?? artifact) });
        if (!urlPinned.current) {
          setTabUrl(tab.id, "/canvas?workspace=creative&canvas=" + encodeURIComponent(artifact.id));
          urlPinned.current = true;
        }
      }
    }
    for (const [id, record] of [...records.current.entries()]) {
      if (ids.has(id)) continue;
      const response = await fetch(API + "/" + encodeURIComponent(id), {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "if-match": record.etag },
      });
      if (!response.ok && response.status !== 404) await readJson<CanvasResponse>(response);
      records.current.delete(id);
    }
    setSaveState("saved");
  }, [project, setTabUrl, tab.id]);

  const flush = useCallback(async () => {
    if (saving.current || failed.current) return;
    saving.current = true;
    let attempted: CreativeArtifact[] | null = null;
    try {
      while (pending.current) {
        attempted = pending.current;
        pending.current = null;
        setSaveState("saving");
        await persistArtifacts(attempted);
        attempted = null;
      }
      setLoadingError("");
    } catch (error) {
      // Preserve newer edits if they arrived during the failed request; otherwise
      // retain the exact attempted snapshot. Do not spin on a persistent 409.
      pending.current ??= attempted;
      failed.current = true;
      setSaveState("error");
      setLoadingError(error instanceof Error ? error.message : "creative_workspace_save_failed");
    } finally {
      saving.current = false;
      if (pending.current && !failed.current) void flushRef.current();
    }
  }, [persistArtifacts]);
  useEffect(() => { flushRef.current = flush; }, [flush]);

  const onArtifactsChange = useCallback((items: CreativeArtifact[]) => {
    if (!observed.current) {
      observed.current = true;
      // The editor normalizes loaded artifacts on hydration. That is not a user
      // edit; adopt the normalized representation without writing stale versions.
      for (const artifact of items) {
        const record = records.current.get(artifact.id);
        if (record) record.serialized = JSON.stringify(artifact);
      }
      if (items.length === records.current.size && items.every(item => records.current.has(item.id))) {
        setSaveState("saved");
        return;
      }
    }
    pending.current = items;
    if (failed.current) return;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { saveTimer.current = null; void flushRef.current(); }, 420);
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!pending.current && !saving.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      if (pending.current && !failed.current) void flushRef.current();
    };
  }, []);

  const shareWorkspaceLink = async (artifact: CreativeArtifact) => {
    const url = window.location.origin + "/canvas?workspace=creative&canvas=" + encodeURIComponent(artifact.id);
    try {
      if (navigator.share) {
        await navigator.share({ title: artifact.name, text: "AgentSam Creative Workspace document", url });
        setDocumentActionMessage("Workspace link shared. Recipients need access to this AgentSam workspace.");
        return;
      }
      await navigator.clipboard.writeText(url);
      setDocumentActionMessage("Workspace link copied. Recipients need access to this AgentSam workspace.");
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      try {
        await navigator.clipboard.writeText(url);
        setDocumentActionMessage("Workspace link copied. Recipients need access to this AgentSam workspace.");
      } catch {
        setDocumentActionMessage("Could not copy the workspace link. Open the document and copy its address.");
      }
    }
  };
  const saveArtifactToLibrary = async (artifact: CreativeArtifact) => {
    setDocumentActionMessage("");
    await flushRef.current();
    if (failed.current) {
      setDocumentActionMessage("Save the document before adding it to Library.");
      return;
    }
    try {
      const response = await fetch("/api/work/library/artifacts/" + encodeURIComponent(artifact.id), {
        method: "PATCH", credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ starred: true }),
      });
      await readJson<{ ok?: boolean }>(response);
      setDocumentActionMessage("Added to Library.");
    } catch (error) {
      setDocumentActionMessage(error instanceof Error && error.message.includes("404")
        ? "This document is not available in Library yet. Save it and try again."
        : "Could not add this document to Library.");
    }
  };
  const retrySave = () => {
    failed.current = false;
    void flushRef.current();
  };
  const saveUnsavedAsCopy = async () => {
    const queued = pending.current;
    if (!queued?.length) return;
    const changed = queued.filter(item => records.current.get(item.id)?.serialized !== JSON.stringify(item));
    if (!changed.length) return;
    setSaveState("saving");
    setLoadingError("");
    try {
      const copies: CreativeArtifact[] = [];
      for (const artifact of changed) {
        const now = new Date().toISOString();
        const copy: CreativeArtifact = {
          ...artifact,
          id: makeId("canvas"),
          name: artifact.name + " copy",
          createdAt: now,
          updatedAt: now,
          pinned: false,
          shared: false,
          data: reidentifyCreativeData(artifact.data),
        };
        const document = toCanvasDocument(copy, project ? { id: project.id, name: project.name } : null);
        const response = await fetch(API, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: copy.id, document }),
        });
        const payload = await readJson<CanvasResponse>(response);
        const etag = canvasRevisionTag(payload, response);
        if (!etag) throw new Error("canvas_revision_missing");
        records.current.set(copy.id, {
          etag,
          serialized: JSON.stringify(copy),
          serverSerialized: JSON.stringify(payload.document?.creativeWorkspace?.artifact ?? copy),
        });
        copies.push(copy);
      }
      const activeId = new URL(tab.url || "/canvas", window.location.origin).searchParams.get("canvas");
      const activeCopy = changed.findIndex(item => item.id === activeId);
      const selected = copies[activeCopy >= 0 ? activeCopy : 0];
      if (!selected) throw new Error("canvas_copy_missing");
      pending.current = null;
      failed.current = false;
      urlPinned.current = true;
      setTabUrl(tab.id, "/canvas?workspace=creative&canvas=" + encodeURIComponent(selected.id));
      useWorkStore.getState().setTabTitle(tab.id, selected.name);
      setSaveState("saved");
      setLoadAttempt(value => value + 1);
      setDocumentActionMessage("Saved your edits as a new document. The newer shared revision was left untouched.");
    } catch (error) {
      setSaveState("error");
      setLoadingError(error instanceof Error ? error.message : "creative_workspace_copy_failed");
    }
  };
  const exportUnsaved = () => {
    if (!pending.current) return;
    const changed = pending.current.filter(item => records.current.get(item.id)?.serialized !== JSON.stringify(item));
    const archivedIds = [...records.current.keys()].filter(id => !pending.current?.some(item => item.id === id));
    const url = URL.createObjectURL(new Blob([JSON.stringify({ schema: CREATIVE_SCHEMA, artifacts: changed, archivedIds }, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url; link.download = "agentsam-unsaved-canvas.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const onActiveArtifactChange = useCallback((artifactId: string | null, artifact?: CreativeArtifact | null) => {
    const next = artifactId
      ? "/canvas?workspace=creative&canvas=" + encodeURIComponent(artifactId) + (artifact?.type ? "&type=" + encodeURIComponent(artifact.type) : "")
      : "/canvas?workspace=creative";
    setTabUrl(tab.id, next);
    useWorkStore.getState().setTabTitle(tab.id, artifact?.name || "Creative Workspace");
    urlPinned.current = true;
  }, [setTabUrl, tab.id]);

  if (legacyCanvas) return <Suspense fallback={<div className="flex h-full min-h-0 items-center justify-center text-xs text-muted-foreground">Loading canvas…</div>}><LazyCanvasEntryStage tab={tab}/></Suspense>;
  if (loadingError && !ready) {
    return <div className="flex h-full min-h-0 items-center justify-center p-6">
      <div className="max-w-md rounded-lg border border-border bg-card p-5">
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold"><AlertCircle size={16}/> Creative workspace unavailable</div>
        <p className="mb-4 text-xs text-muted-foreground">{loadingError}</p>
        <button type="button" className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs" onClick={() => setLoadAttempt((value) => value + 1)}><RefreshCw size={13}/> Retry</button>
      </div>
    </div>;
  }
  if (!ready) return <div className="flex h-full min-h-0 items-center justify-center bg-background text-xs text-muted-foreground" role="status">Loading canvas…</div>;

  return <div className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
    <div className="min-h-0 min-w-0 flex-1 overflow-hidden"><Suspense fallback={<div className="flex h-full min-h-0 items-center justify-center text-xs text-muted-foreground">Loading Design Canvas…</div>}><LazyDesignCanvasApp
      key={loadAttempt}
      embedded
      canvasTools={<div className="studio-canvas-tools" role="group" aria-label="Canvas tools">
        <AnnotationToggle className="studio-canvas-tool" label="MiniAgentSam" />
        {showStageChatToggle && onToggleChat ? <button type="button" data-annotation-control="" className="studio-canvas-tool" aria-label={chatVisible ? "Fullscreen canvas" : "Show AgentSam chat"}
          title={chatVisible ? "Fullscreen canvas" : "Show AgentSam chat"} onClick={onToggleChat}>
          {chatVisible ? <Maximize2 size={17}/> : <MessageSquare size={17}/>}
        </button> : null}
      </div>}
      {...(localFallback ? {} : { initialArtifacts, onArtifactsChange })}
      initialWorkspace={initialWorkspace}
      initialName={initialName}
      initialTemplateId={initialTemplateId}
      initialTemplateEditId={initialTemplateEditId}
      initialActiveId={initialActiveId}
      initialRoute={initialRoute}
      workflowPreview={workflowPreview}
      workflowPreviewEmpty={workflowPreviewEmpty}
      initialReferenceBoardId={initialReferenceBoardId}
      onOpenWorkflowChat={(title, comment, intent) => {
        const store = useWorkStore.getState();
        if (!onShowChat) store.setActiveApplication("agentsam");
        store.setWorkSurface("chat");
        const existing = onShowChat && store.chats.find(chat => chat.id === store.activeChatId);
        const id = existing ? existing.id : store.startChat();
        if (!existing) store.renameChat(id, title);
        store.setCreationDraft(id, workflowCreationSkill(title, intent === 'create' ? undefined : comment, intent));
        if (onShowChat) onShowChat();
        else window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/agentsam" } }));
      }}
      onActiveArtifactChange={onActiveArtifactChange}
      onShareArtifact={(artifact) => { void shareWorkspaceLink(artifact); }}
      onSaveToLibrary={(artifact) => { void saveArtifactToLibrary(artifact); }}
      onAskAgentSam={(context) => {
        const store = useWorkStore.getState();
        const chatId = tab.parentChatId || store.activeChatId;
        if (!chatId) return;
        if (!store.chats.some(chat => chat.id === chatId)) return;
        const annotation = {
          id: crypto.randomUUID(),
          label: context.selection?.label || context.title,
          page: context.title,
          tag: context.selection?.kind || "canvas",
          text: ["Canvas " + (context.artifactId || "unsaved") + " (" + context.artifactType + ")",
            context.selection ? "Selected object: " + context.selection.id : "", context.selection?.source ? "Current editable SVG source:\n" + context.selection.source : "", context.comment ? "Comment: " + context.comment : ""].filter(Boolean).join(" · "),
        };
        store.setActiveChat(chatId);
        store.setPendingAnnotations(chatId, items => [...items.filter(item => item.text !== annotation.text), annotation].slice(-8));
        // On narrow screens the one lead composer lives in Chat, not on top
        // of the editor. The selection remains a removable context attachment.
        if (window.matchMedia("(max-width: 1099px)").matches) {
          store.setWorkSurface("chat");
          store.setSideOpen(false);
        }
      }}
      onOpenCode={(context) => {
        const store = useWorkStore.getState();
        const project = store.projects.find((item) => item.id === store.activeProjectId && item.kind === "filesystem");
        // Canonical Code conversation; preserve the selected repository and canvas context.
        store.setActiveCodeProject(project?.id || null);
        let draftId='';
        if(context?.codeFiles?.length&&localTemplateDraftEnabled()){
          draftId=crypto.randomUUID();
          try{if(!saveTemplateDraft(draftId,context.title,context.codeFiles))throw Error('Template draft unavailable');}
          catch(error){setDocumentActionMessage(String(error));return;}
        }
        const chatId = store.createCodeSession();
        if(draftId)store.openSideTab('files',{title:context?.title||'Code template',url:'/template-draft?id='+draftId,parentChatId:chatId,ephemeral:false});
        store.renameChat(chatId, context?.title || "New code session");
        window.dispatchEvent(new CustomEvent("agentsam:navigate", {detail:{to:"/admin/agentsam"}}));
        const workspace = project
          ? "Use the currently selected filesystem-backed AgentSam Work project \"" + project.name + "\" at " + (project.workspaceRoot || "its connected filesystem root") + " when repository access is needed."
          : "No filesystem-backed project is currently selected. Ask the user which existing repository to connect before making code changes.";
        const annotation = {
          id: crypto.randomUUID(),
          label: "Design",
          page: "Design Canvas",
          tag: "design-code-handoff",
          text: [
            "The user entered this conversation from Design Canvas. Treat this as a design-aware Code session.",
            workspace,
            "Do not ingest, clone, or summarize the entire repository. Search selectively for relevant design tokens, components, styles, and assets, and read only the files needed for the requested work. Keep unrelated code out of context and confirm before broad refactors.",
            context?.artifactId ? "Design artifact " + context.artifactId + " (" + context.artifactType + ")" : "",
            context?.title || "",
          ].filter(Boolean).join("\n\n"),
        };
        store.setPendingAnnotations(chatId, items => [...items.filter(item => item.tag !== "design-code-handoff"), annotation].slice(-8));
        // The one shared Work composer becomes the focused Code session; no second editor or assistant is mounted.
        store.setWorkSurface("chat");
      }}
      outputsOpen={outputsOpen}
      onToggleOutputs={() => {
        const store = useWorkStore.getState();
        const current = store.sideTabs.find((item) => item.id === store.activeSideTabId);
        if (current?.kind === "files") store.setActiveSideTab(tab.id);
        else store.openSideTab("files", { ephemeral: false });
      }}
    /></Suspense></div>
    {documentActionMessage ? <div role="status" className="shrink-0 border-t border-border/70 bg-background px-3 py-2 text-xs text-muted-foreground">{documentActionMessage}</div> : null}
    <div role="status" className="sr-only">
      {localFallback ? <>Local draft · not synced</> :
       saveState === "saving" ? <><LoaderCircle size={11} className="animate-spin"/> Saving</> :
       saveState === "error" ? <><AlertCircle size={11} className="text-destructive"/> Save issue</> :
       saveState === "saved" ? <><Check size={11}/> Saved</> : <>Private workspace</>}
    </div>
    {localFallback ? <div role="status" className="shrink-0 px-3 py-1 text-xs text-muted-foreground">Local draft · not synced</div> : null}
    {saveState === "error" ? <div role="alert" className="shrink-0 border-t border-destructive/40 bg-background px-3 py-2 text-xs">
      <p className="text-destructive">{loadingError === "revision_conflict" ? "A newer revision exists. Your unsaved edits are retained while this editor is open; export them before closing." : "Could not save changes. Your edits remain in this editor."}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {loadingError === "revision_conflict" ? <button type="button" className="rounded-md border border-border px-3 py-2" onClick={() => void saveUnsavedAsCopy()}>Save my edits as a new copy</button> : <button type="button" className="rounded-md border border-border px-3 py-2" onClick={retrySave}>Retry save</button>}
        <button type="button" className="rounded-md border border-border px-3 py-2" onClick={exportUnsaved}>Export unsaved edits</button>
      </div>
    </div> : null}
  </div>;
}
