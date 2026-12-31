import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Code2,
  Copy,
  Database,
  ExternalLink,
  FolderOpen,
  Globe2,
  Megaphone,
  MoreHorizontal,
  Palette,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type {
  SettingsDiscoveredPlugin,
  SettingsHost,
  SettingsMcpRegistrationInput,
  SettingsPlatformPlugin,
  SettingsPlugin,
  SettingsPluginDiscovery,
  SettingsPluginRepository,
} from "../../contracts/index";
import { BrandPluginWorkspace } from "../brand-workspace";
import { pluginHealthFeedback } from "../plugin-health-feedback";
import { PluginMobileFlow } from "../plugin-mobile-flow";
import { IconDropzone, PluginSettingsPage, PluginToolsModal } from "../plugin-settings-page";
import { cx, PreferenceRow, Toggle, Tooltip } from "../settings-view-primitives";

/** Verified, same-origin catalog SVG, tinted by CSS currentColor for every host theme. */
function PublisherMark({url,className = "size-4"}: {url?: string | null; className?: string}) {
  if (!url) return null;
  const mask = `url("${url}")`;
  const maskBinding = {"--publisher-mask": mask};
  return <span role="img" aria-label="Plugin publisher mark" className={cx("inline-block shrink-0 bg-current [mask-image:var(--publisher-mask)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain] [-webkit-mask-image:var(--publisher-mask)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:contain]",className)}
    style={maskBinding as CSSProperties}/>;
}


type PluginGalleryEntry = {
  pluginKey: string;
  name: string;
  subtitle: string;
  description: string;
  publisher: string;
  provider: string;
  category: string;
  keywords: string[];
  capabilities: string[];
  iconUrl?: string | null;
  iconDarkUrl?: string | null;
  iconAlt?: string | null;
  iconFit?: "contain" | "cover";
  catalog: SettingsDiscoveredPlugin | null;
  platform: SettingsPlatformPlugin | null;
};

// One taxonomy for the gallery. Categories are stored as slugs on the plugin row; this only turns a slug
// into a label and fixes the order sections appear in. Anything unlisted still renders, after the known ones.
const PLUGIN_CATEGORY_ORDER = [
  "business", "productivity", "communication", "creativity", "developer tools", "finance",
  "entertainment", "education", "sales", "operations", "data analytics", "security",
];
const PLUGIN_CATEGORY_LABELS: Record<string, string> = {
  "developer tools": "Developer Tools",
  "data analytics": "Data & Analytics",
};

function pluginCategoryLabel(category: string) {
  const raw = String(category || "").trim();
  const normalized = raw.toLowerCase().replace(/[_-]+/g, " ");
  if (PLUGIN_CATEGORY_LABELS[normalized]) return PLUGIN_CATEGORY_LABELS[normalized];
  return raw ? raw.replace(/[_-]+/g, " ").replace(/(^|\s)([a-z])/g, (_match, space, letter) => space + letter.toUpperCase()) : "Other";
}

function pluginCategoryRank(label: string) {
  const index = PLUGIN_CATEGORY_ORDER.findIndex(key => pluginCategoryLabel(key) === label);
  return index === -1 ? PLUGIN_CATEGORY_ORDER.length : index;
}

function groupPluginGalleryEntries<T>(
  entries: T[],
  categoryOf: (entry: T) => string,
): Array<{label: string; items: T[]}> {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const label = categoryOf(entry) || "Other";
    const group = groups.get(label);
    if (group) group.push(entry);
    else groups.set(label, [entry]);
  }
  return Array.from(groups, ([label, items]) => ({label, items}));
}

function PluginGalleryIcon({
  name,
  pluginKey,
  iconUrl,
  iconAlt,
  iconFit = "contain",
  fallback,
}: {
  name: string;
  pluginKey: string;
  iconUrl?: string | null;
  iconAlt?: string | null;
  iconFit?: "contain" | "cover";
  fallback: ReactNode;
}) {
  const isCloudflareWorkersMark = /cloudflare[-_ ]?workers/i.test([pluginKey, name, iconUrl || ""].join(" "));
  return (
    <span className={cx(
      "relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-border/70",
      isCloudflareWorkersMark ? "bg-white" : "bg-background/80",
    )}>
      <span className="absolute inset-0 flex items-center justify-center text-muted-foreground">{fallback}</span>
      {iconUrl ? (
        <img
          src={iconUrl}
          alt={iconAlt || name + " icon"}
          loading="lazy"
          onError={event => { event.currentTarget.style.display = "none"; }}
          className={iconFit === "cover"
            ? "relative z-[1] size-full object-cover"
            : "relative z-[1] max-h-[34px] max-w-[34px] object-contain"}
        />
      ) : null}
    </span>
  );
}

function PluginOverflowMenu({
  name,
  onManage,
  onConnect,
  onDisconnect,
  onRemove,
  onDownload,
  onUploadVersion,
  onDelete,
}: {
  name: string;
  onManage?: () => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
  /** Uninstall: removes this account's installation. */
  onRemove?: () => void;
  onDownload?: () => void;
  onUploadVersion?: (file: File) => void;
  /** Only offered for plugins the account owns. */
  onDelete?: () => void;
}) {
  const close = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.currentTarget.closest("details")?.removeAttribute("open");
  };
  return (
    <details className="relative shrink-0">
      <summary
        aria-label={"More options for " + name}
        title={"More options for " + name}
        className="flex size-8 cursor-pointer list-none items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 [&::-webkit-details-marker]:hidden"
      >
        <MoreHorizontal className="size-4"/>
      </summary>
      <div role="menu" className="absolute right-0 top-full z-30 mt-1 min-w-[164px] rounded-xl border border-border bg-popover p-1 shadow-xl">
        {onManage ? <button type="button" role="menuitem" onClick={event => { onManage(); close(event); }}
          className="flex min-h-9 w-full items-center rounded-lg px-3 text-left text-[12px] text-foreground hover:bg-muted/50">
          Manage plugin
        </button> : null}
        {onConnect ? <button type="button" role="menuitem" onClick={event => { onConnect(); close(event); }}
          className="flex min-h-9 w-full items-center rounded-lg px-3 text-left text-[12px] text-foreground hover:bg-muted/50">
          Connect
        </button> : null}
        {onDisconnect ? <button type="button" role="menuitem" onClick={event => { onDisconnect(); close(event); }}
          className="flex min-h-9 w-full items-center rounded-lg px-3 text-left text-[12px] text-foreground hover:bg-muted/50">
          Disconnect
        </button> : null}
        {onRemove ? <button type="button" role="menuitem" onClick={event => { onRemove(); close(event); }}
          className="flex min-h-9 w-full items-center rounded-lg px-3 text-left text-[12px] text-[var(--settings-danger-ink)] hover:bg-muted/50">
          Uninstall
        </button> : null}
        {onDownload || onUploadVersion ? <div role="separator" className="my-1 h-px bg-border/70"/> : null}
        {onDownload ? <button type="button" role="menuitem" onClick={event => { onDownload(); close(event); }}
          className="flex min-h-9 w-full items-center rounded-lg px-3 text-left text-[12px] text-foreground hover:bg-muted/50">
          Download ZIP
        </button> : null}
        {onUploadVersion ? <label role="menuitem" tabIndex={0}
          className="flex min-h-9 w-full cursor-pointer items-center rounded-lg px-3 text-left text-[12px] text-foreground hover:bg-muted/50">
          Upload new version
          <input type="file" accept=".zip,.json,application/zip,application/json" className="sr-only" tabIndex={-1}
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              const details = event.currentTarget.closest("details");
              event.currentTarget.value = "";
              details?.removeAttribute("open");
              if (file) onUploadVersion(file);
            }}/>
        </label> : null}
        {onDelete ? <button type="button" role="menuitem" onClick={event => { onDelete(); close(event); }}
          className="flex min-h-9 w-full items-center rounded-lg px-3 text-left text-[12px] text-[var(--settings-danger-ink)] hover:bg-muted/50">
          Delete plugin
        </button> : null}
      </div>
    </details>
  );
}

/** Plugin detail lives in the Settings content area, not a second drawer over the workspace. */
export function PluginDetailPage({open,title,description,onBack,children,agentProfile=false}:{
  open:boolean; title:string; description?:string; onBack:()=>void; children:ReactNode; agentProfile?:boolean;
}) {
  const pageRef=useRef<HTMLElement>(null);
  useEffect(()=>{if(open)pageRef.current?.focus();},[open]);
  if (!open) return null;
  return <section ref={pageRef} tabIndex={-1} aria-label={(agentProfile ? "Agent profile: " : "Plugin details: ") + title}
    data-plugin-detail={!agentProfile ? "true" : undefined}
    className={cx("mx-auto w-full max-w-3xl space-y-6 pb-12", agentProfile && "agent-profiles")}>
    <div className={agentProfile ? "agent-profile-lead space-y-3" : "space-y-6"}>
      <nav aria-label={agentProfile ? "Agent profile navigation" : "Plugin breadcrumb"} className="flex items-center gap-2 text-[12px] text-muted-foreground">
        {agentProfile
          ? <button type="button" onClick={onBack} className="agent-profile-back"><ChevronLeft className="size-5" aria-hidden="true"/><span className="text-sm font-medium">Back to agents</span></button>
          : <button type="button" onClick={onBack} className="min-h-9 rounded-lg px-2 transition hover:bg-muted/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30">Plugins</button>}
        {!agentProfile && <ChevronRight className="size-3.5"/>}
        <span className="truncate text-foreground">{agentProfile ? "Agents" : title}</span>
      </nav>
      {!agentProfile&&<header className="border-b border-border/65 pb-4">
        <h2 className={cx("font-semibold tracking-[-0.03em] text-foreground", agentProfile ? "text-[31px]" : "text-[21px]")}>{title}</h2>
        {description ? <p className="mt-1 text-[12px] leading-5 text-muted-foreground">{description}</p>:null}
      </header>}
    </div>
    {children}
  </section>;
}

