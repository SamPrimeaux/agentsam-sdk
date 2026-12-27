import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Archive, ArrowLeft, Box, Check, ChevronDown, ChevronRight, Cloud, Code2,
  Download, ExternalLink, File, FileText, Film, Folder, FolderInput, FolderPlus, FolderOpen,
  Globe2, Grid2X2, HardDrive, Image as ImageIcon, Info, List, Loader2, MoreHorizontal,
  Music2, Pencil, Plus, Presentation, RefreshCw, Search, SlidersHorizontal, Sparkles,
  Star, Table2, Upload, X,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { beginLocalStudioConnectorOAuth } from "@/lib/connections/client";
import { useWorkStore } from "@/lib/work/store";
import { startArtifactCreation } from "@/lib/work/artifact-launcher";
import { mediaConnectUrl } from "./media-utils";

type FilesTab = "suggested" | "pages" | "slides" | "sheets" | "sites" | "favorites" | "folders" | "images" | "all";
type FilesView = "grid" | "list";
type ProviderFilter = "all" | "agentsam" | "cloudflare-r2" | "cloudflare-images" | "cloudflare-stream" | "google-drive" | "local" | "cms";
type SourceFilter = "all" | "uploaded" | "generated";

type LibraryItem = {
  id: string;
  name: string;
  kind: string;
  source?: string;
  sourceKind?: string | null;
  provider?: string;
  bucketName?: string | null;
  projectKey?: string | null;
  description?: string | null;
  mime?: string | null;
  sizeBytes?: number;
  sizeLabel?: string | null;
  updatedAt?: number | null;
  updatedLabel?: string | null;
  deleted?: boolean;
  starred?: boolean;
  preview?: string | null;
  open?: string | null;
  resourceType?: string;
  sourceLabel?: string | null;
  providerId?: string;
  artifactType?: string | null;
  creativeType?: string | null;
  durationMs?: number | null;
};

type Project = {
  id: string;
  name: string;
  description?: string;
  status?: string;
  projectType?: string;
  coverImageUrl?: string | null;
  initials?: string;
  starred?: boolean;
  updatedAt?: string | null;
};

type Site = { id: string; name: string; slug?: string; domain?: string; primary_domain?: string; status?: string; page_count?: number };
type SearchPatch = Record<string, string | null | undefined>;

const FILE_TABS: Array<{ id: FilesTab; label: string; category?: string; artifact?: string }> = [
  { id: "suggested", label: "Suggested" },
  { id: "pages", label: "Pages", category: "pages" },
  { id: "slides", label: "Slides", category: "presentations" },
  { id: "sheets", label: "Sheets", category: "spreadsheets" },
  { id: "sites", label: "Sites", artifact: "sites" },
  { id: "favorites", label: "Favorites" },
  { id: "folders", label: "Folders" },
  { id: "images", label: "Images", category: "images" },
  { id: "all", label: "All" },
];

const PROVIDERS: Array<{ value: ProviderFilter; label: string }> = [
  { value: "all", label: "All storage" },
  { value: "agentsam", label: "AgentSam storage" },
  { value: "cloudflare-r2", label: "Cloudflare R2" },
  { value: "cloudflare-images", label: "Cloudflare Images" },
  { value: "cloudflare-stream", label: "Cloudflare Stream" },
  { value: "google-drive", label: "Google Drive" },
  { value: "local", label: "Local storage" },
  { value: "cms", label: "CMS" },
];