/**
 * Installed state comes exclusively from SettingsSnapshot/plugins (the host's
 * real registry). Discoverable entries come from an operator-configured,
 * manifest-driven catalog. Neither a discovery card nor D1 installation is
 * proof of a connected, executable tool.
 */
type CustomMcpInput = SettingsMcpRegistrationInput;

function AddMcpServerDialog({open,busy,error,onClose,onAdd}:{
  open:boolean;busy:boolean;error?:string;onClose:()=>void;onAdd:(input:CustomMcpInput)=>Promise<boolean>;
}){
  const [url,setUrl]=useState("");
  const [name,setName]=useState("");
  const [description,setDescription]=useState("");
  const [connectionMode,setConnectionMode]=useState<"server_url"|"tunnel">("server_url");
  const [authMode,setAuthMode]=useState<"oauth"|"none"|"optional">("oauth");
  const [riskAcknowledged,setRiskAcknowledged]=useState(false);
  const [icon,setIcon]=useState<File|null>(null);
  const [advanced,setAdvanced]=useState(false);
  const [validationError,setValidationError]=useState("");
  useEffect(()=>{if(!open)setIcon(null);},[open]);
  useEffect(()=>{
    if(!open)return;
    const handleKey=(event:KeyboardEvent)=>{if(event.key==="Escape"&&!busy)onClose();};
    window.addEventListener("keydown",handleKey);
    return ()=>window.removeEventListener("keydown",handleKey);
  },[open,busy,onClose]);
  if(!open)return null;
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setValidationError("");
    if(!riskAcknowledged){setValidationError("Acknowledge the server trust notice before continuing.");return;}
    let parsed:URL;
    try{parsed=new URL(url.trim());}catch{setValidationError("Enter a valid public HTTPS endpoint.");return;}
    if(parsed.protocol!=="https:"||!parsed.hostname.includes(".")){
      setValidationError("Enter a public HTTPS endpoint. Localhost and private-network addresses are not reachable from AgentSam.");return;
    }
    await onAdd({url:parsed.toString(),name:name.trim()||undefined,description:description.trim()||undefined,
      authMode,connectionMode,riskAcknowledged:true,...(icon?{icon}:{})});
  }
  const inputClass="h-10 w-full rounded-xl border border-border bg-background/70 px-3 text-[12px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-foreground/45 focus-visible:ring-2 focus-visible:ring-foreground/10";
  return <div className="fixed inset-0 z-[120] grid place-items-center bg-black/60 p-3 backdrop-blur-sm" onMouseDown={event=>{if(event.target===event.currentTarget&&!busy)onClose();}}>
    <section role="dialog" aria-modal="true" aria-labelledby="add-custom-mcp-title" aria-describedby="add-custom-mcp-description"
      className="flex max-h-[min(92dvh,820px)] w-full max-w-[620px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border/70 px-5 py-4 sm:px-6">
        <div className="min-w-0"><h2 id="add-custom-mcp-title" className="text-[17px] font-semibold tracking-[-0.025em]">Add custom MCP server</h2><p id="add-custom-mcp-description" className="mt-1 text-[11px] leading-5 text-muted-foreground">Register a remote MCP server as an account-owned AgentSam plugin.</p></div>
        <Tooltip text="Close dialog"><button type="button" onClick={onClose} disabled={busy} aria-label="Close dialog" className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"><X className="size-4"/></button></Tooltip>
      </header>
      <form id="add-custom-mcp-form" onSubmit={submit} className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
        <div className="space-y-4">
          <IconDropzone file={icon} label="Icon (optional)" onFile={setIcon} disabled={busy}/>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1.5"><span className="text-[11px] font-medium text-foreground">Name</span><input className={inputClass} value={name} onChange={event=>setName(event.target.value)} maxLength={80} placeholder="Custom Tool"/></label>
            <label className="space-y-1.5"><span className="text-[11px] font-medium text-foreground">Description <span className="font-normal text-muted-foreground">(optional)</span></span><input className={inputClass} value={description} onChange={event=>setDescription(event.target.value)} maxLength={400} placeholder="Explain what it does in a few words"/></label>
          </div>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[11px] font-medium text-foreground">Connection</span><div className="inline-flex rounded-xl border border-border bg-muted/30 p-1" role="group" aria-label="Connection type">
              <button type="button" onClick={()=>setConnectionMode("server_url")} aria-pressed={connectionMode==="server_url"} className={cx("rounded-lg px-3 py-1.5 text-[10px] font-medium transition",connectionMode==="server_url"?"bg-background text-foreground shadow-sm":"text-muted-foreground hover:text-foreground")}>Server URL</button>
              <button type="button" onClick={()=>setConnectionMode("tunnel")} aria-pressed={connectionMode==="tunnel"} className={cx("rounded-lg px-3 py-1.5 text-[10px] font-medium transition",connectionMode==="tunnel"?"bg-background text-foreground shadow-sm":"text-muted-foreground hover:text-foreground")}>Tunnel</button>
            </div></div>
            <input type="url" required className={inputClass} value={url} onChange={event=>setUrl(event.target.value)} placeholder="https://example.com/mcp" autoComplete="url"/>
          </div>
          <div className="space-y-2">
            <label htmlFor="custom-mcp-auth" className="text-[11px] font-medium text-foreground">Authentication</label>
            <select id="custom-mcp-auth" value={authMode} onChange={event=>setAuthMode(event.target.value as typeof authMode)} className={inputClass}>
              <option value="oauth">OAuth</option>
              <option value="none">No authentication</option>
              <option value="optional">OAuth or no authentication</option>
            </select>
            <p className="text-[10px] leading-4 text-muted-foreground">{authMode==="oauth"?"AgentSam discovers the server's protected-resource and authorization metadata, then uses the shared OAuth 2.1 PKCE broker.":authMode==="none"?"Use only when the endpoint is intentionally unauthenticated and protected by its own network controls. Write tools still require approval.":"AgentSam uses OAuth when valid protected-resource metadata is advertised. It falls back to no-auth only when the server explicitly has no OAuth resource metadata."}</p>
          </div>
          <div className="rounded-xl border border-border/70 bg-muted/10">
            <button type="button" onClick={()=>setAdvanced(value=>!value)} aria-expanded={advanced} className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left"><span><span className="block text-[11px] font-medium">Advanced OAuth settings</span><span className="mt-0.5 block text-[10px] text-muted-foreground">Review discovered OAuth settings or enter them manually, then set default scopes</span></span><ChevronDown className={cx("size-4 text-muted-foreground transition",advanced&&"rotate-180")}/></button>
            {advanced?<div className="border-t border-border/70 px-3 py-3 text-[10px] leading-5 text-muted-foreground">OAuth metadata and scopes are discovered from the server using the MCP authorization standards. AgentSam validates the advertised issuer and resource, rejects redirects and cross-origin metadata, and keeps OAuth credentials in the server-side vault. Manual issuer overrides are intentionally not accepted in this form.</div>:null}
          </div>
          <div className="rounded-xl border border-border bg-muted/20 p-3">
            <div className="flex items-start gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--settings-warning-ink)]"/><div className="min-w-0"><p className="text-[11px] font-medium text-foreground">Custom MCP servers introduce risk</p><p className="mt-1 text-[10px] leading-4 text-muted-foreground">A server can receive information sent to its tools and return untrusted content. Plugin scopes define what the server may do; account-wide execution policy—not individual tool flags—controls whether calls run automatically or require approval.</p></div></div>
          </div>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-muted/20 p-3">
            <input type="checkbox" checked={riskAcknowledged} onChange={event=>setRiskAcknowledged(event.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--settings-accent)]"/>
            <span className="min-w-0"><span className="block text-[11px] font-medium text-foreground">I trust this server and want to continue</span><span className="mt-1 block text-[10px] leading-4 text-muted-foreground">Only connect to servers you trust. Keep sensitive information out of tool calls unless you intend to share it with this provider.</span></span>
          </label>
          {validationError||error?<p role="alert" className="rounded-lg border border-red-400/25 bg-red-400/[0.06] p-3 text-[11px] text-[var(--settings-danger-ink)]">{validationError||error}</p>:null}
        </div>
      </form>
      <footer className="flex shrink-0 flex-col-reverse gap-2 border-t border-border/70 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <span className="text-[10px] text-muted-foreground">Added servers are account-owned plugins.</span>
        <div className="flex items-center justify-end gap-2"><button type="button" onClick={onClose} disabled={busy} className="h-9 rounded-lg border border-border px-3.5 text-[11px] text-foreground hover:bg-muted disabled:opacity-40">Cancel</button>
          <button type="submit" form="add-custom-mcp-form" disabled={busy||!url.trim()||!riskAcknowledged} className="inline-flex h-9 items-center gap-2 rounded-lg bg-foreground px-4 text-[11px] font-semibold text-background hover:opacity-90 disabled:opacity-40">{busy?"Adding…":"Create as a plugin"}<ArrowUpRight className="size-3.5"/></button></div>
      </footer>
    </section>
  </div>;
}