function safeTab(value: string | null): FilesTab {
  return FILE_TABS.some((tab) => tab.id === value) ? value as FilesTab : "suggested";
}
function safeProvider(value: string | null): ProviderFilter {
  return PROVIDERS.some((provider) => provider.value === value) ? value as ProviderFilter : "all";
}
function normalizeSourceKind(value: string | null | undefined): "uploaded" | "generated" | null {
  const kind = String(value || "").trim().toLowerCase();
  if (kind === "uploaded" || kind === "imported") return "uploaded";
  if (kind === "generated" || kind === "created") return "generated";
  return null;
}
function safeSource(value: string | null): SourceFilter {
  return normalizeSourceKind(value) || "all";
}
function readSessionValue(key: string) {
  try { return typeof window !== "undefined" ? window.sessionStorage.getItem(key) || "" : ""; }
  catch { return ""; }
}
function slug(value: string) { return value.toLowerCase().replace(/[^a-z0-9]+/g, "").trim(); }
function projectMatches(item: LibraryItem, project: Project) {
  const key = String(item.projectKey || "").toLowerCase();
  if (!key) return false;
  const candidates = [project.id, project.id.replace(/^proj_/, ""), slug(project.name)];
  return candidates.some((candidate) => candidate && (key === candidate.toLowerCase() || slug(key) === slug(candidate)));
}
function categoryMatches(item: LibraryItem, tab: FilesTab) {
  const kind = String(item.kind || "").toLowerCase();
  const type = String(item.artifactType || "").toLowerCase();
  const creative = String(item.creativeType || "").toLowerCase();
  const normalized = normalizedKind(item);
  if (tab === "images") return normalized === "image";
  if (tab === "slides") return normalized === "presentation" || kind === "presentation" || creative === "slides" || /slide|presentation|ppt/.test(type);
  if (tab === "sheets") return normalized === "spreadsheet" || kind === "spreadsheet" || creative === "spreadsheet" || /spreadsheet|sheet|xlsx|csv/.test(type);
  if (tab === "pages") return ["document", "note"].includes(normalized) || ["document", "note"].includes(kind) || ["page", "document"].includes(creative) || /page|document|markdown|pdf|html|text/.test(type);
  return true;
}
function providerLabel(item: LibraryItem) {
  if (item.sourceLabel) return item.sourceLabel;
  const found = PROVIDERS.find((provider) => provider.value === item.provider);
  return found?.label || (item.provider === "cloudflare-stream" ? "Cloudflare Stream" : item.provider || "Library");
}
function normalizedKind(item: LibraryItem) {
  const name = String(item.name || "").toLowerCase();
  const mime = String(item.mime || "").split(";")[0].trim().toLowerCase();
  const type = String(item.artifactType || "").toLowerCase();
  const creative = String(item.creativeType || "").toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|heic|svg)$/.test(name)) return "image";
  if (mime.startsWith("video/") || /\.(mp4|mov|webm|m4v|mkv)$/.test(name)) return "video";
  if (mime.startsWith("audio/") || /\.(mp3|wav|m4a|aac|flac|ogg)$/.test(name)) return "audio";
  if (creative === "slides" || /presentation|slides|pptx?$/.test(type) || /\.(pptx?|key)$/.test(name)) return "presentation";
  if (creative === "spreadsheet" || /spreadsheet|sheet|xlsx?|csv/.test(type) || /\.(xlsx?|csv|ods)$/.test(name)) return "spreadsheet";
  if (creative === "page" || creative === "document" || /\.(pdf|docx?|rtf|md|txt|html?)$/.test(name)) return "document";
  if (mime.includes("gltf") || mime.includes("model") || /\.(glb|gltf|obj|fbx|stl|step|stp|ifc)$/.test(name)) return "model";
  return item.kind || (type.includes("design") ? "design" : "file");
}
function itemIcon(item: LibraryItem) {
  const kind = normalizedKind(item);
  const name = String(item.name || "").toLowerCase();
  const mime = String(item.mime || "").split(";")[0].trim().toLowerCase();
  if (mime === "text/html" || /\.html?$/i.test(name)) return Globe2;
  if (kind === "image") return ImageIcon;
  if (kind === "video") return Film;
  if (kind === "audio") return Music2;
  if (kind === "model" || kind === "product") return Box;
  if (kind === "presentation") return Presentation;
  if (kind === "spreadsheet") return Table2;
  if (kind === "archive") return Archive;
  if (kind === "code") return Code2;
  if (kind === "design") return Sparkles;
  if (kind === "document" || kind === "note") return FileText;
  return File;
}
function isSvgItem(item: LibraryItem) {
  return String(item.mime || "").split(";")[0].trim().toLowerCase() === "image/svg+xml" || /\.svg$/i.test(String(item.name || ""));
}
function itemPreviewUrl(item: LibraryItem) {
  // Public SVGs can be displayed directly. Private originals stay on their
  // authenticated download endpoint and are fetched as an image blob below.
  if (isSvgItem(item) && /^https:\/\//i.test(item.open || "")) return item.open || null;
  return item.preview || (normalizedKind(item) === "image" ? item.open || null : null);
}
function PrivateSvgPreview({ url, alt }: { url: string; alt: string }) {
  const [source, setSource] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let objectUrl: string | null = null;
    void fetch(url, { credentials: "same-origin", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("SVG preview unavailable");
        const blob = await response.blob();
        const responseType = (response.headers.get("content-type") || blob.type).split(";")[0].trim().toLowerCase();
        const imageType = responseType.startsWith("image/") ? responseType
          : !responseType || responseType === "application/octet-stream" ? "image/svg+xml" : "";
        if (!imageType) throw new Error("The file response is not an image");
        // SVG is only placed in an img element (never an iframe/object), where
        // browsers disable script execution and external document navigation.
        const nextObjectUrl = URL.createObjectURL(new Blob([blob], { type: imageType }));
        if (!active) {
          URL.revokeObjectURL(nextObjectUrl);
          return;
        }
        objectUrl = nextObjectUrl;
        setSource(nextObjectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);
  if (source) return <img src={source} alt={alt} loading="lazy" decoding="async" />;
  return <span className={`agentsam-files-preview-symbol${failed ? " is-failed" : " is-loading"}`}>
    {failed ? <ImageIcon size={34} strokeWidth={1.45} /> : <Loader2 size={24} className="agentsam-media-spin" />}
  </span>;
}
function fileTypeLabel(item: LibraryItem) {
  const kind = normalizedKind(item);
  if (kind === "presentation") return "Presentation";
  if (kind === "spreadsheet") return "Spreadsheet";
  if (kind === "image") return "Image";
  if (kind === "video") return "Video";
  if (kind === "audio") return "Audio";
  if (kind === "model") return "3D model";
  if (kind === "design") return "Design";
  if (kind === "note") return "Note";
  if (kind === "code") return "Code";
  if (kind === "file") return "File";
  return "Document";
}
function dateLabel(item: LibraryItem) {
  if (item.updatedLabel) return item.updatedLabel;
  if (item.updatedAt) return new Date(item.updatedAt).toLocaleDateString();
  return "";
}
async function requestJson(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { accept: "application/json", ...(init?.body ? { "content-type": "application/json" } : {}) },
    ...init,
  });
  const body = await response.json().catch(() => ({})) as Record<string, any>;
  return { response, body };
}

export function MediaFilesHome({ accountId }: { accountId: string }) {
  const filesRootRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const searchStr = useRouterState({ select: (state) => state.location.searchStr });
  const params = useMemo(() => new URLSearchParams(searchStr), [searchStr]);
  const tab = safeTab(params.get("tab"));
  const sourceFilter = safeSource(params.get("source"));
  const providerFilter = safeProvider(params.get("provider"));
  const typeFilter = params.get("type") || "all";
  const projectFilterSelected = params.get("project_filter") === "selected";
  const cleanupMode = params.get("storage_cleanup") === "true";
  const entryPoint = params.get("entry_point") || "";
  const queryFromUrl = params.get("search") === "active"
    ? readSessionValue(`agentsam.files.v1.${accountId}.search`) : "";
  const view = params.get("view") === "list" ? "list" : "grid";
  const sort = params.get("sort") || "recent";
  const projectSelected = params.get("project") === "selected";

  const [items, setItems] = useState<LibraryItem[]>([]);
  const [failedPreviews, setFailedPreviews] = useState<Set<string>>(new Set());
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [sites, setSites] = useState<Site[]>([]);
  const [sitesError, setSitesError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sitesLoaded, setSitesLoaded] = useState(false);
  const [query, setQuery] = useState(queryFromUrl);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectionRect, setSelectionRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const dragActiveRef = useRef(false);
  const suppressClickRef = useRef(false);
  const lastSelectedIndexRef = useRef<number | null>(null);
  const [activeItem, setActiveItem] = useState<LibraryItem | null>(null);
  const [renameTarget, setRenameTarget] = useState<LibraryItem | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [moveTargets, setMoveTargets] = useState<LibraryItem[]>([]);
  const [moveProjectId, setMoveProjectId] = useState("");
  const [archiveTargets, setArchiveTargets] = useState<LibraryItem[]>([]);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderBusy, setNewFolderBusy] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectLoading, setConnectLoading] = useState(false);
  const [driveConnections, setDriveConnections] = useState<Array<{ id: string; account_label?: string; accountIdentifier?: string; status?: string }>>([]);
  const [driveStatusUnavailable, setDriveStatusUnavailable] = useState(false);
  const driveConnectedCount = driveConnections.filter(row => row.status === "connected").length;
  const [cloudflareConnected, setCloudflareConnected] = useState(false);
  const [bucketOptions, setBucketOptions] = useState<string[]>([]);
  const [bucketLoading, setBucketLoading] = useState(false);
  const [bucketPickerOpen, setBucketPickerOpen] = useState(false);
  const [selectedBucket, setSelectedBucket] = useState("");
  const [selectedCloudflareAccount, setSelectedCloudflareAccount] = useState("");
  const [cloudflareAccounts, setCloudflareAccounts] = useState<Array<{ id?: string; connectionId?: string; connection_id?: string; accountLabel?: string; account_label?: string; accountIdentifier?: string; account_identifier?: string }>>([]);
  const [selectedProject, setSelectedProject] = useState("");
  const [projectFilterId, setProjectFilterId] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(20);
  const startChat = useWorkStore((state) => state.startChat);
  const setDraft = useWorkStore((state) => state.setDraft);

  useEffect(() => {
    try {
      setSelectedBucket(localStorage.getItem(`agentsam.files.v1.${accountId}.r2-resource`) || "");
      setSelectedProject(localStorage.getItem(`agentsam.files.v1.${accountId}.project`) || "");
      setProjectFilterId(localStorage.getItem(`agentsam.files.v1.${accountId}.project-filter`) || "");
      setSelectedCloudflareAccount(localStorage.getItem(`agentsam.media.v1.${accountId}.account`) || "");
    } catch { /* Optional preference cache. */ }
  }, [accountId]);

  useEffect(() => setQuery(queryFromUrl), [queryFromUrl]);

  const updateSearch = useCallback((patch: SearchPatch, replace = true) => {
    const next = new URLSearchParams(typeof window !== "undefined" ? window.location.search : searchStr);
    for (const [key, value] of Object.entries(patch)) {
      if (value == null || value === "") next.delete(key);
      else next.set(key, value);
    }
    const nextSearch = Object.fromEntries(next.entries());
    void navigate({ to: "/media/files", search: nextSearch as never, replace });
  }, [navigate, searchStr]);

  const loadLibrary = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true); else setLoading(true);
    setLoadError(null);
    setAuthRequired(false);
    try {
      const [libraryResult, projectResult] = await Promise.all([
        requestJson("/api/work/snapshot?surface=artifacts"),
        requestJson("/api/work/projects"),
      ]);
      if (libraryResult.response.status === 401 || projectResult.response.status === 401) {
        setAuthRequired(true);
        throw new Error("Sign in to this local Studio preview to load your account-owned files.");
      }
      if (!libraryResult.response.ok) throw new Error(libraryResult.body?.error || "The account library could not be loaded.");
      const resources = Array.isArray(libraryResult.body?.snapshot?.artifacts) ? libraryResult.body.snapshot.artifacts : [];
      setItems(resources.filter((item: LibraryItem) => !item.deleted));
      if (projectResult.response.ok && Array.isArray(projectResult.body?.projects)) setProjects(projectResult.body.projects);
      else setProjects([]);
      setProjectsLoaded(true);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "The account library could not be loaded.");
      setProjectsLoaded(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void loadLibrary(); }, [loadLibrary]);
  useEffect(() => { setFailedPreviews(new Set()); }, [items]);

  useEffect(() => {
    if (tab !== "sites" || sitesLoaded) return;
    let active = true;
    void requestJson("/api/admin/cms/sites").then(({ response, body }) => {
      if (!active) return;
      const rows = Array.isArray(body?.sites) ? body.sites
        : Array.isArray(body?.available_sites) ? body.available_sites
          : Array.isArray(body?.data?.sites) ? body.data.sites : [];
      if (response.ok) setSites(rows);
      else setSitesError(body?.error || body?.message || "Sites could not be loaded.");
      setSitesLoaded(true);
    }).catch((error) => { if (active) { setSitesError(error instanceof Error ? error.message : "Sites could not be loaded."); setSitesLoaded(true); } });
    return () => { active = false; };
  }, [tab, sitesLoaded]);

  const currentProject = projectSelected ? projects.find((project) => project.id === selectedProject) || null : null;
  const filterProject = projectFilterSelected ? projects.find((project) => project.id === projectFilterId) || null : null;
  useEffect(() => {
    if (!projectSelected) return;
    if (selectedProject && !projects.some((project) => project.id === selectedProject)) {
      setSelectedProject("");
      try { localStorage.removeItem(`agentsam.files.v1.${accountId}.project`); } catch { /* optional */ }
      updateSearch({ project: null });
    }
  }, [accountId, projectSelected, projects, projectsLoaded, selectedProject, updateSearch]);

  const filteredItems = useMemo(() => {
    let rows = items.filter((item) => !item.deleted);
    if (tab === "pages" || tab === "slides" || tab === "sheets" || tab === "images") rows = rows.filter((item) => categoryMatches(item, tab));
    if (tab === "favorites") rows = rows.filter((item) => item.starred === true);
    if (tab === "folders" && currentProject) rows = rows.filter((item) => projectMatches(item, currentProject));
    if (projectFilterSelected && filterProject) rows = rows.filter((item) => projectMatches(item, filterProject));
    if (typeFilter !== "all") rows = rows.filter((item) => normalizedKind(item) === typeFilter);
    if (sourceFilter !== "all") rows = rows.filter((item) => normalizeSourceKind(item.sourceKind) === sourceFilter);
    if (providerFilter !== "all") rows = rows.filter((item) => item.provider === providerFilter);
    if (providerFilter === "cloudflare-r2") {
      if (params.get("resource") !== "selected" || !selectedBucket) rows = [];
      else rows = rows.filter((item) => item.bucketName === selectedBucket);
    }
    const needle = query.trim().toLowerCase();
    if (needle) rows = rows.filter((item) => [item.name, item.description, item.sourceLabel, item.artifactType, item.bucketName]
      .some((value) => String(value || "").toLowerCase().includes(needle)));
    if (sort === "name") rows = [...rows].sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === "size") rows = [...rows].sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0));
    else if (sort === "oldest") rows = [...rows].sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    else rows = [...rows].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    // Suggested is a bounded activity view: the 50 most recently added or
    // updated account-owned resources. All remains the complete collection.
    return tab === "suggested" ? rows.slice(0, 50) : rows;
  }, [currentProject, filterProject, items, params, projectFilterSelected, providerFilter, query, sort, sourceFilter, tab, typeFilter, selectedBucket]);

  const folderProjects = useMemo(() => {
    let rows = projects.filter((project) => project.status !== "closed");
    if (tab === "favorites") rows = rows.filter((project) => project.starred);
    const needle = query.trim().toLowerCase();
    if (needle) rows = rows.filter((project) => [project.name, project.description, project.projectType].some((value) => String(value || "").toLowerCase().includes(needle)));
    return rows;
  }, [projects, query, tab]);

  const countForProject = useCallback((project: Project) => items.filter((item) => !item.deleted && projectMatches(item, project)).length, [items]);

  const openTab = (nextTab: FilesTab) => {
    const config = FILE_TABS.find((item) => item.id === nextTab)!;
    setVisibleLimit(20);
    setSelected(new Set());
    setSelectedProject("");
    try { localStorage.removeItem(`agentsam.files.v1.${accountId}.project`); } catch { /* optional */ }
    updateSearch({
      tab: nextTab === "suggested" ? null : nextTab,
      category: config.category || null,
      artifact: config.artifact || null,
      project: null,
      type: null,
      resource: providerFilter === "cloudflare-r2" && selectedBucket ? "selected" : null,
    });
  };

  const setProvider = (value: ProviderFilter) => {
    updateSearch({ provider: value === "all" ? null : value, resource: value === "cloudflare-r2" && selectedBucket ? "selected" : null });
  };
  const setSource = (value: SourceFilter) => updateSearch({ source: value === "all" ? null : value });
  const setType = (value: string) => updateSearch({ type: value === "all" ? null : value });
  const setProjectFilter = (value: string) => {
    setProjectFilterId(value === "all" ? "" : value);
    try {
      if (value === "all") localStorage.removeItem(`agentsam.files.v1.${accountId}.project-filter`);
      else localStorage.setItem(`agentsam.files.v1.${accountId}.project-filter`, value);
    } catch { /* optional */ }
    updateSearch({ project_filter: value === "all" ? null : "selected" });
  };

  const openProject = (project: Project) => {
    setSelectedProject(project.id);
    try { localStorage.setItem(`agentsam.files.v1.${accountId}.project`, project.id); } catch { /* optional */ }
    updateSearch({ tab: "folders", project: "selected", project_filter: null, category: null, artifact: null });
  };

  const openAgentSam = (prompt: string) => {
    const chatId = startChat();
    setDraft(chatId, prompt);
    void navigate({ to: "/admin/agentsam" });
  };

  const openSelectedInChat = () => {
    const chosen = filteredItems.filter((item) => selected.has(item.id));
    if (!chosen.length) return;
    const context = chosen.map((item) => `- ${item.name} (asset ${item.id}; ${fileTypeLabel(item)}; ${providerLabel(item)})`).join("\n");
    openAgentSam(`Work with these files from my account library. Use their existing asset records and permissions; do not create duplicate copies unless I ask.\n\n${context}`);
  };

  const canManage = (item: LibraryItem) => item.id.startsWith("artifact:") || item.id.startsWith("media:");
  const mutateLibraryItem = async (item: LibraryItem, patch: Record<string, unknown>) => {
    const isArtifact = item.id.startsWith("artifact:");
    const isMedia = item.id.startsWith("media:");
    if (!isArtifact && !isMedia) throw new Error("This resource does not support this library action yet.");
    const id = item.id.slice(isArtifact ? "artifact:".length : "media:".length);
    const endpoint = isArtifact ? "artifacts" : "media";
    const { response, body } = await requestJson(`/api/work/library/${endpoint}/${encodeURIComponent(id)}`, {
      method: "PATCH", body: JSON.stringify(patch),
    });
    if (!response.ok || body?.ok === false) throw new Error(body?.error || "The file could not be updated.");
  };

  const saveRename = async () => {
    if (!renameTarget || !renameValue.trim()) return;
    try {
      await mutateLibraryItem(renameTarget, { name: renameValue.trim() });
      setItems((rows) => rows.map((item) => item.id === renameTarget.id ? { ...item, name: renameValue.trim() } : item));
      setRenameTarget(null);
    } catch (error) { setLoadError(error instanceof Error ? error.message : "Rename failed."); }
  };

  const toggleFavorite = async (item: LibraryItem) => {
    try {
      await mutateLibraryItem(item, { starred: !item.starred });
      setItems((rows) => rows.map((row) => row.id === item.id ? { ...row, starred: !row.starred } : row));
    } catch (error) { setLoadError(error instanceof Error ? error.message : "Favorite update failed."); }
  };

  const saveMove = async () => {
    const eligible = moveTargets.filter(canManage);
    if (!eligible.length) return;
    try {
      const results = await Promise.allSettled(eligible.map((item) => mutateLibraryItem(item, { projectId: moveProjectId || null })));
      const failed = results.filter((result) => result.status === "rejected").length;
      setItems((rows) => rows.map((item) => eligible.some((target) => target.id === item.id)
        ? { ...item, projectKey: moveProjectId || null } : item));
      setMoveTargets([]);
      setSelected(new Set());
      if (failed) setLoadError(`${failed} item${failed === 1 ? "" : "s"} could not be moved. Other changes were saved.`);
    } catch (error) { setLoadError(error instanceof Error ? error.message : "Move failed."); }
  };

  const archiveSelected = async () => {
    const eligible = archiveTargets.filter(canManage);
    const results = await Promise.allSettled(eligible.map((item) => mutateLibraryItem(item, { archived: true })));
    const failed = results.filter((result) => result.status === "rejected").length;
    const archivedIds = new Set(eligible.filter((_, index) => results[index]?.status === "fulfilled").map((item) => item.id));
    setItems((rows) => rows.filter((item) => !archivedIds.has(item.id)));
    setSelected(new Set());
    setArchiveTargets([]);
    if (failed) setLoadError(`${failed} item${failed === 1 ? "" : "s"} could not be archived.`);
  };

  const createFolder = async () => {
    if (!newFolderName.trim()) return;
    setNewFolderBusy(true);
    try {
      const { response, body } = await requestJson("/api/work/projects", {
        method: "POST", body: JSON.stringify({ name: newFolderName.trim(), status: "discovery" }),
      });
      if (!response.ok || !body?.project) throw new Error(body?.error || "The project folder could not be created.");
      setProjects((rows) => [body.project, ...rows]);
      setNewFolderName("");
      setNewFolderOpen(false);
      openTab("folders");
      setSelectedProject(body.project.id);
      try { localStorage.setItem(`agentsam.files.v1.${accountId}.project`, body.project.id); } catch { /* optional */ }
      updateSearch({ tab: "folders", project: "selected", category: null, artifact: null });
    } catch (error) { setLoadError(error instanceof Error ? error.message : "Folder creation failed."); }
    finally { setNewFolderBusy(false); }
  };

  const loadBucketOptions = async (connectionOverride?: string, force = false) => {
    if (!force && (bucketOptions.length || bucketLoading)) { setBucketPickerOpen(true); return; }
    setBucketLoading(true);
    setBucketPickerOpen(true);
    try {
      const connectionId = connectionOverride || selectedCloudflareAccount;
      const query = new URLSearchParams({ per_page: "200", return_to: "/media/files" });
      if (connectionId) query.set("connection_id", connectionId);
      const { response, body } = await requestJson(`/api/connections/cloudflare/resources?${query.toString()}`);
      const accounts = Array.isArray(body?.accounts) ? body.accounts : [];
      setCloudflareAccounts(accounts);
      const names = Array.isArray(body?.r2?.buckets) ? body.r2.buckets.map((bucket: any) => String(bucket.name || "")).filter(Boolean) : [];
      if (response.ok) setBucketOptions(names);
      else setLoadError(body?.message || body?.error || "Cloudflare bucket discovery is unavailable.");
      if (response.ok && !names.length && !connectionId && accounts.length === 1) {
        const onlyAccount = String(accounts[0].connectionId || accounts[0].connection_id || accounts[0].id || "");
        if (onlyAccount) {
          setSelectedCloudflareAccount(onlyAccount);
          try { localStorage.setItem(`agentsam.media.v1.${accountId}.account`, onlyAccount); } catch { /* optional */ }
          await loadBucketOptions(onlyAccount, true);
        }
      }
    } catch (error) { setLoadError(error instanceof Error ? error.message : "Could not load configured buckets."); }
    finally { setBucketLoading(false); }
  };

  const chooseCloudflareAccount = (account: { id?: string; connectionId?: string; connection_id?: string }) => {
    const id = String(account.connectionId || account.connection_id || account.id || "");
    if (!id) return;
    setSelectedCloudflareAccount(id);
    setBucketOptions([]);
    try { localStorage.setItem(`agentsam.media.v1.${accountId}.account`, id); } catch { /* optional */ }
    void loadBucketOptions(id, true);
  };

  const chooseBucket = (name: string) => {
    setSelectedBucket(name);
    try { localStorage.setItem(`agentsam.files.v1.${accountId}.r2-resource`, name); } catch { /* optional */ }
    setBucketPickerOpen(false);
    updateSearch({ provider: "cloudflare-r2", resource: "selected" });
  };

  const openConnectModal = async () => {
    setConnectOpen(true);
    setConnectLoading(true);
    setDriveStatusUnavailable(false);
    try {
      const [drive, cloudflare] = await Promise.all([
        requestJson("/api/work/connect/google_drive/status"),
        requestJson("/api/connections/cloudflare/resources?per_page=1&return_to=%2Fmedia%2Ffiles"),
      ]);
      const driveRows = Array.isArray(drive.body?.accounts) ? drive.body.accounts : Array.isArray(drive.body?.connections) ? drive.body.connections : [];
      setDriveStatusUnavailable(!drive.response.ok);
      setDriveConnections(drive.response.ok ? driveRows : []);
      setCloudflareConnected(Boolean(cloudflare.response.ok && ((Array.isArray(cloudflare.body?.accounts) && cloudflare.body.accounts.length) || (Array.isArray(cloudflare.body?.r2?.buckets) && cloudflare.body.r2.buckets.length) || cloudflare.body?.connected)));
    } catch { setDriveConnections([]); setDriveStatusUnavailable(true); setCloudflareConnected(false); }
    finally { setConnectLoading(false); }
  };

  const connectDrive = async () => {
    try {
      const result = await beginLocalStudioConnectorOAuth("google_drive", "/media/files", {
        requestedScopes: ["https://www.googleapis.com/auth/drive.readonly"],
      });
      if (result?.authorize_url) window.location.assign(result.authorize_url);
      else setLoadError("Google Drive authorization could not be started.");
    } catch (error) { setLoadError(error instanceof Error ? error.message : "Google Drive authorization could not be started."); }
  };

  const downloadItem = (item: LibraryItem) => {
    if (!item.open) return;
    const anchor = document.createElement("a");
    anchor.href = item.open;
    anchor.download = item.name;
    anchor.rel = "noopener noreferrer";
    anchor.target = "_blank";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const selectItem = (item: LibraryItem) => {
    const index = filteredItems.findIndex((candidate) => candidate.id === item.id);
    if (index >= 0) lastSelectedIndexRef.current = index;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
      return next;
    });
  };

  const handleItemOpen = (event: ReactMouseEvent<HTMLButtonElement>, item: LibraryItem) => {
    if (suppressClickRef.current) { event.preventDefault(); event.stopPropagation(); return; }
    const index = filteredItems.findIndex((candidate) => candidate.id === item.id);
    if (event.shiftKey && index >= 0) {
      const anchor = lastSelectedIndexRef.current ?? index;
      const start = Math.min(anchor, index);
      const end = Math.max(anchor, index);
      setSelected(new Set(filteredItems.slice(start, end + 1).map((candidate) => candidate.id)));
      lastSelectedIndexRef.current = index;
      return;
    }
    if ((event.metaKey || event.ctrlKey) && index >= 0) { selectItem(item); return; }
    setActiveItem(item);
  };

  const handleSelectionPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch" || event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest(".agentsam-files-card__select, .agentsam-files-card__more, .agentsam-files-row__check, .agentsam-files-menu, a, input, button:not(.agentsam-files-card__open):not(.agentsam-files-row__name)")) return;
    if (!target.closest(".agentsam-files-card__open, .agentsam-files-row__name")) return;
    dragStartRef.current = { x: event.clientX, y: event.clientY };
    dragActiveRef.current = false;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer capture is optional */ }
  };

  const handleSelectionPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start = dragStartRef.current;
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!dragActiveRef.current && Math.hypot(dx, dy) < 6) return;
    dragActiveRef.current = true;
    suppressClickRef.current = true;
    const left = Math.min(start.x, event.clientX);
    const top = Math.min(start.y, event.clientY);
    const right = Math.max(start.x, event.clientX);
    const bottom = Math.max(start.y, event.clientY);
    const container = event.currentTarget.getBoundingClientRect();
    setSelectionRect({ left: left - container.left, top: top - container.top, width: right - left, height: bottom - top });
    const next = new Set<string>();
    event.currentTarget.querySelectorAll<HTMLElement>("[data-file-id]").forEach((card) => {
      const rect = card.getBoundingClientRect();
      if (rect.right > left && rect.left < right && rect.bottom > top && rect.top < bottom) {
        const id = card.dataset.fileId;
        if (id) next.add(id);
      }
    });
    setSelected(next);
  };

  const handleSelectionPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (!dragStartRef.current) return;
    dragStartRef.current = null;
    setSelectionRect(null);
    if (dragActiveRef.current) {
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; dragActiveRef.current = false; }, 0);
    } else dragActiveRef.current = false;
  };

  const selectedItems = filteredItems.filter((item) => selected.has(item.id));
  const selectedManageableItems = selectedItems.filter(canManage);
  const showFolders = tab === "folders" && !currentProject;
  const hasActiveFileFilters = Boolean(query.trim() || sourceFilter !== "all" || providerFilter !== "all" || typeFilter !== "all" || projectFilterSelected);
  const clearFileFilters = () => {
    setQuery("");
    setSelected(new Set());
    setSelectedProject("");
    setProjectFilterId("");
    try {
      window.sessionStorage.removeItem(`agentsam.files.v1.${accountId}.search`);
      localStorage.removeItem(`agentsam.files.v1.${accountId}.project`);
      localStorage.removeItem(`agentsam.files.v1.${accountId}.project-filter`);
    } catch { /* optional browser preferences */ }
    updateSearch({ search: null, q: null, source: null, provider: null, type: null, project_filter: null, project: null, resource: null, sort: null });
  };

  const renderItemCard = (item: LibraryItem) => {
    const kind = normalizedKind(item);
    const name = String(item.name || "").toLowerCase();
    const mime = String(item.mime || "").split(";")[0].trim().toLowerCase();
    const isHtml = mime === "text/html" || /\.html?$/i.test(name);
    const isSvg = isSvgItem(item);
    const Icon = itemIcon(item);
    const preview = itemPreviewUrl(item);
    const hasPreview = Boolean(preview && !failedPreviews.has(item.id));
    const privateSvgPreview = Boolean(isSvg && preview?.startsWith("/") && !preview.startsWith("//"));
    return (
      <article key={item.id} data-file-id={item.id} className={`agentsam-files-card${selected.has(item.id) ? " is-selected" : ""}`} data-file-card>
        <button type="button" className="agentsam-files-card__select" aria-label={selected.has(item.id) ? "Deselect " + item.name : "Select " + item.name}
          aria-pressed={selected.has(item.id)} onClick={(event) => { event.stopPropagation(); selectItem(item); }}>
          {selected.has(item.id) ? <Check size={14} /> : <span />}
        </button>
        <button type="button" className="agentsam-files-card__open" onClick={(event) => handleItemOpen(event, item)}>
          <span className="agentsam-files-card__header"><Icon size={14} strokeWidth={1.8} /><strong title={item.name}>{item.name}</strong></span>
          <span className={`agentsam-files-card__preview is-${isHtml ? "html" : kind}${hasPreview ? " has-preview" : " is-placeholder"}`}>
            {hasPreview && preview ? (privateSvgPreview ? (
              <PrivateSvgPreview url={preview} alt={item.name} />
            ) : mime === "application/pdf" ? (
              <iframe title={`${item.name} preview`} src={`${preview}#toolbar=0&navpanes=0`} loading="lazy" tabIndex={-1} sandbox="allow-same-origin" referrerPolicy="no-referrer" />
            ) : (
              <img src={preview} alt="" loading="lazy" decoding="async" onError={() => setFailedPreviews((previous) => new Set(previous).add(item.id))} />
            )) : <span className="agentsam-files-preview-symbol"><Icon size={34} strokeWidth={1.45} /></span>}
          </span>
          <span className="agentsam-files-card__footer">
            <span>{normalizeSourceKind(item.sourceKind) === "uploaded" ? "Uploaded" : normalizeSourceKind(item.sourceKind) === "generated" ? "Generated" : (item.sourceLabel || fileTypeLabel(item))}{dateLabel(item) ? ` · ${dateLabel(item)}` : ""}</span>
            {(() => { const ProviderIcon = item.provider === "google-drive" ? Cloud : item.provider === "cms" ? Globe2 : item.provider === "agentsam" ? Sparkles : item.provider === "local" ? HardDrive : Cloud; return <span className="agentsam-files-card__provider" title={providerLabel(item)}><ProviderIcon size={13} /></span>; })()}
          </span>
        </button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button type="button" className="agentsam-files-card__more" aria-label={`Actions for ${item.name}`}><MoreHorizontal size={18} /></button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal container={filesRootRef.current}>
            <DropdownMenu.Content className="agentsam-files-menu" side="bottom" align="end" sideOffset={5} collisionPadding={12}>
              <DropdownMenu.Item onSelect={() => setActiveItem(item)}><ExternalLink size={15} /> Open details</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => selectItem(item)}><Check size={15} /> {selected.has(item.id) ? "Deselect" : "Select"}</DropdownMenu.Item>
              <DropdownMenu.Item disabled={!item.open} onSelect={() => downloadItem(item)}><Download size={15} /> Download original</DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item disabled={!canManage(item)} onSelect={() => { setRenameTarget(item); setRenameValue(item.name); }}><Pencil size={15} /> Rename</DropdownMenu.Item>
              <DropdownMenu.Item disabled={!canManage(item)} onSelect={() => void toggleFavorite(item)}><Star size={15} /> {item.starred ? "Remove favorite" : "Add to favorites"}</DropdownMenu.Item>
              <DropdownMenu.Item disabled={!canManage(item)} onSelect={() => { setMoveTargets([item]); setMoveProjectId(""); }}><FolderInput size={15} /> Move to project</DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item disabled={!canManage(item)} className="is-danger" onSelect={() => setArchiveTargets([item])}><Archive size={15} /> Archive</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </article>
    );
  };

  const renderListRow = (item: LibraryItem) => {
    const Icon = itemIcon(item);
    return (
      <div className={`agentsam-files-row${selected.has(item.id) ? " is-selected" : ""}`} key={item.id} data-file-id={item.id} data-file-card>
        <button type="button" className="agentsam-files-row__check" aria-label={`Select ${item.name}`} aria-pressed={selected.has(item.id)} onClick={() => selectItem(item)}>
          {selected.has(item.id) ? <Check size={14} /> : <span />}
        </button>
        <button type="button" className="agentsam-files-row__name" onClick={(event) => handleItemOpen(event, item)}>
          <span className="agentsam-files-row__icon"><Icon size={19} /></span>
          <span><strong>{item.name}</strong><small>{fileTypeLabel(item)}</small></span>
        </button>
        <span className="agentsam-files-row__provider">{providerLabel(item)}</span>
        <span className="agentsam-files-row__date">{dateLabel(item)}</span>
        <span className="agentsam-files-row__size">{item.sizeLabel || "—"}</span>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild><button type="button" className="agentsam-files-card__more" aria-label={`Actions for ${item.name}`}><MoreHorizontal size={18} /></button></DropdownMenu.Trigger>
          <DropdownMenu.Portal container={filesRootRef.current}><DropdownMenu.Content className="agentsam-files-menu" align="end" sideOffset={5}>
            <DropdownMenu.Item onSelect={() => setActiveItem(item)}><ExternalLink size={15} /> Open details</DropdownMenu.Item>
            <DropdownMenu.Item disabled={!item.open} onSelect={() => downloadItem(item)}><Download size={15} /> Download original</DropdownMenu.Item>
            <DropdownMenu.Item disabled={!canManage(item)} onSelect={() => { setRenameTarget(item); setRenameValue(item.name); }}><Pencil size={15} /> Rename</DropdownMenu.Item>
            <DropdownMenu.Item disabled={!canManage(item)} onSelect={() => void toggleFavorite(item)}><Star size={15} /> {item.starred ? "Remove favorite" : "Add to favorites"}</DropdownMenu.Item>
            <DropdownMenu.Item disabled={!canManage(item)} onSelect={() => { setMoveTargets([item]); setMoveProjectId(""); }}><FolderInput size={15} /> Move to project</DropdownMenu.Item>
            <DropdownMenu.Item disabled={!canManage(item)} className="is-danger" onSelect={() => setArchiveTargets([item])}><Archive size={15} /> Archive</DropdownMenu.Item>
          </DropdownMenu.Content></DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    );
  };

  const renderProjectCard = (project: Project) => (
    <button type="button" className="agentsam-files-folder" key={project.id} onClick={() => openProject(project)}>
      <span className="agentsam-files-folder__cover">
        {project.coverImageUrl ? <img src={project.coverImageUrl} alt="" loading="lazy" /> : <Folder size={30} strokeWidth={1.5} />}
      </span>
      <span className="agentsam-files-folder__meta"><strong>{project.name}</strong><small>{countForProject(project)} items{project.status ? ` · ${project.status}` : ""}</small></span>
      <ChevronRight size={16} />
    </button>
  );

  const renderItems = (heading: string | null, rows: LibraryItem[]) => (
    <section className="agentsam-files-section">
      {heading || tab === "suggested" ? <div className="agentsam-files-section__heading"><h2>{heading || "Recently added and updated"}</h2><span>{rows.length.toLocaleString()}</span></div> : null}
      {rows.length ? view === "grid" ? (
        <div className={`agentsam-files-grid${selectionRect ? " is-selecting" : ""}`} onPointerDown={handleSelectionPointerDown} onPointerMove={handleSelectionPointerMove} onPointerUp={handleSelectionPointerUp} onPointerCancel={handleSelectionPointerUp}>
          {rows.slice(0, visibleLimit).map(renderItemCard)}
          {selectionRect ? <div className="agentsam-files-selection-rect" style={selectionRect} /> : null}
        </div>
      ) : (
        <div className={`agentsam-files-list${selectionRect ? " is-selecting" : ""}`} onPointerDown={handleSelectionPointerDown} onPointerMove={handleSelectionPointerMove} onPointerUp={handleSelectionPointerUp} onPointerCancel={handleSelectionPointerUp}>
          <div className="agentsam-files-list__head"><span>Name</span><span>Storage</span><span>Modified</span><span>Size</span><span /></div>
          {rows.slice(0, visibleLimit).map(renderListRow)}
          {selectionRect ? <div className="agentsam-files-selection-rect" style={selectionRect} /> : null}
        </div>
      ) : tab === "suggested" ? (
        <div className="agentsam-files-empty agentsam-files-suggested-empty">
          <span className="agentsam-files-empty__icon">{hasActiveFileFilters ? <Search size={28} /> : <Sparkles size={28} />}</span>
          <h2>{hasActiveFileFilters ? "No recent files match these filters" : "Your recent files will appear here"}</h2>
          <p>{hasActiveFileFilters
            ? "Clear the active filters to see your latest files across connected storage."
            : "Suggested stays grounded in your own files, showing the items you have most recently added or updated. Nothing is pre-filled."}</p>
          <div className="agentsam-files-empty-actions">
            {hasActiveFileFilters ? (
              <button type="button" className="agentsam-files-button is-primary" onClick={clearFileFilters}>Clear filters</button>
            ) : <>
              <button type="button" className="agentsam-files-button is-primary" onClick={() => startArtifactCreation("docs")}><FileText size={15} /> Create a document</button>
              <button type="button" className="agentsam-files-button" onClick={() => void openConnectModal()}><Cloud size={15} /> Connect storage</button>
            </>}
          </div>
        </div>
      ) : <div className="agentsam-files-empty-inline">{providerFilter === "cloudflare-r2" && !selectedBucket ? "Choose a bucket to view its registered files." : tab === "favorites" ? "No favorites yet." : "No files in this view yet."}</div>}
      {rows.length > visibleLimit ? <button type="button" className="agentsam-files-load-more" onClick={() => setVisibleLimit((limit) => limit + 20)}>Load more</button> : null}
    </section>
  );

  const renderSites = () => (
    <section className="agentsam-files-sites">
      {sitesError ? <div className="agentsam-files-empty"><span className="agentsam-files-empty__icon"><Globe2 size={30} /></span><h2>Sites couldn't load</h2><p>{sitesError}</p><button type="button" className="agentsam-files-button" onClick={() => { setSitesLoaded(false); setSitesError(null); }}>Try again</button></div> : sites.length ? <div className="agentsam-files-grid agentsam-files-grid--sites">{sites.map((site) => (
        <a className="agentsam-files-site-card" key={site.id} href={`/admin/store?site_id=${encodeURIComponent(site.id)}`}>
          <span className="agentsam-files-site-card__icon"><Globe2 size={28} /></span>
          <strong>{site.name}</strong><small>{site.primary_domain || site.domain || site.slug || "Website"}</small>
          <span className="agentsam-files-site-card__foot">{site.page_count ?? 0} pages <ExternalLink size={13} /></span>
        </a>
      ))}</div> : (
        <div className="agentsam-files-empty">
          <span className="agentsam-files-empty__icon"><Globe2 size={32} /></span>
          <h2>No sites yet</h2>
          <p>Create a site with AgentSam. We can shape the structure, pages, theme, content and publishing setup together.</p>
          <button type="button" className="agentsam-files-button is-primary" onClick={() => openAgentSam("Help me create a new website in my AgentSam CMS. Start by understanding the purpose, audience, brand, pages and content. Then build a properly structured site project using the existing CMS site and theme systems. Do not create a parallel site registry.")}> <Plus size={16} /> Create site</button>
        </div>
      )}
    </section>
  );

  return (
    <div ref={filesRootRef} className="agentsam-media-library agentsam-files-home">
      <header className="agentsam-files-header">
        <div className="agentsam-files-title"><h1>Files</h1>{entryPoint === "settings" ? <span className="agentsam-files-context"><HardDrive size={13} /> Storage settings</span> : null}</div>
        <div className="agentsam-files-toolbar">
          <label className="agentsam-files-search"><Search size={17} /><input value={query} onChange={(event) => { const value = event.target.value; setQuery(value); let saved = false; try { if (value) window.sessionStorage.setItem(`agentsam.files.v1.${accountId}.search`, value); else window.sessionStorage.removeItem(`agentsam.files.v1.${accountId}.search`); saved = Boolean(value); } catch { /* private browsing may disable storage */ } updateSearch({ search: saved ? "active" : null, q: null }); }} placeholder="Search files" aria-label="Search files" />{query ? <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); try { window.sessionStorage.removeItem(`agentsam.files.v1.${accountId}.search`); } catch { /* optional */ } updateSearch({ search: null, q: null }); }}><X size={15} /></button> : null}</label>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><button type="button" className="agentsam-files-button is-new">New <ChevronDown size={14} /></button></DropdownMenu.Trigger>
            <DropdownMenu.Portal container={filesRootRef.current}><DropdownMenu.Content className="agentsam-files-menu agentsam-files-new-menu" align="end" sideOffset={7} collisionPadding={12}>
              <DropdownMenu.Label>Create new</DropdownMenu.Label>
              <DropdownMenu.Item onSelect={() => openAgentSam("Create an image for me. Ask for the missing creative direction, then use the existing image-generation and asset registration workflow.")}><ImageIcon size={16} /> Image</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => startArtifactCreation("docs")}><FileText size={16} /> Document</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => startArtifactCreation("slides")}><Presentation size={16} /> Presentation</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => startArtifactCreation("sheets")}><Table2 size={16} /> Spreadsheet</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => openAgentSam("Help me create a new website in my AgentSam CMS. Start by understanding the purpose, audience, brand and pages, then use the existing CMS site and theme systems.")}><Globe2 size={16} /> Website</DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={() => setNewFolderOpen(true)}><FolderPlus size={16} /> New folder</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => updateSearch({ mode: "storage", tab: null, category: null, artifact: null, source: null, provider: null, resource: null, project: null, search: null, storage_cleanup: null })}><Upload size={16} /> Upload files</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => void openConnectModal()}><Cloud size={16} /> Connect files…</DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><button type="button" className={`agentsam-files-icon-button${sourceFilter !== "all" || providerFilter !== "all" || typeFilter !== "all" || projectFilterSelected || sort !== "recent" ? " is-active" : ""}`} aria-label="Filter files"><SlidersHorizontal size={17} /></button></DropdownMenu.Trigger>
            <DropdownMenu.Portal container={filesRootRef.current}><DropdownMenu.Content className="agentsam-files-menu agentsam-files-filter-menu" align="end" sideOffset={7} collisionPadding={12}>
              <DropdownMenu.Label>Media type</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={typeFilter} onValueChange={setType}>
                {[{value:"all",label:"All types"},{value:"document",label:"Documents"},{value:"presentation",label:"Presentations"},{value:"spreadsheet",label:"Spreadsheets"},{value:"image",label:"Images"},{value:"video",label:"Videos"},{value:"audio",label:"Audio"},{value:"model",label:"3D models"},{value:"design",label:"Designs"},{value:"code",label:"Code"}].map((type) => <DropdownMenu.RadioItem key={type.value} value={type.value}>
                  <span className="agentsam-files-radio-dot" /> {type.label}
                </DropdownMenu.RadioItem>)}
              </DropdownMenu.RadioGroup>
              <DropdownMenu.Separator />
              <DropdownMenu.Label>Source</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={sourceFilter} onValueChange={(value) => setSource(value as SourceFilter)}>
                <DropdownMenu.RadioItem value="all"><span className="agentsam-files-radio-dot" /> All</DropdownMenu.RadioItem>
                <DropdownMenu.RadioItem value="uploaded"><span className="agentsam-files-radio-dot" /> Uploaded</DropdownMenu.RadioItem>
                <DropdownMenu.RadioItem value="generated"><span className="agentsam-files-radio-dot" /> Generated</DropdownMenu.RadioItem>
                <DropdownMenu.RadioItem value="created"><span className="agentsam-files-radio-dot" /> Created in editors</DropdownMenu.RadioItem>
              </DropdownMenu.RadioGroup>
              <DropdownMenu.Separator />
              <DropdownMenu.Label>Storage provider</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={providerFilter} onValueChange={(value) => setProvider(value as ProviderFilter)}>
                {PROVIDERS.map((provider) => <DropdownMenu.RadioItem key={provider.value} value={provider.value}><span className="agentsam-files-radio-dot" /> {provider.label}</DropdownMenu.RadioItem>)}
              </DropdownMenu.RadioGroup>
              <DropdownMenu.Separator />
              <DropdownMenu.Label>Project</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={projectFilterSelected ? projectFilterId : "all"} onValueChange={setProjectFilter}>
                <DropdownMenu.RadioItem value="all"><span className="agentsam-files-radio-dot" /> All projects</DropdownMenu.RadioItem>
                {projects.filter((project) => project.status !== "closed").map((project) => <DropdownMenu.RadioItem key={project.id} value={project.id}><span className="agentsam-files-radio-dot" /> {project.name}</DropdownMenu.RadioItem>)}
              </DropdownMenu.RadioGroup>
              <DropdownMenu.Separator />
              <DropdownMenu.Label>Sort by</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={sort} onValueChange={(value) => updateSearch({ sort: value === "recent" ? null : value })}>
                <DropdownMenu.RadioItem value="recent"><span className="agentsam-files-radio-dot" /> Most recent</DropdownMenu.RadioItem>
                <DropdownMenu.RadioItem value="name"><span className="agentsam-files-radio-dot" /> Name</DropdownMenu.RadioItem>
                <DropdownMenu.RadioItem value="size"><span className="agentsam-files-radio-dot" /> Largest</DropdownMenu.RadioItem>
                <DropdownMenu.RadioItem value="oldest"><span className="agentsam-files-radio-dot" /> Oldest</DropdownMenu.RadioItem>
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root>
          {providerFilter === "cloudflare-r2" ? <div className="agentsam-files-bucket-wrap">
            <button type="button" className="agentsam-files-button" onClick={() => void loadBucketOptions()}><HardDrive size={15} /> {selectedBucket || "Choose bucket"} <ChevronDown size={13} /></button>
            {bucketPickerOpen ? <div className="agentsam-files-bucket-popover">
              <div className="agentsam-files-bucket-popover__head"><strong>Choose an R2 bucket</strong><button type="button" onClick={() => setBucketPickerOpen(false)} aria-label="Close bucket selector"><X size={15} /></button></div>
              {bucketLoading ? <span className="agentsam-files-muted"><Loader2 size={14} className="agentsam-media-spin" /> Loading authorized buckets…</span> : bucketOptions.length ? bucketOptions.map((name) => <button type="button" key={name} onClick={() => chooseBucket(name)}>{name}{selectedBucket === name ? <Check size={14} /> : null}</button>) : cloudflareAccounts.length > 1 && !selectedCloudflareAccount ? cloudflareAccounts.map((account) => <button type="button" key={account.connectionId || account.connection_id || account.id} onClick={() => chooseCloudflareAccount(account)}>{account.accountLabel || account.account_label || account.accountIdentifier || account.account_identifier || "Cloudflare account"}<ChevronRight size={14} /></button>) : <p>No authorized buckets were returned. Connect Cloudflare or choose a bucket from the existing storage settings.</p>}
            </div> : null}
          </div> : null}
          <span className="agentsam-files-view-toggle" role="group" aria-label="File layout">
            <button type="button" className={view === "grid" ? "is-active" : ""} aria-label="Grid view" onClick={() => updateSearch({ view: null })}><Grid2X2 size={16} /></button>
            <button type="button" className={view === "list" ? "is-active" : ""} aria-label="List view" onClick={() => updateSearch({ view: "list" })}><List size={17} /></button>
          </span>
        </div>
      </header>

      <nav className="agentsam-files-tabs" aria-label="File categories">
        {FILE_TABS.map((item) => <button type="button" key={item.id} className={tab === item.id ? "is-active" : ""} aria-current={tab === item.id ? "page" : undefined} onClick={() => openTab(item.id)}>{item.label}</button>)}
      </nav>

      <main className="agentsam-files-content">
        <div className="agentsam-files-content-inner">
        {authRequired ? <div className="agentsam-files-empty agentsam-files-auth-required"><span className="agentsam-files-empty__icon"><HardDrive size={30} /></span><h2>Sign in to view your files</h2><p>This local preview is connected to your account library, but it needs an authenticated Studio session before it can read your files and projects. Sign in to this local Studio session, then refresh.</p><button type="button" className="agentsam-files-button is-primary" onClick={() => void loadLibrary(true)} disabled={refreshing}>{refreshing ? <Loader2 size={15} className="agentsam-media-spin" /> : <RefreshCw size={15} />} Refresh files</button></div> : <>
        {loadError ? <div className="agentsam-files-error"><Info size={16} /> <span>{loadError}</span><button type="button" onClick={() => setLoadError(null)} aria-label="Dismiss"><X size={15} /></button></div> : null}
        {cleanupMode ? <section className="agentsam-files-cleanup">
          <div><strong>Storage cleanup review</strong><p>Review the largest account-owned files. Nothing is deleted automatically.</p></div>
          <button type="button" className="agentsam-files-button" onClick={() => updateSearch({ storage_cleanup: null })}>Close review</button>
          {items.filter((item) => (item.sizeBytes || 0) > 0).sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0)).slice(0, 8).map((item) => <div className="agentsam-files-cleanup__row" key={item.id}><span>{item.name}</span><small>{item.sizeLabel || "Size unavailable"}</small><button type="button" onClick={() => setActiveItem(item)}>Review</button></div>)}
        </section> : null}
        {loading ? <div className="agentsam-files-loading"><Loader2 size={20} className="agentsam-media-spin" /> Loading your files…</div> : tab === "sites" && !sitesLoaded ? <div className="agentsam-files-loading"><Loader2 size={20} className="agentsam-media-spin" /> Loading sites…</div> : tab === "sites" ? renderSites() : (
          <>
            {showFolders && folderProjects.length ? <section className="agentsam-files-section">
              <div className="agentsam-files-section__heading"><h2>Folders</h2><span>{folderProjects.length}</span></div>
              <div className="agentsam-files-folders">{folderProjects.slice(0, 20).map(renderProjectCard)}</div>
            </section> : null}
            {tab === "folders" && !currentProject ? (
              folderProjects.length ? null : <div className="agentsam-files-empty"><span className="agentsam-files-empty__icon"><FolderOpen size={30} /></span><h2>No folders yet</h2><p>Folders are projects. Create one to keep its source files and generated work together.</p><button type="button" className="agentsam-files-button is-primary" onClick={() => setNewFolderOpen(true)}><FolderPlus size={16} /> New folder</button></div>
            ) : null}
            {tab === "folders" && currentProject ? <>
              <div className="agentsam-files-breadcrumb"><button type="button" onClick={() => { setSelectedProject(""); updateSearch({ project: null }); }}><ArrowLeft size={15} /> Files</button><ChevronRight size={14} /><strong>{currentProject.name}</strong></div>
              {renderItems("Items", filteredItems)}
            </> : null}
            {tab === "suggested" ? renderItems(null, filteredItems) : null}
            {tab === "all" ? renderItems(null, filteredItems) : null}
            {tab === "pages" ? renderItems(null, filteredItems) : null}
            {tab === "slides" ? renderItems(null, filteredItems) : null}
            {tab === "sheets" ? renderItems(null, filteredItems) : null}
            {tab === "images" ? renderItems(null, filteredItems) : null}
            {tab === "favorites" ? renderItems(null, filteredItems) : null}
          </>
        )}
        </>}
        </div>
      </main>

      {selected.size ? <div className="agentsam-files-selection-bar">
        <strong>{selected.size} selected</strong>
        <button type="button" onClick={openSelectedInChat}><Sparkles size={15} /> Start chat</button>
        <button type="button" disabled={!selectedManageableItems.length} onClick={() => { setMoveTargets(selectedManageableItems); setMoveProjectId(""); }}><FolderInput size={15} /> Move to project</button>
        <button type="button" disabled={!selectedManageableItems.length} onClick={() => setArchiveTargets(selectedManageableItems)}><Archive size={15} /> Archive</button>
        <button type="button" className="is-clear" onClick={() => setSelected(new Set())}><X size={15} /> Clear</button>
      </div> : null}

      <Dialog open={!!activeItem} onOpenChange={(open) => { if (!open) setActiveItem(null); }}>
        <DialogContent portalToBody className="agentsam-files-preview-dialog">
          {activeItem ? <>
            <div className="agentsam-files-dialog-head"><div><DialogTitle>{activeItem.name}</DialogTitle><DialogDescription>{fileTypeLabel(activeItem)}{activeItem.sizeLabel ? ` · ${activeItem.sizeLabel}` : ""}</DialogDescription></div><button type="button" onClick={() => setActiveItem(null)} aria-label="Close preview"><X size={18} /></button></div>
            <div className="agentsam-files-preview-body">
              <div className="agentsam-files-preview-stage">
                {normalizedKind(activeItem) === "video" && activeItem.open ? (
                  <video controls preload="metadata" poster={itemPreviewUrl(activeItem) || undefined} src={activeItem.open} aria-label={activeItem.name} />
                ) : normalizedKind(activeItem) === "audio" && activeItem.open ? (
                  <audio controls preload="metadata" src={activeItem.open} aria-label={activeItem.name} />
                ) : activeItem.mime === "application/pdf" && activeItem.open ? (
                  <iframe title={activeItem.name} src={activeItem.open} sandbox="allow-same-origin" referrerPolicy="no-referrer" />
                ) : isSvgItem(activeItem) && itemPreviewUrl(activeItem)?.startsWith("/") ? (
                  <PrivateSvgPreview url={itemPreviewUrl(activeItem) || ""} alt={activeItem.name} />
                ) : itemPreviewUrl(activeItem) && !failedPreviews.has(activeItem.id) ? (
                  <img src={itemPreviewUrl(activeItem) || ""} alt={activeItem.name} onError={() => setFailedPreviews((previous) => new Set(previous).add(activeItem.id))} />
                ) : (
                  <div className="agentsam-files-preview-fallback">{(() => { const Icon = itemIcon(activeItem); return <Icon size={54} strokeWidth={1.3} />; })()}<strong>{activeItem.name}</strong><span>{activeItem.description || "Preview is not available for this file type."}</span>{activeItem.open ? <a href={activeItem.open} target="_blank" rel="noreferrer">Open original <ExternalLink size={14} /></a> : null}</div>
                )}
              </div>
              <aside className="agentsam-files-preview-inspector"><h3>Details</h3><dl><dt>Type</dt><dd>{fileTypeLabel(activeItem)}</dd><dt>Storage</dt><dd>{providerLabel(activeItem)}</dd><dt>Modified</dt><dd>{dateLabel(activeItem) || "—"}</dd><dt>Size</dt><dd>{activeItem.sizeLabel || "—"}</dd>{activeItem.bucketName ? <><dt>Bucket</dt><dd>{activeItem.bucketName}</dd></> : null}{activeItem.projectKey ? <><dt>Project</dt><dd>{projects.find((project) => projectMatches(activeItem, project))?.name || activeItem.projectKey}</dd></> : null}</dl>
                <div className="agentsam-files-preview-actions">{activeItem.open ? <button type="button" onClick={() => downloadItem(activeItem)}><Download size={15} /> Download original</button> : null}{canManage(activeItem) ? <><button type="button" onClick={() => { setRenameTarget(activeItem); setRenameValue(activeItem.name); setActiveItem(null); }}><Pencil size={15} /> Rename</button><button type="button" onClick={() => void toggleFavorite(activeItem)}><Star size={15} /> {activeItem.starred ? "Remove favorite" : "Add to favorites"}</button></> : null}</div>
              </aside>
            </div>
          </> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={!!renameTarget} onOpenChange={(open) => { if (!open) setRenameTarget(null); }}>
        <DialogContent portalToBody className="agentsam-files-small-dialog"><DialogTitle>Rename file</DialogTitle><DialogDescription>Update the name on the existing account-owned artifact.</DialogDescription><input value={renameValue} onChange={(event) => setRenameValue(event.target.value)} autoFocus /><div className="agentsam-files-dialog-actions"><button type="button" className="agentsam-files-button" onClick={() => setRenameTarget(null)}>Cancel</button><button type="button" className="agentsam-files-button is-primary" onClick={() => void saveRename()}>Save</button></div></DialogContent>
      </Dialog>

      <Dialog open={moveTargets.length > 0} onOpenChange={(open) => { if (!open) setMoveTargets([]); }}>
        <DialogContent portalToBody className="agentsam-files-small-dialog"><DialogTitle>Move to project</DialogTitle><DialogDescription>Assign the existing file record to a project. The file bytes are not copied or moved between storage providers.</DialogDescription><select value={moveProjectId} onChange={(event) => setMoveProjectId(event.target.value)}><option value="">Remove from project</option>{projects.filter((project) => project.status !== "closed").map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select><div className="agentsam-files-dialog-actions"><button type="button" className="agentsam-files-button" onClick={() => setMoveTargets([])}>Cancel</button><button type="button" className="agentsam-files-button is-primary" onClick={() => void saveMove()}>Move {moveTargets.length} item{moveTargets.length === 1 ? "" : "s"}</button></div></DialogContent>
      </Dialog>

      <Dialog open={archiveTargets.length > 0} onOpenChange={(open) => { if (!open) setArchiveTargets([]); }}>
        <DialogContent portalToBody className="agentsam-files-small-dialog"><DialogTitle>Archive {archiveTargets.length} file{archiveTargets.length === 1 ? "" : "s"}?</DialogTitle><DialogDescription>This removes the selected items from the active Files views. It does not delete the underlying storage bytes.</DialogDescription><div className="agentsam-files-dialog-actions"><button type="button" className="agentsam-files-button" onClick={() => setArchiveTargets([])}>Cancel</button><button type="button" className="agentsam-files-button is-danger" onClick={() => void archiveSelected()}>Archive</button></div></DialogContent>
      </Dialog>

      <Dialog open={newFolderOpen} onOpenChange={setNewFolderOpen}>
        <DialogContent portalToBody className="agentsam-files-small-dialog"><DialogTitle>New folder</DialogTitle><DialogDescription>A folder is a project in your existing Projects workspace.</DialogDescription><input value={newFolderName} onChange={(event) => setNewFolderName(event.target.value)} placeholder="Project name" autoFocus onKeyDown={(event) => { if (event.key === "Enter") void createFolder(); }} /><div className="agentsam-files-dialog-actions"><button type="button" className="agentsam-files-button" onClick={() => setNewFolderOpen(false)}>Cancel</button><button type="button" className="agentsam-files-button is-primary" disabled={!newFolderName.trim() || newFolderBusy} onClick={() => void createFolder()}>{newFolderBusy ? <Loader2 size={14} className="agentsam-media-spin" /> : <FolderPlus size={14} />} Create folder</button></div></DialogContent>
      </Dialog>

      <Dialog open={connectOpen} onOpenChange={setConnectOpen}>
        <DialogContent portalToBody className="agentsam-files-connect-dialog"><DialogTitle>Connect your files</DialogTitle><DialogDescription>Only storage connections supported by the Files experience appear here. This is not the general plugin catalog.</DialogDescription>
          {connectLoading ? <div className="agentsam-files-loading"><Loader2 size={18} className="agentsam-media-spin" /> Checking connections…</div> : <div className="agentsam-files-connect-list">
            <div className="agentsam-files-connect-row"><span className="agentsam-files-connect-icon"><HardDrive size={21} /></span><span><strong>Google Drive</strong><small>{driveStatusUnavailable ? "Existing authorization could not be checked" : driveConnectedCount ? `${driveConnectedCount} connected account${driveConnectedCount === 1 ? "" : "s"}` : driveConnections.length ? "Authorization recorded; verification needed" : "Browse and read files from connected Drive accounts"}</small></span>{driveStatusUnavailable ? <button type="button" onClick={() => void openConnectModal()}>Retry</button> : driveConnectedCount ? <span className="agentsam-files-connected"><Check size={14} /> Connected</span> : driveConnections.length ? <a href="/admin/settings/customize?view=plugins">Manage</a> : <button type="button" onClick={() => void connectDrive()}>Connect</button>}</div>
            <div className="agentsam-files-connect-row"><span className="agentsam-files-connect-icon"><Cloud size={21} /></span><span><strong>Cloudflare</strong><small>R2 buckets, Images and Stream media</small></span>{cloudflareConnected ? <span className="agentsam-files-connected"><Check size={14} /> Connected</span> : <a href={mediaConnectUrl(null, "/media/files")}>Connect</a>}</div>
          </div>}
          <p className="agentsam-files-connect-footnote">Other providers will appear when their installed connector exposes the required file-list and file-read capabilities.</p>
        </DialogContent>
      </Dialog>
    </div>
  );
}