export type ProviderPluginDetailRenderer = (plugin: SettingsPlugin, onChanged: () => Promise<void>) => ReactNode | null;

export function PluginCustomizeView({
  plugins: allPlugins,
  pluginsError,
  host,
  onChanged,
  renderPluginDetail,
  initialPluginKey,
  mcpOnly = false,
}: {
  plugins: SettingsPlugin[];
  pluginsError?: string | null;
  host: SettingsHost;
  onChanged: () => Promise<void>;
  renderPluginDetail?: ProviderPluginDetailRenderer;
  initialPluginKey?: string;
  /** The MCPs view is this same view limited to MCP servers, plus add-by-URL. */
  mcpOnly?: boolean;
}) {
  const plugins = useMemo(() => mcpOnly ? allPlugins.filter(plugin => plugin.kind === "mcp") : allPlugins, [allPlugins, mcpOnly]);
  const [catalog, setCatalog] = useState<SettingsPluginDiscovery | null>(null);
  const [darkTheme, setDarkTheme] = useState(() => typeof document === "undefined" || document.documentElement.dataset.theme !== "light");
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const root = document.documentElement;
    const syncTheme = () => setDarkTheme(root.dataset.theme !== "light");
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  const [loading, setLoading] = useState(Boolean(host.discoverPlugins));
  const catalogRequest = useRef(0);
  const [catalogError, setCatalogError] = useState("");
  const [focusedPluginId,setFocusedPluginId] = useState<string | null>(null);
  const [workspace,setWorkspace] = useState<{pluginKey:string;contextTool:string;result:unknown}|null>(null);
  const [workspaceError,setWorkspaceError] = useState("");
  const [workspaceBusy,setWorkspaceBusy] = useState(false);
  const [gitRepositories,setGitRepositories] = useState<SettingsPluginRepository[] | null>(null);
  const [gitRepositoriesError,setGitRepositoriesError] = useState("");
  const [gitRepositoriesBusy,setGitRepositoriesBusy] = useState(false);
  const [gitRepositoriesHasMore,setGitRepositoriesHasMore] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    if (initialPluginKey && /^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(initialPluginKey)) return initialPluginKey;
    if (typeof window === "undefined") return null;
    const key = new URLSearchParams(window.location.search).get("plugin");
    return key && /^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(key) ? key : null;
  });
  useEffect(() => {
    if (initialPluginKey && /^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(initialPluginKey)) setSelectedKey(initialPluginKey);
  }, [initialPluginKey]);
  // ?page=settings opens the plugin's settings page (About + Manage app) instead of its details.
  const [settingsPage, setSettingsPage] = useState<boolean>(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("page") === "settings");
  const [toolsFor, setToolsFor] = useState<SettingsPlugin | null>(null);
  // Keep ?plugin=<key>&page=settings in step with the open plugin so every plugin has a shareable URL and Back works.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const wantPage = selectedKey && settingsPage ? "settings" : null;
    if ((url.searchParams.get("plugin") || null) !== selectedKey || (url.searchParams.get("page") || null) !== wantPage) {
      if (selectedKey) url.searchParams.set("plugin", selectedKey); else url.searchParams.delete("plugin");
      if (wantPage) url.searchParams.set("page", wantPage); else url.searchParams.delete("page");
      window.history.pushState(window.history.state, "", url.pathname + url.search + url.hash);
    }
  }, [selectedKey, settingsPage]);
  useEffect(() => {
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      const key = params.get("plugin");
      setSelectedKey(key && /^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(key) ? key : null);
      setSettingsPage(params.get("page") === "settings");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const [searchTerm, setSearchTerm] = useState("");
  type DirectoryTab = "public" | "personal" | "builtin";
  // ?directoryTab=personal|builtin keeps the gallery tab shareable; Public is the default and needs no parameter.
  const [directoryTab, setDirectoryTab] = useState<DirectoryTab>(() => {
    if (typeof window === "undefined") return "public";
    const tab = new URLSearchParams(window.location.search).get("directoryTab");
    return tab === "personal" || tab === "builtin" ? tab : "public";
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const wanted = directoryTab === "public" ? null : directoryTab;
    if ((url.searchParams.get("directoryTab") || null) === wanted) return;
    if (wanted) url.searchParams.set("directoryTab", wanted); else url.searchParams.delete("directoryTab");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [directoryTab]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, updateNotice] = useState("");
  const [noticeTone, setNoticeTone] = useState<"neutral" | "success" | "warning" | "error">("neutral");
  function setNotice(message: string, tone: typeof noticeTone = "neutral") {
    updateNotice(message);
    setNoticeTone(tone);
  }
  const [customMcpOpen,setCustomMcpOpen]=useState(false);
  const discovered = catalog?.plugins || [];
  const platformDefinitions = useMemo(() => (catalog?.platformPlugins || []).filter(plugin => !mcpOnly || plugin.kind === "mcp"), [catalog, mcpOnly]);
  const installed = plugins.find(plugin => plugin.id === selectedKey || plugin.pluginKey === selectedKey) ?? null;
  const selectedCatalog = discovered.find(plugin =>
    plugin.pluginKey === selectedKey || plugin.pluginKey === installed?.pluginKey
  ) ?? null;
  const selectedPlatform = platformDefinitions.find(plugin =>
    plugin.pluginKey === selectedKey || plugin.pluginKey === installed?.pluginKey
  ) ?? null;
  const selected = selectedCatalog || installed;
  const name = selectedCatalog?.name || installed?.name || selectedPlatform?.name || "Plugin";
  const details = selectedCatalog?.description || installed?.subtitle || selectedPlatform?.description || "";

  const publicEntries = useMemo<PluginGalleryEntry[]>(() => {
    const catalogByKey = new Map(discovered.map(plugin => [plugin.pluginKey, plugin]));
    const platformByKey = new Map(platformDefinitions.map(plugin => [plugin.pluginKey, plugin]));
    const keys = [
      ...platformDefinitions.map(plugin => plugin.pluginKey),
      ...discovered.map(plugin => plugin.pluginKey).filter(key => !platformByKey.has(key)),
    ];
    return keys.map(pluginKey => {
      const catalogPlugin = catalogByKey.get(pluginKey) || null;
      const platformPlugin = platformByKey.get(pluginKey) || null;
      const displayName = catalogPlugin?.name || platformPlugin?.name || pluginKey;
      return {
        pluginKey,
        name: displayName,
        subtitle: catalogPlugin?.subtitle || platformPlugin?.description || "",
        description: catalogPlugin?.description || platformPlugin?.description || "",
        publisher: catalogPlugin?.publisher || platformPlugin?.provider || "AgentSam",
        provider: platformPlugin?.provider || "",
        category: catalogPlugin?.category || platformPlugin?.category || "Other",
        keywords: catalogPlugin?.keywords || [],
        capabilities: catalogPlugin?.capabilities || platformPlugin?.capabilities || [],
        iconUrl: catalogPlugin?.iconUrl || platformPlugin?.iconUrl || null,
        iconDarkUrl: platformPlugin?.iconDarkUrl || null,
        iconAlt: platformPlugin?.iconAlt || displayName + " icon",
        iconFit: platformPlugin?.iconFit || "contain",
        catalog: catalogPlugin,
        platform: platformPlugin,
      };
    });
  }, [discovered, platformDefinitions]);

  const filteredPublicEntries = useMemo(() => {
    const needle = searchTerm.trim().toLowerCase();
    return publicEntries.filter(entry => !needle || [
      entry.name, entry.pluginKey, entry.subtitle, entry.description, entry.publisher,
      entry.provider, entry.category, ...entry.keywords, ...entry.capabilities,
    ].some(value => String(value || "").toLowerCase().includes(needle)));
  }, [publicEntries, searchTerm]);

  // Built-ins are the workspace tools that ship inside AgentSam (Files, Terminal, Canvas, …). They are
  // not something to browse and install, so they live in their own tab instead of the public gallery.
  // The flag comes from the plugin row (built_in). Apps have their own Settings tab, so they are not listed here.
  const isBuiltinEntry = (entry: PluginGalleryEntry) => entry.platform?.builtIn === true;
  const groupedPublicEntries = useMemo(
    () => groupPluginGalleryEntries(
      filteredPublicEntries.filter(entry => entry.platform?.surface !== "app" && isBuiltinEntry(entry) === (directoryTab === "builtin")),
      entry => directoryTab === "builtin" ? "Built into AgentSam" : pluginCategoryLabel(entry.category),
    ).sort((x, y) => pluginCategoryRank(x.label) - pluginCategoryRank(y.label)),
    [filteredPublicEntries, directoryTab],
  );

  const filteredInstalled = useMemo(() => {
    const needle = searchTerm.trim().toLowerCase();
    return plugins.filter(plugin => !needle || [
      plugin.name, plugin.subtitle, plugin.providerKey, plugin.pluginKey, ...plugin.capabilities,
    ].some(value => value.toLowerCase().includes(needle)));
  }, [plugins, searchTerm]);

  const isConnected = (row: SettingsPlugin | null | undefined) => Boolean(
    row?.setupStatus === "connected" && row.enabled &&
    !["auth_error", "unhealthy", "unreachable"].includes(row.healthStatus) &&
    (row.installationKey !== "catalog-v1" || row.toolCount > 0)
  );

  const installedCards = filteredInstalled.filter((plugin) => {
    const peers = filteredInstalled.filter((other) => other.pluginKey === plugin.pluginKey);
    const lead = peers.find(isConnected) ?? peers[0];
    // Every installation of a plugin shares the plugin id, so compare the row itself.
    return lead === plugin;
  });

  const groupedInstalledCards = useMemo(
    () => groupPluginGalleryEntries(installedCards, plugin => pluginCategoryLabel(plugin.category)),
    [installedCards],
  );

  const iconUrlFor = (plugin: { iconUrl?: string | null; iconDarkUrl?: string | null }) =>
    darkTheme ? plugin.iconDarkUrl || plugin.iconUrl || null : plugin.iconUrl || plugin.iconDarkUrl || null;
  const selectPlugin = (key: string) => {
    setSelectedKey(key);
    setGitRepositories(null);
    setGitRepositoriesError("");
    setGitRepositoriesHasMore(false);
    setActionError("");
    setNotice("");
  };
  async function readGitRepositories(pluginId: string) {
    setGitRepositoriesBusy(true);
    setGitRepositoriesError("");
    try {
      if (!host.listPluginRepositories) throw new Error("GitHub repository browsing is not available on this host.");
      const result=await host.listPluginRepositories(pluginId);
      setGitRepositories(result.repositories);
      setGitRepositoriesHasMore(result.hasMore);
    } catch (error) {
      setGitRepositories(null);
      setGitRepositoriesError(error instanceof Error ? error.message : "Unable to access your GitHub repositories.");
    } finally {
      setGitRepositoriesBusy(false);
    }
  }

  function hasWorkspace(row?: SettingsPlugin | null) {
    return row?.uiDestination === "brand" || row?.uiDestination === "campaign";
  }
  async function openWorkspace(id:string) {
    if (!hasWorkspace(plugins.find(item => item.id === id))) return;
    setFocusedPluginId(id);
    setWorkspace(null);
    setWorkspaceBusy(true);
    setWorkspaceError("");
    try {
      if(!host.readPluginWorkspace)throw new Error("Plugin workspace is unavailable on this host.");
      const brandSlug = typeof window === "undefined" ? undefined : new URLSearchParams(window.location.search).get("brand") || undefined;
      setWorkspace(await host.readPluginWorkspace(id, { brandSlug }));
    }catch(error){
      setWorkspaceError(error instanceof Error?error.message:"Unable to read the connected workspace.");
    }finally{
      setWorkspaceBusy(false);
    }
  }

  async function refresh() {
    const request = ++catalogRequest.current;
    if (!host.discoverPlugins) {
      setCatalogError("The plugin directory is unavailable on this host.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setCatalogError("");
    try {
      const result = await host.discoverPlugins();
      if (request !== catalogRequest.current) return;
      setCatalog(result);
      if (result.errors?.length) {
        setCatalogError("Some plugins couldn't be loaded.");
      }
      if (!result.configuredSources && !(result.platformPlugins || []).length) {
        setCatalogError("The plugin directory is unavailable.");
      }
    } catch {
      if (request === catalogRequest.current) setCatalogError("Couldn't load the plugin directory.");
    } finally {
      if (request === catalogRequest.current) setLoading(false);
    }
  }
  useEffect(() => { void refresh(); return () => { catalogRequest.current++; }; }, [host]);

  async function run<T>(operation: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const result=await operation();
      await onChanged();
      await refresh();
      return result;
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "plugin_action_failed");
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  /** Lifecycle actions for an installed plugin; each appears only when the host supports it and the rules allow it. */
  function lifecycleActions(plugin: SettingsPlugin) {
    const uninstall = host.uninstallPlugin ?? host.removeCatalogPlugin;
    const owned = plugin.ownedByAccount === true;
    return {
      onRemove: plugin.installationKey === "catalog-v1" && uninstall
        ? () => {
            if (!window.confirm(`Uninstall ${plugin.name}? ${owned ? "Its connection and tools are removed; you can reconnect it later." : "It is removed from your account; you can install it again from the gallery."}`)) return;
            void run(() => uninstall(plugin.id));
          }
        : undefined,
      onDownload: host.downloadPluginPackage ? () => void run(() => host.downloadPluginPackage!(plugin.id)) : undefined,
      onUploadVersion: owned && host.uploadPluginVersion
        ? (file: File) => void run(async () => {
            const result = await host.uploadPluginVersion!(plugin.id, file);
            setNotice(`${plugin.name} updated to version ${result.version}.`);
          })
        : undefined,
      onDelete: owned && host.deletePlugin
        ? () => {
            if (!window.confirm(`Delete ${plugin.name}? This removes the plugin definition, its connection and its tools for good.`)) return;
            void run(async () => { await host.deletePlugin!(plugin.id); setSelectedKey(null); });
          }
        : undefined,
    };
  }
  async function addCustomMcp(input:CustomMcpInput):Promise<boolean>{
    if(!host.registerMcpServer)return false;
    const result=await run(()=>host.registerMcpServer!(input));
    if(!result)return false;
    setDirectoryTab("personal");setSearchTerm("");setSelectedKey(result.pluginKey);setCustomMcpOpen(false);
    setNotice(result.status==="unreachable"
      ?"MCP server added, but its endpoint did not respond. Review the endpoint and run a health check."
      :result.status==="requires_connection"
        ?"MCP server added. Complete OAuth before its tools can be enabled."
        :`MCP server connected and ${result.registeredTools??0} tools discovered. It remains disabled until you enable it.`);
    return true;
  }

  async function copyText(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(label + " copied");
    } catch {
      setActionError("Clipboard unavailable; select and copy the text directly.");
    }
  }

  // Native/API OAuth connectors use provider-backed operations, not MCP tool rows.
  // Only remote catalog MCP products require tool registration to be considered runnable.
  const isRunnable = (row: SettingsPlugin | null | undefined) => Boolean(
    row?.setupStatus === "connected" && row.enabled && row.toolCount > 0 && row.healthStatus === "healthy"
  );
  const pendingWorkspaceDeepLink = useRef<string|null>(typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("plugin"));
  useEffect(() => {
    const key = pendingWorkspaceDeepLink.current;
    if(!key)return;
    const row = plugins.find(item=>item.pluginKey === key || item.id === key);
    if(!row || !isConnected(row))return;
    pendingWorkspaceDeepLink.current = null;
    if (hasWorkspace(row) && !settingsPage) void openWorkspace(row.id);
  }, [plugins]);
  function iconFor(plugin: { name: string; keywords?: string[] }, size = "size-6") {
    const signal = [plugin.name, ...(plugin.keywords ?? [])].join(" ").toLowerCase();
    if (/brand|identity|design|creative|blender|freecad|cad/.test(signal)) return <Palette className={size}/>;
    if (/campaign|marketing|promotion|sales|growth/.test(signal)) return <Megaphone className={size}/>;
    if (/cloudflare|cloud|workers/.test(signal)) return <Cloud className={size}/>;
    if (/gmail|mail|resend|message|notification/.test(signal)) return <Bell className={size}/>;
    if (/drive|file|storage/.test(signal)) return <FolderOpen className={size}/>;
    if (/github|developer|docker|terminal|code/.test(signal)) return <Code2 className={size}/>;
    if (/browser|web|network/.test(signal)) return <Globe2 className={size}/>;
    if (/database|sql/.test(signal)) return <Database className={size}/>;
    if (/workspace|agent|goal/.test(signal)) return <Bot className={size}/>;
    return <Plug className={size}/>;
  }
  const anySelected = Boolean(selected || selectedPlatform);
  const providerDetail = installed ? renderPluginDetail?.(installed, onChanged) ?? null : null;

  const focusedPlugin=plugins.find(item=>item.id===focusedPluginId);
  if(focusedPlugin && hasWorkspace(focusedPlugin)) {
    const result=workspace?.result;
    const envelope=result && typeof result==="object" && !Array.isArray(result)
      ? result as Record<string,unknown>:null;
    const data=envelope?.data && typeof envelope.data==="object"
      ? envelope.data as Record<string,unknown>:envelope;
    const briefs=Array.isArray(data?.briefs)?data.briefs:[];
    const concepts=Array.isArray(data?.concepts)?data.concepts:[];
    const isBrand=focusedPlugin.uiDestination==="brand";
    return (
      <section className="space-y-5 pb-8" aria-label={focusedPlugin.name+" workspace"}>
        <button type="button" onClick={()=>{setFocusedPluginId(null);setWorkspace(null);}}
          className="inline-flex items-center gap-2 rounded-lg px-2 py-2 text-[12px] text-muted-foreground hover:bg-muted/25 hover:text-foreground">
          <ChevronRight className="size-4 rotate-180"/> Back to plugins
        </button>
        <header className="flex items-start gap-3 border-b border-border/70 pb-5">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-border/80 bg-muted/25">
            {iconUrlFor(focusedPlugin) ? <img src={iconUrlFor(focusedPlugin)!} alt="" className="size-10 object-contain"/> : iconFor(focusedPlugin)}
          </div>
          <div className="min-w-0">
            <h2 className="text-xl font-semibold">{isBrand?"Brand workspace":"Campaign workspace"}</h2>
            <p className="text-[12px] text-muted-foreground">
              {isBrand?"Approved brand identity, supporting evidence and saved contract.":"Briefs, campaign concepts and plans for this authorized workspace."}
            </p>
            <span className="mt-2 inline-block text-[10px] text-[var(--settings-success-ink)]">Connected · {focusedPlugin.toolCount} registered tools</span>
          </div>
          <span className="ml-auto"><Tooltip text="Refresh workspace"><button type="button" disabled={workspaceBusy} onClick={()=>void openWorkspace(focusedPlugin.id)}
            className="rounded-lg border border-border p-2 text-muted-foreground hover:text-foreground" aria-label="Refresh workspace">
            <RefreshCw className={cx("size-4",workspaceBusy&&"animate-spin")}/>
          </button></Tooltip></span>
        </header>
        {workspaceBusy ? <p className="text-[12px] text-muted-foreground">Reading your authorized plugin workspace…</p> : null}
        {workspaceError ? <p role="alert" className="rounded-xl border border-amber-500/30 p-4 text-[12px] text-[var(--settings-warning-ink)]">
          {workspaceError}. Reconnect the plugin or verify the registered context tool.
        </p> : null}
        {workspace && !workspaceError ? (isBrand ? <BrandPluginWorkspace
          data={data}
          onCreateBrand={host.createBrand ? input=>host.createBrand!(input) : undefined}
          onUpdateBrand={host.updateBrand ? (slug,input)=>host.updateBrand!(slug,input) : undefined}
          onRefresh={()=>openWorkspace(focusedPlugin.id)}
        /> :
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <article className="rounded-xl border border-border/70 bg-muted/15 p-4">
                <p className="text-[11px] text-muted-foreground">Workspace</p>
                <p className="mt-1 break-all text-[12px] font-medium">{String(data?.workspaceId||(data?.workspace as Record<string,unknown>|undefined)?.display_name||"Account workspace")}</p>
              </article>
              <article className="rounded-xl border border-border/70 bg-muted/15 p-4">
                <p className="text-[11px] text-muted-foreground">Saved briefs</p>
                <p className="mt-1 text-lg font-semibold">{briefs.length}</p>
              </article>
              <article className="rounded-xl border border-border/70 bg-muted/15 p-4">
                <p className="text-[11px] text-muted-foreground">Concepts</p>
                <p className="mt-1 text-lg font-semibold">{concepts.length}</p>
              </article>
            </div>
            <>
                <section className="space-y-3" aria-label="Campaign briefs">
                  <h3 className="text-[14px] font-semibold">Campaign briefs</h3>
                  {briefs.length ? briefs.map((item,index)=>{
                    const entry=(item && typeof item==="object")?item as Record<string,unknown>:{};
                    const brief=(entry.brief && typeof entry.brief==="object")?entry.brief as Record<string,unknown>:{};
                    return <details key={String(entry.id||index)} className="rounded-xl border border-border/70 bg-muted/10 p-4">
                      <summary className="cursor-pointer text-[12px] font-semibold">{String(brief.title||brief.name||entry.id||"Untitled brief")} <span className="ml-2 text-[10px] text-muted-foreground">{String(entry.status||"draft")}</span></summary>
                      {brief.objective ? <p className="mt-2 text-[11px] text-muted-foreground">{String(brief.objective)}</p>:null}
                      <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words text-[11px]">{JSON.stringify(brief,null,2)}</pre>
                    </details>;
                  }):<p className="rounded-xl border border-dashed border-border p-5 text-[12px] text-muted-foreground">No approved campaign briefs have been saved in this workspace.</p>}
                </section>
                <section className="space-y-3" aria-label="Campaign concepts">
                  <h3 className="text-[14px] font-semibold">Campaign concepts</h3>
                  {concepts.length ? concepts.map((item,index)=>{
                    const entry=(item && typeof item==="object")?item as Record<string,unknown>:{};
                    const concept=(entry.concept && typeof entry.concept==="object")?entry.concept as Record<string,unknown>:{};
                    return <details key={String(entry.id||index)} className="rounded-xl border border-border/70 bg-muted/10 p-4">
                      <summary className="cursor-pointer text-[12px] font-semibold">{String(concept.title||concept.name||entry.id||"Untitled concept")} <span className="ml-2 text-[10px] text-muted-foreground">{String(entry.status||"draft")}</span></summary>
                      <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words text-[11px]">{JSON.stringify(concept,null,2)}</pre>
                    </details>;
                  }):<p className="rounded-xl border border-dashed border-border p-5 text-[12px] text-muted-foreground">No campaign concepts have been saved yet.</p>}
                </section>
              </>
            <p className="text-[10px] text-muted-foreground">Source: {workspace.contextTool} via your authorized MCP connection. Workspace records are separate from chats and projects.</p>
          </div>
        ):null}
      </section>
    );
  }

  return (
    <>
      {!anySelected ? (
        <section className="mx-auto w-full max-w-[860px] space-y-6 pb-10" aria-label="Plugin directory">
          <header className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
            <div className="space-y-1">
              <h2 className="text-[22px] font-semibold tracking-[-0.035em] text-foreground">{mcpOnly ? "MCP servers" : "Plugins"}</h2>
              <p className="text-[12px] text-muted-foreground">{mcpOnly ? "Connect any remote MCP server by URL. AgentSam discovers how to sign in." : "Connect plugins to let AgentSam work across your tools."}</p>
            </div>
            <div className="flex w-full items-center gap-2 md:w-auto md:justify-end">
              <label className="relative min-w-0 flex-1 md:w-[230px] md:flex-none">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/>
                <input
                  type="search"
                  aria-label="Search plugins"
                  value={searchTerm}
                  onChange={event => setSearchTerm(event.target.value)}
                  placeholder="Search plugins"
                  className="h-9 w-full rounded-full border border-border bg-muted/15 pl-9 pr-3 text-[12px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-foreground/40 focus-visible:ring-2 focus-visible:ring-foreground/10"
                />
              </label>
              <Tooltip text="Manage personal plugins">
                <button
                  type="button"
                  aria-label="Manage personal plugins"
                  title="Manage personal plugins"
                  onClick={() => { setDirectoryTab("personal"); setSearchTerm(""); }}
                  className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
                >
                  <Settings className="size-4"/>
                </button>
              </Tooltip>
              {mcpOnly && host.registerMcpServer ? (
                <button type="button" onClick={()=>{setActionError("");setCustomMcpOpen(true);}} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-foreground px-3.5 text-[12px] font-medium text-background transition hover:opacity-90"><Plus className="size-3.5"/> Add custom MCP server</button>
              ) : (
                <details className="relative shrink-0">
                  <summary className="inline-flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-full border border-border bg-foreground px-3.5 text-[12px] font-medium text-background transition hover:opacity-90 [&::-webkit-details-marker]:hidden"><Plus className="size-3.5"/> Add <ChevronDown className="size-3.5"/></summary>
                  <div role="menu" aria-label="Add to plugins" className="absolute right-0 top-full z-30 mt-2 min-w-[236px] rounded-2xl border border-border bg-popover p-1.5 shadow-2xl">
                    {host.startPluginCreation ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={event => {
                          event.currentTarget.closest("details")?.removeAttribute("open");
                          host.startPluginCreation?.();
                        }}
                        className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-[12px] transition hover:bg-muted/70"
                      >
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground"><Sparkles className="size-4" /></span>
                        <span className="min-w-0"><span className="block font-semibold text-foreground">Create Plugin</span><span className="mt-0.5 block text-[10px] text-muted-foreground">Build a plugin with AgentSam</span></span>
                      </button>
                    ) : null}
                    <div className="my-1 border-t border-border/70" />
                    <button type="button" role="menuitem" onClick={event => { setDirectoryTab("public"); event.currentTarget.closest("details")?.removeAttribute("open"); }} className="flex min-h-10 w-full items-center rounded-xl px-3 text-left text-[12px] transition hover:bg-muted/50">Browse public plugins</button>
                    <button type="button" role="menuitem" onClick={event => { setDirectoryTab("personal"); event.currentTarget.closest("details")?.removeAttribute("open"); }} className="flex min-h-10 w-full items-center rounded-xl px-3 text-left text-[12px] transition hover:bg-muted/50">My plugins</button>
                    {host.registerMcpServer ? (
                      <button type="button" role="menuitem" onClick={event => { setActionError(""); setCustomMcpOpen(true); event.currentTarget.closest("details")?.removeAttribute("open"); }} className="flex min-h-10 w-full items-center rounded-xl px-3 text-left text-[12px] transition hover:bg-muted/50">Add custom MCP server</button>
                    ) : null}
                  </div>
                </details>
              )}
            </div>
          </header>

          <div role="tablist" aria-label="Plugin directory" className="flex items-center gap-1.5">
            {(["public", "personal", "builtin"] as const).map(tab => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={directoryTab === tab}
                onClick={() => setDirectoryTab(tab)}
                className={cx(
                  "min-h-9 rounded-full px-4 text-[12px] font-medium transition-colors",
                  directoryTab === tab
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                )}
              >
                {tab === "public" ? "Public" : tab === "personal" ? "Personal" : "Built-in"}
              </button>
            ))}
          </div>

          {actionError ? <p role="alert" className="rounded-lg border border-[var(--settings-danger-ink)]/20 px-3 py-2 text-[11px] text-[var(--settings-danger-ink)]">{actionError}</p> : null}
          {notice ? <p role="status" className="text-[11px] text-muted-foreground">{notice}</p> : null}

          {directoryTab !== "personal" ? (
            <div role="tabpanel" className="space-y-7">
              {catalogError ? (
                <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-2.5 text-[11px] text-muted-foreground">
                  <span>{catalogError}</span>
                  <button type="button" onClick={() => void refresh()} className="shrink-0 font-medium text-foreground underline underline-offset-4">Retry</button>
                </div>
              ) : null}
              {loading && !groupedPublicEntries.length ? (
                <p role="status" className="py-8 text-center text-[12px] text-muted-foreground">Loading plugins…</p>
              ) : groupedPublicEntries.length ? (
                groupedPublicEntries.map(group => (
                  <section key={group.label} aria-label={group.label + " plugins"} className="space-y-2">
                    <h3 className="text-[15px] font-medium tracking-[-0.015em] text-foreground">{group.label}</h3>
                    <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
                      {group.items.map(entry => {
                        const accountPlugin = plugins.find(plugin => plugin.pluginKey === entry.pluginKey);
                        const isInstalled = Boolean(accountPlugin || entry.catalog?.installationId || entry.platform?.installed);
                        const canInstallCatalog = !isInstalled && Boolean(entry.catalog && host.installPluginFromCatalog);
                        const canConnectPlatform = !isInstalled && Boolean(entry.platform?.connectable && host.beginPlatformPluginSetup);
                        const showAdd = canInstallCatalog || canConnectPlatform;
                        const connectAction = entry.platform?.connectable && host.beginPlatformPluginSetup && (!accountPlugin || !isConnected(accountPlugin))
                          ? () => void run(() => host.beginPlatformPluginSetup!(entry.platform!))
                          : accountPlugin && !isConnected(accountPlugin) && host.beginPluginSetup
                            ? () => void run(() => host.beginPluginSetup!(accountPlugin.id))
                            : undefined;
                        const disconnectAction = accountPlugin?.setupStatus === "connected" && host.disconnectPlugin
                          ? () => void run(() => host.disconnectPlugin!(accountPlugin.id))
                          : undefined;
                        const removeAction = accountPlugin?.installationKey === "catalog-v1" && host.removeCatalogPlugin
                          ? () => void run(() => host.removeCatalogPlugin!(accountPlugin.id))
                          : undefined;
                        return (
                          <div key={entry.pluginKey} className="group flex min-w-0 items-center gap-2 rounded-xl px-2 py-2.5 transition hover:bg-muted/25">
                            <button
                              type="button"
                              onClick={() => selectPlugin(entry.pluginKey)}
                              aria-label={"View " + entry.name}
                              className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
                            >
                              <PluginGalleryIcon
                                name={entry.name}
                                pluginKey={entry.pluginKey}
                                iconUrl={iconUrlFor(entry)}
                                iconAlt={entry.iconAlt}
                                iconFit={entry.iconFit}
                                fallback={iconFor(entry, "size-5")}
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[13px] font-medium text-foreground">{entry.name}</span>
                                <span className="mt-0.5 block truncate text-[11px] leading-4 text-muted-foreground">{entry.subtitle || entry.description}</span>
                              </span>
                            </button>
                            {showAdd ? (
                              <Tooltip text={canConnectPlatform ? "Connect " + entry.name : "Add " + entry.name}>
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={"Add " + entry.name}
                                  title={canConnectPlatform ? "Connect " + entry.name : "Add " + entry.name}
                                  onClick={() => void run(async () => {
                                    if (canInstallCatalog && host.installPluginFromCatalog) {
                                      await host.installPluginFromCatalog(entry.pluginKey);
                                    } else if (canConnectPlatform && entry.platform && host.beginPlatformPluginSetup) {
                                      await host.beginPlatformPluginSetup(entry.platform);
                                    }
                                  })}
                                  className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted/50 hover:text-foreground disabled:opacity-40"
                                >
                                  <Plus className="size-4"/>
                                </button>
                              </Tooltip>
                            ) : (
                              <PluginOverflowMenu
                                name={entry.name}
                                onManage={() => selectPlugin(entry.pluginKey)}
                                onConnect={connectAction}
                                onDisconnect={disconnectAction}
                                onRemove={removeAction}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))
              ) : catalogError ? null : (
                <div className="py-10 text-center">
                  <p className="text-[13px] text-muted-foreground">No plugins found.</p>
                  {searchTerm ? <button type="button" onClick={() => setSearchTerm("")} className="mt-2 text-[11px] font-medium text-foreground underline underline-offset-4">Clear search</button> : null}
                </div>
              )}
            </div>
          ) : (
            <div role="tabpanel" className="space-y-7">
              {pluginsError ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5 text-[11px] text-muted-foreground">
                  <span>Couldn't load your personal plugins. This does not mean you have no installed plugins.</span>
                  <button type="button" onClick={() => void run(async () => {})} disabled={busy} className="font-medium text-foreground underline underline-offset-4 disabled:opacity-50">Retry</button>
                </div>
              ) : null}
              {groupedInstalledCards.length ? (
                groupedInstalledCards.map(group => (
                  <section key={group.label} className="space-y-2">
                    <h3 className="text-[15px] font-medium tracking-[-0.015em] text-foreground">{group.label}</h3>
                    <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
                      {group.items.map(plugin => (
                        <div key={plugin.id} className="group flex min-w-0 items-center gap-2 rounded-xl px-2 py-2.5 transition hover:bg-muted/25">
                          <button
                            type="button"
                            onClick={() => selectPlugin(plugin.id)}
                            aria-label={"Manage " + plugin.name}
                            className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
                          >
                            <PluginGalleryIcon
                              name={plugin.name}
                              pluginKey={plugin.pluginKey}
                              iconUrl={iconUrlFor(plugin)}
                              iconAlt={plugin.iconAlt}
                              iconFit={plugin.iconFit}
                              fallback={iconFor(plugin, "size-5")}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] font-medium text-foreground">{plugin.name}</span>
                              <span className="mt-0.5 block truncate text-[11px] leading-4 text-muted-foreground">{plugin.subtitle || plugin.pluginKey}</span>
                            </span>
                          </button>
                          <PluginOverflowMenu
                            name={plugin.name}
                            onManage={() => selectPlugin(plugin.id)}
                            onConnect={(() => {
                              const platformPlugin = platformDefinitions.find(entry => entry.pluginKey === plugin.pluginKey);
                              if (platformPlugin?.connectable && host.beginPlatformPluginSetup && !isConnected(plugin)) {
                                return () => void run(() => host.beginPlatformPluginSetup!(platformPlugin));
                              }
                              if (!isConnected(plugin) && host.beginPluginSetup) {
                                return () => void run(() => host.beginPluginSetup!(plugin.id));
                              }
                              return undefined;
                            })()}
                            onDisconnect={plugin.setupStatus === "connected" && host.disconnectPlugin
                              ? () => void run(() => host.disconnectPlugin!(plugin.id))
                              : undefined}
                            {...lifecycleActions(plugin)}
                          />
                        </div>
                      ))}
                    </div>
                  </section>
                ))
              ) : pluginsError ? null : (
                <div className="py-10 text-center">
                  <p className="text-[13px] text-muted-foreground">{searchTerm ? "No installed plugins match this search." : "No personal plugins yet."}</p>
                  {searchTerm ? <button type="button" onClick={() => setSearchTerm("")} className="mt-2 text-[11px] font-medium text-foreground underline underline-offset-4">Clear search</button> : <button type="button" onClick={() => setDirectoryTab("public")} className="mt-2 text-[11px] font-medium text-foreground underline underline-offset-4">Browse public plugins</button>}
                </div>
              )}
            </div>
          )}
        </section>
      ) : null}
      <PluginDetailPage open={anySelected} title={name} description={selectedCatalog?.subtitle || installed?.subtitle || selectedPlatform?.description}
        onBack={()=>{if(settingsPage){setSettingsPage(false);}else{setSelectedKey(null);}setActionError("");setNotice("");}}>
        {selected && settingsPage && installed ? (
          <PluginSettingsPage plugin={installed} host={host} busy={busy} error={actionError} notice={notice} run={run}
            lifecycle={lifecycleActions(installed)} onBack={()=>setSettingsPage(false)}/>
        ) : selected ? (
          <div className="space-y-5">
            <div className="flex items-start gap-3.5">
              <PluginGalleryIcon
                name={name}
                pluginKey={installed?.pluginKey || selectedCatalog?.pluginKey || selectedPlatform?.pluginKey || ""}
                iconUrl={installed ? iconUrlFor(installed) : selectedCatalog?.iconUrl || (selectedPlatform ? iconUrlFor(selectedPlatform) : null)}
                iconAlt={installed?.iconAlt || selectedPlatform?.iconAlt || name + " icon"}
                iconFit={installed?.iconFit || selectedPlatform?.iconFit || "contain"}
                fallback={iconFor({name}, "size-7")}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-[16px] font-semibold tracking-[-0.025em]">{name}</p>
                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <PublisherMark url={selectedCatalog?.publisherIconUrl} className="size-3 text-foreground"/>
                  {selectedCatalog?.publisher || installed?.providerKey || selectedPlatform?.provider || "AgentSam"}</p>
              </div>
              {installed ? <button type="button" onClick={()=>setSettingsPage(true)}
                className="inline-flex h-8 items-center rounded-full border border-border px-3 text-[11px] font-medium hover:bg-muted/50">Settings</button> : null}
              {installed ? <PluginOverflowMenu name={name} {...lifecycleActions(installed)}/> : null}
            </div>

            <p className="text-[12px] leading-[1.8] text-muted-foreground">{details}</p>
            {installed && host.listPluginTools ? (
              <section aria-labelledby="plugin-apps-heading" className="space-y-2">
                <h3 id="plugin-apps-heading" className="text-[13px] font-semibold">Tools <span className="font-normal text-muted-foreground">{installed.toolCount}</span></h3>
                <button type="button" onClick={()=>setToolsFor(installed)}
                  className="flex w-full items-center gap-3 rounded-xl border border-border/70 px-3 py-3 text-left hover:bg-muted/30">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-medium">{installed.name}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{installed.toolCount} registered tool{installed.toolCount===1?"":"s"} · tap to view</span>
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground"/>
                </button>
              </section>
            ) : null}
            <PluginMobileFlow key={selectedKey || name} connectionStatus={installed?.setupStatus==="disabled" ? "Disabled" : installed && isConnected(installed) ? "Connected" : "Set up"} onConnection={() => document.getElementById("plugin-connection-actions")?.scrollIntoView({ behavior: "smooth", block: "center" })}/>


            {selectedCatalog?.toolPermissions?.length ? (
              <section className="space-y-2" aria-label="Published tool permissions">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[12px] font-semibold">Published MCP tools</p>
                  <span className="text-[10px] text-muted-foreground">{selectedCatalog.toolPermissions.length} declared · {installed?.toolCount || 0} registered</span>
                </div>
                <p className="text-[10px] leading-relaxed text-muted-foreground">Review the access requested by this plugin before connecting it.</p>
                <div className="space-y-1.5">
                  {selectedCatalog.toolPermissions.map(tool=>(
                    <div key={tool.id} className="rounded-lg border border-border/80 bg-muted/20 px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 text-[11px] font-medium text-foreground">{tool.title || tool.id}</span>
                        <span className={cx("shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium",tool.readOnly?"bg-muted/40 text-muted-foreground":"border border-border bg-muted/25 text-[var(--settings-warning-ink)]")}>{tool.readOnly?"Read / prepare":"Write"}</span>
                      </div>
                      <p className="mt-1 break-all font-mono text-[9px] text-muted-foreground">{tool.id} · {tool.scopes.join(', ')}</p>
                    </div>
                  ))}
                </div>
              </section>
            ) : installed?.capabilities.length ? (
              <div className="space-y-2"><p className="text-[12px] font-semibold">AgentSam capability lanes</p>
                <p className="text-[10px] leading-relaxed text-muted-foreground">Descriptive metadata for how AgentSam categorizes its {installed.toolCount} tools — not an approval layer. Authorizing this plugin approves its tools.</p>
                <div className="flex flex-wrap gap-1.5">{installed.capabilities.map(capability=><span key={capability} className="rounded-lg border border-border/80 bg-muted/20 px-2.5 py-1.5 text-[10px]">{capability}</span>)}</div>
              </div>
            ) : null}

            {providerDetail ?? (installed?.githubAppInstallations?.length ? (
              <section className="space-y-3" aria-label="GitHub App permissions">
                {installed.githubAppInstallations.map((installation) => (
                  <div key={installation.accountLogin} className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[12px] font-semibold">GitHub App permissions · {Object.keys(installation.permissions).length}</p>
                      <span className="rounded bg-muted/40 px-1.5 py-0.5 text-[9px] font-medium text-muted-foreground">{installation.permissionsStatus === "accepted" ? "Accepted" : "Observed"}</span>
                    </div>
                    <p className="text-[10px] leading-relaxed text-muted-foreground">The actual permissions granted to this App installation by GitHub for {installation.accountLogin} ({installation.repositorySelection} repositories{installation.repositoryCount != null ? ` · ${installation.repositoryCount}` : ""}), not AgentSam's internal tool categories.</p>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(installation.permissions).sort(([a],[b])=>a.localeCompare(b)).map(([name, level]) => (
                        <span key={name} className="rounded-lg border border-border/80 bg-muted/20 px-2.5 py-1.5 text-[10px]">{name} · {level}</span>
                      ))}
                    </div>
                  </div>
                ))}
              </section>
            ) : installed?.providerKey === "github" ? (
              <p className="text-[10px] leading-relaxed text-muted-foreground">GitHub App permission snapshot not synchronized yet.</p>
            ) : null)}

            {installed?.providerKey==="github" && installed.connectionRef && host.listPluginRepositories ? (
              <section aria-label="GitHub repositories" className="space-y-3 border-t border-border/70 pt-5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-[14px] font-semibold">Repositories</h3>
                    <p className="mt-1 text-[11px] text-muted-foreground">Browse repositories available to this connected GitHub installation.</p>
                  </div>
                  <button type="button" disabled={gitRepositoriesBusy} onClick={()=>void readGitRepositories(installed.id)}
                    className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 text-[11px] font-medium hover:bg-muted/30 disabled:opacity-50">
                    <RefreshCw className={cx("size-3.5",gitRepositoriesBusy&&"animate-spin")}/>
                    {gitRepositories?"Refresh":"Load repositories"}
                  </button>
                </div>
                {gitRepositoriesError ? <p role="alert" className="rounded-lg border border-amber-500/30 p-3 text-[12px] text-[var(--settings-warning-ink)]">{gitRepositoriesError}</p>:null}
                {gitRepositoriesBusy ? <p role="status" className="py-3 text-[12px] text-muted-foreground">Checking your GitHub repository access…</p>:null}
                {gitRepositories && !gitRepositoriesBusy ? (
                  gitRepositories.length ? <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/80">
                    {gitRepositories.map(repo=><a key={repo.id} href={repo.htmlUrl} target="_blank" rel="noopener noreferrer"
                      className="flex min-h-[62px] items-center gap-3 px-3 py-2.5 transition-colors hover:bg-muted/25">
                      <FolderOpen className="size-4 shrink-0 text-muted-foreground"/>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12px] font-medium">{repo.fullName}</span>
                        <span className="mt-1 block truncate text-[10px] text-muted-foreground">{repo.private?"Private":"Public"} · {repo.defaultBranch||"No default branch"} · {repo.permissions.push?"Push access":repo.permissions.pull?"Read access":"Access level unavailable"}</span>
                      </span>
                      <ExternalLink className="size-3.5 shrink-0 text-muted-foreground"/>
                    </a>)}
                  </div> : <p className="rounded-xl border border-dashed border-border px-4 py-6 text-[12px] text-muted-foreground">No repositories were returned by GitHub for this connection.</p>
                ) : null}
                {gitRepositoriesHasMore ? <p className="text-[11px] text-muted-foreground">Showing the first 100 repositories. More may be available in GitHub.</p>:null}
              </section>
            ):null}

            {installed?.kind==="oauth" && installed.connectionRef ? (
              <section className="space-y-2" aria-label="Connected accounts">
                <h3 className="text-[14px] font-semibold">Connected account</h3>
                <div className="flex items-center justify-between gap-3 rounded-xl border border-border/80 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-medium">{installed.connectionRef.split(":").slice(1).join(":") || installed.providerKey}</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">{installed.providerKey}</p>
                  </div>
                </div>
              </section>
            ) : null}

            <section className="space-y-2" aria-label="Plugin information">
              <h3 className="text-[14px] font-semibold">Information</h3>
            <div className="overflow-hidden rounded-xl border border-border/80 px-3">
              {selectedCatalog ? <>
                <PreferenceRow label="Developer" description="Publisher of the plugin package." value={selectedCatalog.publisher}/>
                <PreferenceRow label="Version" description="Published plugin manifest version." value={selectedCatalog.version}/>
                <PreferenceRow label="Transport" description="Declared MCP transport protocol." value={selectedCatalog.transport}/>
                <PreferenceRow label="Permissions" description="Connection and authorization requirements." value="OAuth authorization required"/>
                <PreferenceRow label="Tools / skills" description="Tool declarations from the verified catalog; execution requires a valid grant and registered runtime tools." value={selectedCatalog.toolPermissions.length+" declared tools · "+selectedCatalog.skillCount+" packaged skills"}/>
              </> : null}
              {installed ? <>
                <PreferenceRow label="Connection status" description="Recorded connection state for this account." value={installed.setupStatus}/>
                {installed.installationKey==="catalog-v1" || installed.toolCount > 0 ?
                  <PreferenceRow label="MCP tools registered" description="Registry entries for this plugin. Granted permissions determine access." value={String(installed.toolCount)}/>
                  : <PreferenceRow label="Integration" description="Native/provider OAuth connections do not require MCP tool rows. Test an actual provider operation to verify functionality." value="Provider adapter"/>}
                <PreferenceRow label="Authentication" description="Required credential type." value={installed.authType}/>
                {installed.permissionPack ? <>
                  <PreferenceRow label="Permission pack" description={installed.permissionPack.description || "Scopes assigned to this Cloudflare integration."} value={installed.permissionPack.label}/>
                  <PreferenceRow label="Account authorization" description="Scopes returned by Cloudflare and saved to this account connection." value={`${installed.permissionPack.grantedScopeCount} scopes granted`}/>
                  <PreferenceRow label="Pack requirements" description="Only this integration's required scopes determine its connection state." value={`${installed.permissionPack.requiredScopeCount} required · ${installed.permissionPack.missingScopes.length} missing`}/>
                  <PreferenceRow label="Refresh token" description="Used to renew the account connection without another consent prompt." value={installed.permissionPack.refreshTokenAvailable ? "Available" : "Unavailable"}/>
                  {installed.permissionPack.capabilities.length ? <div className="flex flex-wrap gap-1.5 py-2">
                    {installed.permissionPack.capabilities.map(capability=><span key={capability} className="rounded-md border border-border/80 bg-muted/25 px-2 py-1 text-[10px] text-muted-foreground">{capability.replace(/^cloudflare\./," ").replace(/[._-]+/g," ").trim()}</span>)}
                  </div> : null}
                </> : null}
                {!(installed.installationKey==="catalog-v1" && !["connected","disabled"].includes(installed.setupStatus)) && host.setPluginEnabled ?
                  <PreferenceRow label="Enabled" description="Controls participation in the active runtime."
                    trailing={<Toggle label="Enabled" enabled={installed.enabled} onChange={value=>void run(()=>host.setPluginEnabled!(installed.id,value))}/>} />
                  : null}
              </> : null}
            </div>
            </section>

            {selectedCatalog ? (
              <div className="flex flex-wrap gap-2 text-[11px]">
                {([
                  ["Website",selectedCatalog.websiteUrl],
                  ["Privacy",selectedCatalog.privacyUrl],
                  ["Terms",selectedCatalog.termsUrl],
                  ["Support",selectedCatalog.supportUrl],
                ] as const).filter(item=>Boolean(item[1])).map(([label,url])=>
                  <a key={label} href={url || undefined} target="_blank" rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-2 text-muted-foreground hover:text-foreground">{label}<ExternalLink className="size-3"/></a>
                )}
              </div>
            ) : null}
            {actionError ? <div role="alert" className="rounded-lg border border-red-400/30 bg-red-400/10 p-3 text-[11px] text-[var(--settings-danger-ink)]">{actionError}</div> : null}
            {notice ? <div role={noticeTone === "error" ? "alert" : "status"} className={cx(
              "rounded-lg border p-3 text-[11px]",
              noticeTone === "success" ? "border-emerald-400/25 bg-emerald-400/10 text-[var(--settings-success-ink)]"
                : noticeTone === "error" ? "border-red-400/30 bg-red-400/10 text-[var(--settings-danger-ink)]"
                : noticeTone === "warning" ? "border-amber-500/30 bg-amber-500/10 text-[var(--settings-warning-ink)]"
                : "border-border/70 text-muted-foreground",
            )}>{notice}</div> : null}

            {installed?.uiDestination === "runtime" && host.openSettingsUnit ? (
              <button type="button" onClick={()=>host.openSettingsUnit?.("runtime")}
                className="mb-3 flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-foreground text-sm font-medium text-background">
                Open Machines &amp; Runtimes <ChevronRight className="size-4"/>
              </button>
            ) : null}
            {installed && hasWorkspace(installed) && isRunnable(installed) && host.readPluginWorkspace ? (
              <button type="button" onClick={()=>void openWorkspace(installed.id)}
                className="mb-3 flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-violet-600 text-[12px] font-semibold text-white hover:bg-violet-500">
                Open {installed.uiDestination==="brand"?"Brand":"Campaign"} workspace
                <ChevronRight className="size-4"/>
              </button>
            ):null}
            <div id="plugin-connection-actions" tabIndex={-1} className="space-y-2 border-t border-border/70 pt-4">
              {selectedPlatform?.connectable && host.beginPlatformPluginSetup && (!installed || !isConnected(installed)) ? (
                <button type="button" disabled={busy} onClick={() => void run(() => host.beginPlatformPluginSetup!(selectedPlatform))}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-full bg-foreground text-[11px] font-semibold text-background disabled:opacity-40">
                  {installed?.setupStatus === "connected" ? "Reconnect" : "Connect"} <ArrowUpRight className="size-3.5"/>
                </button>
              ) : null}
              {selectedCatalog && !plugins.some(plugin=>plugin.pluginKey===selectedCatalog.pluginKey) && host.installPluginFromCatalog ? (
                <button type="button" disabled={busy} onClick={()=>void run(()=>host.installPluginFromCatalog!(selectedCatalog.pluginKey))}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-foreground text-[12px] font-semibold text-background disabled:opacity-40">
                  <Plus className="size-4"/> Add to Studio
                </button>
              ) : null}
              {!selectedPlatform?.connectable && (installed?.setupUrl || installed?.kind === "oauth" || installed?.installationKey === "catalog-v1") && host.beginPluginSetup ? (
                <button type="button" disabled={busy} onClick={()=>void run(()=>host.beginPluginSetup!(installed.id))}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-full bg-violet-600 text-[11px] font-semibold text-white hover:bg-violet-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300 disabled:opacity-40">
                  {installed.installationKey==="catalog-v1" ? "Connect read-only" :
                    installed.kind!=="oauth" && /^\/(?!\/)/.test(installed.setupUrl||"") ? "Open settings" :
                    installed.setupStatus==="connected"?"Reconnect":"Connect plugin"} <ArrowUpRight className="size-3.5"/>
                </button>
              ) : null}
              {selectedCatalog ? (
                <button type="button" onClick={()=>void copyText(selectedCatalog.endpointUrl,"MCP endpoint")}
                  className="h-10 w-full rounded-full border border-border px-4 text-[11px] font-medium hover:bg-muted">
                  <Copy className="mr-1.5 inline size-3.5"/> Copy MCP endpoint
                </button>
              ) : null}
              {installed?.installationKey==="catalog-v1" && host.removeCatalogPlugin ? (
                <button type="button" disabled={busy} onClick={()=>void run(async()=>{await host.removeCatalogPlugin!(installed.id);setSelectedKey(null);})}
                  className="h-9 w-full text-[11px] text-muted-foreground underline underline-offset-4 hover:text-foreground">
                  Remove installation
                </button>
              ) : null}
              {installed?.kind==="mcp" && installed?.setupStatus==="connected" && host.checkPluginHealth ? (
                <button type="button" disabled={busy}
                  onClick={()=>void run(async()=>{
                    const result=await host.checkPluginHealth!(installed.id);
                    const feedback = pluginHealthFeedback(result);
                    setNotice(feedback.message, feedback.tone);
                  })}
                  className="h-9 w-full rounded-lg border border-border px-4 text-[11px] text-muted-foreground hover:bg-muted">Check connection</button>
              ) : null}
              {(installed?.disconnectUrl || installed?.kind==="oauth" || installed?.installationKey==="catalog-v1") && installed?.setupStatus==="connected" && host.disconnectPlugin ? (
                <button type="button" disabled={busy} onClick={()=>void run(()=>host.disconnectPlugin!(installed.id))}
                  className="h-9 w-full rounded-lg border border-border px-4 text-[11px] text-muted-foreground hover:bg-muted">Disconnect</button>
              ) : null}
            </div>
          </div>
        ) : selectedPlatform ? (
          <div className="space-y-5">
            <div className="flex items-start gap-3.5">
              <PluginGalleryIcon
                name={selectedPlatform.name}
                pluginKey={selectedPlatform.pluginKey}
                iconUrl={iconUrlFor(selectedPlatform)}
                iconAlt={selectedPlatform.iconAlt}
                iconFit={selectedPlatform.iconFit}
                fallback={iconFor({name: selectedPlatform.name}, "size-7")}
              />
              <div className="min-w-0 space-y-1">
                <p className="text-[16px] font-semibold tracking-[-0.025em]">{selectedPlatform.name}</p>
                <p className="text-[11px] text-muted-foreground">{selectedPlatform.provider}</p>
              </div>
            </div>
            <p className="text-[12px] leading-[1.8] text-muted-foreground">{selectedPlatform.description}</p>
            {selectedPlatform.connectable && host.beginPlatformPluginSetup ? (
              <button type="button" disabled={busy}
                onClick={() => void run(() => host.beginPlatformPluginSetup!(selectedPlatform))}
                className="flex h-10 w-full items-center justify-center gap-2 rounded-full bg-foreground text-[12px] font-semibold text-background disabled:opacity-40">
                Connect {selectedPlatform.name}
                <ArrowUpRight className="size-3.5"/>
              </button>
            ) : null}
            <section className="space-y-2" aria-label="Plugin information">
              <h3 className="text-[14px] font-semibold">Information</h3>
              <div className="overflow-hidden rounded-xl border border-border/80 px-3">
                <PreferenceRow label="Category" description="Plugin directory category." value={pluginCategoryLabel(selectedPlatform.category)}/>
                <PreferenceRow label="Provider" description="Service or publisher." value={selectedPlatform.provider}/>
                <PreferenceRow label="Type" description="Registered integration type." value={selectedPlatform.kind}/>
                <PreferenceRow label="Version" description="Registered plugin version." value={selectedPlatform.version}/>
              </div>
            </section>
            {actionError ? <div role="alert" className="rounded-lg border border-red-400/30 bg-red-400/10 p-3 text-[11px] text-[var(--settings-danger-ink)]">{actionError}</div> : null}
            {notice ? <div role="status" className="rounded-lg border border-border/70 p-3 text-[11px] text-muted-foreground">{notice}</div> : null}
          </div>
        ) : null}
      </PluginDetailPage>
      {toolsFor ? <PluginToolsModal plugin={toolsFor} host={host} onClose={()=>setToolsFor(null)}/> : null}
      {host.registerMcpServer?<AddMcpServerDialog open={customMcpOpen} busy={busy} error={actionError}
        onClose={()=>setCustomMcpOpen(false)} onAdd={addCustomMcp}/>:null}
    </>
  );
}
