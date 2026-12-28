import "./agent-profiles.css";
export { AgentProfileHero } from "./agent-profile-hero";
export { AgentInstructionsEditor } from "./agent-instructions-editor";
import { AgentIdentitySurface, type AgentProfileTab } from "./agent-identity-surface";
import { settingsReadWithTimeout, snapshotSettingsWithTimeout } from "./snapshot-timeout";
import { PluginMobileFlow } from "./plugin-mobile-flow";
import { PluginSettingsPage, PluginToolsModal, IconDropzone } from "./plugin-settings-page";
import { SettingsBillingPanel } from "./billing";
import { AccountAvatar, SettingsAccountPanel } from "./account";
import { SettingsDesignSpecSheet } from "./design-spec";
import { BrandPluginWorkspace } from "./brand-workspace";
import { AgentInstructionsEditor } from "./agent-instructions-editor";
import { SettingsStoragePanel } from "./storage";
import { SettingsKeysPage } from "@inneranimalmedia/agentsam-key-manager/SettingsKeysPage";
export { SettingsBillingPanel } from "./billing";
import { SettingsThemeGallery } from "./themes";
import { CatalogRegistryView, type CatalogRegistryKind } from "./catalog-registry";
import { CommandRegistryView, HooksRegistryView } from "./runtime-catalog";
import { BuiltinWidget, creativeWidgetCover } from "@inneranimalmedia/agentsam-workbench/widgets";
import type { AgentSamWidgetProviderData } from "@inneranimalmedia/agentsam-contracts/widgets";
export { SettingsThemeGallery } from "./themes";
export { SettingsMachinesPanel, settingsMachineStatus, settingsMachineAggregateStatus, settingsMachineCheckedConnection, settingsMachineProbeFailure, settingsMachineEnrollmentMatch, type SettingsMachineEnrollment, type SettingsMachineHost, type SettingsMachine, type SettingsMachineConnection, type SettingsMachineProbeFailure } from "./machines";
export { SETTINGS_SNAPSHOT_TIMEOUT_MS, snapshotSettingsWithTimeout } from "./snapshot-timeout";
import {
  AlertTriangle,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock3,
  Cloud,
  Code2,
  Copy,
  Cpu,
  Database,
  Eye,
  EyeOff,
  FolderOpen,
  GitPullRequest,
  Globe2,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  Menu,
  Megaphone,
  MoreHorizontal,
  ChevronDown,
  ExternalLink,
  ArrowUpRight,
  Paintbrush,
  Palette,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquareTerminal,
  X,
  type LucideIcon,
  Webhook,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { SettingsAccountProfile } from "../contracts/account";
import type {
  HealthState,
  SettingsCatalogItem,
  SettingsCatalogKind,
  SettingsBreadcrumb,
  SettingsMcpRegistrationInput,
  SettingsCredential,
  SettingsHost,
  SettingsAgent,
  SettingsAgentDraft,
  SettingsAgentPolicy,
  SettingsGeneralPreferences,
  SettingsManifest,
  SettingsModel,
  SettingsNotificationChannels,
  SettingsNotificationProfile,
  SettingsPushDevice,
  SettingsPushDeviceState,
  SettingsNotifyStatus,
  SettingsPlugin,
  SettingsDiscoveredPlugin,
  SettingsPluginDiscovery,
  SettingsPlatformPlugin,
  SettingsPluginRepository,
  SettingsSnapshot,
  SettingsUsage,
  SettingsWidget,
  SettingsTheme,
  SettingsUnitDefinition,
  SettingsUnitId,
} from "../contracts/index";

const ICONS: Record<string, LucideIcon> = {
  settings: Settings,
  bot: Bot,
  sliders: SlidersHorizontal,
  palette: Palette,
  git: GitPullRequest,
  code: Code2,
  network: Globe2,
  runtime: Cpu,
  webhook: Webhook,
  theme: Paintbrush,
  storage: Database,
  key: KeyRound,
  usage: BarChart3,
  bell: Bell,
  docs: BookOpen,
};

function cx(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

/** Verified, same-origin catalog SVG, tinted by CSS currentColor for every host theme. */
function PublisherMark({url,className = "size-4"}: {url?: string | null; className?: string}) {
  if (!url) return null;
  const mask = `url("${url}")`;
  return <span role="img" aria-label="Plugin publisher mark" className={cx("inline-block shrink-0 bg-current",className)}
    style={{WebkitMaskImage:mask,maskImage:mask,WebkitMaskRepeat:"no-repeat",maskRepeat:"no-repeat",
      WebkitMaskPosition:"center",maskPosition:"center",WebkitMaskSize:"contain",maskSize:"contain"}}/>;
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

function statusTone(status: HealthState | SettingsCredential["status"]) {
  if (status === "healthy" || status === "active") {
    return "border-emerald-500/25 bg-emerald-500/12 text-[var(--settings-success-ink)]";
  }
  if (status === "attention" || status === "expired") {
    return "border-amber-500/20 bg-amber-500/8 text-[var(--settings-warning-ink)]";
  }
  if (status === "blocked" || status === "revoked") {
    return "border-red-500/20 bg-red-500/8 text-[var(--settings-danger-ink)]";
  }
  return "border-border bg-muted/40 text-muted-foreground";
}

export function StatusPill({
  status,
  label,
}: {
  status: HealthState | SettingsCredential["status"];
  label?: string;
}) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium capitalize",
        statusTone(status),
      )}
    >
      <span className="size-2 rounded-full bg-current opacity-90" />
      {label ?? status}
    </span>
  );
}

/** Portable icon help: hover and keyboard-focus visible, independent of host tooltip providers. */
function Tooltip({text,children}:{text:string;children:ReactNode}) {
  return <span className="group relative inline-flex">
    {children}
    <span role="tooltip" className="pointer-events-none absolute left-1/2 top-full z-[300] mt-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-background px-2 py-1.5 text-[11px] text-foreground shadow-lg group-hover:block group-focus-within:block">
      {text}
    </span>
  </span>;
}

export function SettingsShell({
  manifest,
  activeUnit,
  onNavigate,
  children,
  onExit,
}: {
  manifest: SettingsManifest;
  activeUnit: SettingsUnitId;
  onNavigate: (unit: SettingsUnitId) => void;
  children: ReactNode;
  /** Retained for host compatibility; connection health does not belong in navigation. */
  railStatus?: { title: string; detail: string };
  /** Retained for host compatibility with earlier settings shells. */
  rootLabel?: string;
  onExit?: () => void;
  /** Retained for host compatibility; the shell intentionally renders no breadcrumb trail. */
  breadcrumbs?: SettingsBreadcrumb[];
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const railCollapsed = collapsed && !mobileOpen;
  const groups = manifest.units.reduce<Array<{ label: string; units: SettingsUnitDefinition[] }>>(
    (result, unit) => {
      const label = unit.group || "";
      const existing = result.find((group) => group.label === label);
      if (existing) existing.units.push(unit);
      else result.push({ label, units: [unit] });
      return result;
    },
    [],
  );

  const rail = (
    <div className="flex h-full min-h-0 flex-col">
      <div className={cx(
        "flex h-14 shrink-0 items-center border-b border-border/70",
        railCollapsed ? "justify-center px-2" : "gap-2 px-4",
      )}>
        <button
          type="button"
          onClick={() => setCollapsed((value) => !value)}
          className="hidden size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:flex"
          aria-label={collapsed ? "Expand settings navigation" : "Collapse settings navigation"}
        >
          <Menu className="size-4" />
        </button>
        {(!collapsed || mobileOpen) ? <span className="text-sm font-semibold tracking-tight text-foreground">Settings</span> : null}
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="ml-auto flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
          aria-label="Close settings navigation"
        >
          <X className="size-5" />
        </button>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-5 pt-2" aria-label="Settings sections">
        {groups.map((group) => (
          <section key={group.label || "default"} className="mb-3">
            {group.label && !railCollapsed ? (
              <h2 className="px-3 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                {group.label}
              </h2>
            ) : null}
            <div className="space-y-0.5">
              {group.units.map((unit) => {
                const Icon = ICONS[unit.icon] ?? CircleDot;
                const active = unit.id === activeUnit;
                return (
                  <button
                    key={unit.id}
                    type="button"
                    title={railCollapsed ? unit.label : undefined}
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      onNavigate(unit.id);
                      setMobileOpen(false);
                    }}
                    className={cx(
                      "flex min-h-11 w-full items-center rounded-lg text-left transition-colors md:min-h-10",
                      railCollapsed ? "justify-center px-2" : "gap-3 px-3",
                      active
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <Icon className="size-[17px] shrink-0" strokeWidth={1.8} />
                    {!railCollapsed ? <span className="truncate text-[13px] font-medium">{unit.label}</span> : null}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </nav>
    </div>
  );

  return (
    <div
      style={{
        "--settings-warning-ink": "var(--nav-warning, var(--color-warning))",
        "--settings-success-ink": "var(--nav-success, var(--color-success))",
        "--settings-danger-ink": "var(--nav-danger, var(--color-destructive))",
      } as React.CSSProperties}
      className="agentsam-settings-root flex h-full min-h-0 w-full bg-background text-foreground"
    >
      <aside
        className={cx(
          "hidden shrink-0 border-r border-border/70 bg-background md:block",
          collapsed ? "w-16" : "w-[232px]",
        )}
      >
        {rail}
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border/70 px-4 md:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Open settings navigation"
          >
            <Menu className="size-5" />
          </button>
          <span className="text-sm font-semibold tracking-tight text-foreground">Settings</span>
          {onExit ? (
            <button
              type="button"
              onClick={onExit}
              className="ml-auto flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Close settings"
            >
              <X className="size-5" />
            </button>
          ) : null}
        </header>
        <div className="min-h-0 flex-1">{children}</div>
      </div>

      {mobileOpen ? (
        <div className="fixed inset-0 z-[200] md:hidden">
          <button
            type="button"
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
            aria-label="Close settings navigation"
          />
          <aside className="absolute inset-0 border-r border-border bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-2xl">
            {rail}
          </aside>
        </div>
      ) : null}
    </div>
  );
}

export function SettingsSheet({
  open,
  title,
  description,
  children,
  onClose,
}: {
  open: boolean;
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const previousFocus = useRef<HTMLElement|null>(null);
  useEffect(() => {
    if (!open) return;
    previousFocus.current = document.activeElement instanceof HTMLElement
      ? document.activeElement : null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const controls = [...panelRef.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
      )].filter(element=>element.getClientRects().length>0);
      if (!controls.length) return;
      const first = controls[0], last = controls[controls.length-1];
      if(event.shiftKey && (document.activeElement===first || !panelRef.current.contains(document.activeElement))){
        event.preventDefault();last.focus();
      }else if(!event.shiftKey && (document.activeElement===last || !panelRef.current.contains(document.activeElement))){
        event.preventDefault();first.focus();
      }
    };
    document.addEventListener("keydown",onKeyDown);
    return () => {
      document.removeEventListener("keydown",onKeyDown);
      previousFocus.current?.focus();
    };
  },[open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[250]">
      <div
        role="presentation"
        aria-hidden="true"
        onPointerDown={onClose}
        className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
      />
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        className="absolute inset-0 flex h-[100dvh] flex-col overflow-hidden bg-background shadow-2xl md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:h-auto md:max-h-[min(88dvh,860px)] md:w-[min(720px,calc(100vw-48px))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl md:border md:border-border"
      >
        <header className="z-10 flex shrink-0 items-start justify-between gap-4 border-b border-border/70 bg-background px-4 py-3 sm:px-6 sm:py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[15px] font-semibold">{title}</h2>
            {description && <p id={descriptionId} className="mt-1 text-[11px] leading-4 text-muted-foreground">{description}</p>}
          </div>
          <Tooltip text="Close dialog (Esc)">
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400 md:size-9"
            aria-label="Close dialog"
            title="Close dialog (Esc)"
          >
            <X className="size-4" />
          </button>
          </Tooltip>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 pb-[max(20px,env(safe-area-inset-bottom))] sm:px-6">{children}</div>
      </section>
    </div>
  );
}

export function SensitiveInput({
  label,
  value,
  description,
}: {
  label: string;
  value: string;
  description?: string;
}) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);

  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-medium text-foreground">{label}</span>
      <div className="flex h-9 items-center rounded-md border border-border bg-muted/35 px-2.5 focus-within:border-foreground/30">
        <code className="min-w-0 flex-1 truncate text-[11px] text-foreground">
          {revealed ? value : "••••••••••••••••••••"}
        </code>
        <button
          type="button"
          className="ml-2 flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => setRevealed((value) => !value)}
          aria-label={revealed ? "Hide sensitive value" : "Reveal sensitive value"}
        >
          {revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
        </button>
        <button
          type="button"
          className="flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={async () => {
            await navigator.clipboard?.writeText(value).catch(() => undefined);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          }}
          aria-label="Copy sensitive value"
        >
          {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      {description && <span className="mt-1.5 block text-[10px] text-muted-foreground">{description}</span>}
    </label>
  );
}

function PageHeader({
  unit,
}: {
  unit: SettingsUnitDefinition;
}) {
  if (unit.id === "customize" || unit.id === "general") return null;
  return (
    <header className="mb-3 border-b border-border/60 pb-3">
      <h1 className="text-[18px] font-semibold tracking-tight text-foreground">{unit.label}</h1>
    </header>
  );
}

function SegmentNav({
  unit,
  activeView,
  onViewChange,
}: {
  unit: SettingsUnitDefinition;
  activeView?: string;
  onViewChange?: (view: string) => void;
}) {
  if (!unit.views?.length || unit.id === "general") return null;
  const selected = activeView && unit.views.some((view) => view.id === activeView)
    ? activeView
    : unit.views[0]?.id;
  return (
    <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 py-3" role="group" aria-label={unit.label + " views"}>
      {unit.views.map((view) => (
        <button
          key={view.id}
          type="button"
          onClick={() => onViewChange?.(view.id)}
          aria-pressed={view.id === selected}
          className={cx(
            "min-h-11 shrink-0 rounded-md px-3.5 py-2 text-[13px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:min-h-9",
            view.id === selected
              ? "bg-muted text-foreground"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          )}
        >
          {view.label}
        </button>
      ))}
    </div>
  );
}

function Section({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="py-6 first:pt-0">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {description && <p className="mt-1.5 text-[12px] leading-5 text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function PreferenceRow({
  label,
  description,
  value,
  trailing,
}: {
  label: string;
  description: string;
  value?: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex min-h-[48px] items-center justify-between gap-4 border-b border-border/60 py-2.5 last:border-b-0">
      <div className="min-w-0">
        <div className="text-[12px] font-medium text-foreground">{label}</div>
        <div className="mt-0.5 text-[10px] leading-4 text-muted-foreground">{description}</div>
      </div>
      <div className="shrink-0">
        {trailing ?? <span className="text-[11px] text-muted-foreground">{value}</span>}
      </div>
    </div>
  );
}

function Toggle({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange?: (enabled: boolean) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={enabled}
      onClick={() => onChange?.(!enabled)}
      className={cx(
        "relative h-5 w-9 rounded-full border transition-colors",
        enabled ? "border-foreground/20 bg-foreground" : "border-border bg-muted",
      )}
    >
      <span
        className={cx(
          "absolute top-0.5 size-4 rounded-full transition-transform",
          enabled ? "translate-x-[17px] bg-background" : "translate-x-0.5 bg-muted-foreground",
        )}
      />
    </button>
  );
}

function MetricCard({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-lg border border-border/70 bg-muted/15 p-4">
      <div className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">{label}</div>
      <div className="mt-2 text-[22px] font-semibold tracking-[-0.03em]">{value}</div>
      <div className="mt-1 text-[10px] text-muted-foreground">{detail}</div>
    </div>
  );
}

function Catalog({
  items,
  empty = "Nothing configured yet.",
  onSelect,
}: {
  items: SettingsCatalogItem[];
  empty?: string;
  onSelect?: (item: SettingsCatalogItem) => void;
}) {
  if (!items.length) {
    return <EmptyState title={empty} />;
  }
  return (
    <div className="divide-y divide-border/60 rounded-lg border border-border/70">
      {items.map((item) => {
        const content = (
          <>
            <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted/20">
              <Boxes className="size-3.5 text-muted-foreground" />
            </div>
            <div className="min-w-0 flex-1 text-left">
              <div className="truncate text-[12px] font-medium">{item.name}</div>
              <div className="mt-0.5 truncate text-[10px] text-muted-foreground">{item.subtitle}</div>
            </div>
            <div className="hidden items-center gap-2 sm:flex">
              {item.meta && <span className="text-[10px] text-muted-foreground">{item.meta}</span>}
              <StatusPill status={item.status} />
            </div>
            {onSelect ? <ChevronRight className="size-3.5 text-muted-foreground" /> : null}
          </>
        );
        return onSelect ? (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item)}
            className="flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-muted/35"
          >
            {content}
          </button>
        ) : (
          <div key={item.id} className="flex items-center gap-3 px-3 py-3">
            {content}
          </div>
        );
      })}
    </div>
  );
}

function ExtensionTile({
  name,
  subtitle,
  imageUrl,
  imageAlt,
  imageFit = "contain",
  icon,
  badge,
  muted = false,
  onClick,
}: {
  name: string;
  subtitle: string;
  imageUrl?: string | null;
  imageAlt?: string | null;
  imageFit?: "contain" | "cover";
  icon?: ReactNode;
  badge?: ReactNode;
  muted?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        "group min-w-0 rounded-2xl border border-transparent p-2.5 text-center transition",
        "hover:border-border/80 hover:bg-muted/25 focus-visible:border-foreground/30 focus-visible:outline-none",
        muted && "opacity-55",
      )}
    >
      <div className="relative mx-auto size-16">
        <div className="flex size-16 items-center justify-center overflow-hidden rounded-[16px] border border-white/10 bg-gradient-to-br from-muted/90 via-muted/45 to-background shadow-[0_8px_26px_rgba(0,0,0,0.24)] ring-1 ring-black/10 transition-transform group-hover:-translate-y-0.5">
          {imageUrl ? (
            <img
              src={imageUrl}
              alt={imageAlt || ""}
              className={cx("size-full", imageFit === "cover" ? "object-cover" : "object-contain p-2.5")}
            />
          ) : (
            icon ?? <Boxes className="size-6 text-muted-foreground" />
          )}
        </div>
        {badge ? <div className="absolute -bottom-1 -right-1">{badge}</div> : null}
      </div>
      <div className="mt-2 truncate text-[11px] font-medium text-foreground">{name}</div>
      <div className="mt-0.5 truncate text-[9px] text-muted-foreground">{subtitle}</div>
    </button>
  );
}


/** Plugin detail lives in the Settings content area, not a second drawer over the workspace. */
function PluginDetailPage({open,title,description,onBack,children,agentProfile=false}:{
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
        <button type="button" onClick={onClose} disabled={busy} aria-label="Close dialog" className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"><X className="size-4"/></button>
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

function PluginCustomizeView({
  plugins: allPlugins,
  pluginsError,
  host,
  onChanged,
  mcpOnly = false,
}: {
  plugins: SettingsPlugin[];
  pluginsError?: string | null;
  host: SettingsHost;
  onChanged: () => Promise<void>;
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
    if (typeof window === "undefined") return null;
    const key = new URLSearchParams(window.location.search).get("plugin");
    return key && /^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(key) ? key : null;
  });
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
  const [notice, setNotice] = useState("");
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
    if (!host.discoverPlugins) {
      setCatalogError("The plugin directory is unavailable on this host.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setCatalogError("");
    try {
      const result = await host.discoverPlugins();
      setCatalog(result);
      if (result.errors?.length) {
        setCatalogError("Some plugins couldn't be loaded.");
      }
      if (!result.configuredSources && !(result.platformPlugins || []).length) {
        setCatalogError("The plugin directory is unavailable.");
      }
    } catch {
      setCatalogError("Couldn't load the plugin directory.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, [host]);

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
          <button type="button" disabled={workspaceBusy} onClick={()=>void openWorkspace(focusedPlugin.id)}
            className="ml-auto rounded-lg border border-border p-2 text-muted-foreground hover:text-foreground" aria-label="Refresh workspace">
            <RefreshCw className={cx("size-4",workspaceBusy&&"animate-spin")}/>
          </button>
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
              {loading && !catalog ? (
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
              ) : (
                <div className="py-10 text-center">
                  <p className="text-[13px] text-muted-foreground">No plugins found.</p>
                  {searchTerm ? <button type="button" onClick={() => setSearchTerm("")} className="mt-2 text-[11px] font-medium text-foreground underline underline-offset-4">Clear search</button> : null}
                </div>
              )}
            </div>
          ) : (
            <div role="tabpanel" className="space-y-7">
              {pluginsError ? <p role="alert" className="text-[11px] text-muted-foreground">Couldn't load your personal plugins.</p> : null}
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
              ) : (
                <div className="py-10 text-center">
                  <p className="text-[13px] text-muted-foreground">No personal plugins yet.</p>
                  <button type="button" onClick={() => setDirectoryTab("public")} className="mt-2 text-[11px] font-medium text-foreground underline underline-offset-4">Browse public plugins</button>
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

            {installed?.githubAppInstallations?.length ? (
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
            ) : null}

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
                    trailing={<Toggle enabled={installed.enabled} onChange={value=>void run(()=>host.setPluginEnabled!(installed.id,value))}/>} />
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
            {notice ? <div role="status" className="rounded-lg border border-emerald-400/25 bg-emerald-400/10 p-3 text-[11px] text-[var(--settings-success-ink)]">{notice}</div> : null}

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
                    if(result.status==="healthy"){
                      setNotice(`Healthy · ${result.toolCount??0} tools`);
                    }else if(result.status==="degraded" && result.expectedToolCount){
                      const missing=result.missingTools?.length ? ` Missing tools: ${result.missingTools.join(", ")}.` : "";
                      const scopes=result.missingScopes?.length ? ` Missing scopes: ${result.missingScopes.join(", ")}.` : "";
                      const issue=!missing && !scopes && result.errorCode ? ` · ${result.errorCode}` : "";
                      setNotice(`Partial · ${result.toolCount??0}/${result.expectedToolCount} tools.${missing}${scopes}${issue}`);
                    }else{
                      setNotice(`Check failed: ${result.status}${result.errorCode ? ` · ${result.errorCode}` : ""}`);
                    }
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

function ProviderWidgetDetail({ widget, host }: { widget: SettingsWidget; host: SettingsHost }) {
  const [data, setData] = useState<AgentSamWidgetProviderData | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const provider = widget.requiredProvider!;
  const providerName = provider === "google_drive" ? "Google Drive" : provider === "github" ? "GitHub" : "Cloudflare";
  const settingsUnit = provider === "github" ? "git-prs" : "storage";

  useEffect(() => {
    let active = true;
    setData({ provider, status: "loading" });
    if (!host.readWidgetData) {
      setData({ provider, status: "unsupported", message: "This application has not implemented the provider data adapter for this widget." });
      return () => { active = false; };
    }
    void host.readWidgetData(widget.id, widget.configuration).then((result) => {
      if (active) setData(result);
    }).catch(() => {
      if (active) setData({ provider, status: "error", message: "The host could not load this provider's account-scoped data." });
    });
    return () => { active = false; };
  }, [host, provider, widget.id, widget.configuration, refreshKey]);

  const statusLabel = data?.status === "ready"
    ? data.source === "fixture" ? "Sample data" : "Connected"
    : data?.status === "loading" ? "Checking connection" : data?.status === "not_connected" ? "Not connected" : data?.status === "unsupported" ? "Host adapter missing" : "Needs attention";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-background/65 px-3 py-2">
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-foreground">{providerName} account</p>
          <p className="truncate text-[10px] text-muted-foreground">{data?.accountLabel || "Account connection is resolved by the host"}</p>
        </div>
        <span className={cx("rounded-full border px-2 py-1 text-[9px] font-medium", data?.status === "ready" && data.source !== "fixture" ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-400" : "border-border bg-muted/40 text-muted-foreground")}>{statusLabel}</span>
      </div>
      <div className="agentsam-widget rounded-xl border border-border/70 bg-background/65 p-3">
        <BuiltinWidget widgetId={widget.id} configuration={widget.configuration} data={data ?? { provider, status: "loading" }} onLoadHistory={host.readWidgetData ? (queueId) => host.readWidgetData!("queues", { history: "24h", queueId }) : undefined} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[9px] text-muted-foreground">Read-only account data · credentials remain in the host</p>
        <div className="flex gap-2">
          <button type="button" onClick={() => setRefreshKey((value) => value + 1)} className="rounded-lg border border-border px-3 py-1.5 text-[10px] text-foreground hover:bg-muted">Refresh</button>
          {data?.status === "not_connected" || data?.status === "unsupported" ? <button type="button" onClick={() => host.openSettingsUnit?.(settingsUnit)} className="rounded-lg bg-primary px-3 py-1.5 text-[10px] font-medium text-primary-foreground">Manage connection</button> : null}
        </div>
      </div>
      {data?.source === "fixture" ? <p className="text-[9px] text-muted-foreground">This is explicitly labelled sample data from the standalone fixture host, not a live account.</p> : null}
    </div>
  );
}

function WidgetCustomizeView({
  widgets,
  host,
  onChanged,
}: {
  widgets: SettingsWidget[];
  host: SettingsHost;
  onChanged: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [activeCategory, setActiveCategory] = useState("all");
  const [mutating, setMutating] = useState(false);
  const [widgetError, setWidgetError] = useState<string | null>(null);
  const selected = widgets.find((widget) => widget.id === selectedId && widget.availability !== "demo") ?? null;
  const ready = widgets.filter((widget) => widget.availability !== "demo").length;
  const categories = [
    { id: "all", label: "All widgets" },
    { id: "utility", label: "Utilities" },
    { id: "glance", label: "At a glance" },
    { id: "agent/runtime", label: "Agent & runtime" },
    { id: "navigation", label: "Navigation" },
    { id: "content", label: "Content" },
    { id: "weather", label: "Weather" },
    { id: "inbox", label: "Storefront" },
  ];
  const filtered = useMemo(() => widgets.filter((widget) => {
    if (widget.availability === "demo") return false;
    if (activeCategory !== "all" && widget.category !== activeCategory) return false;
    const query = searchTerm.trim().toLowerCase();
    if (!query) return true;
    return [widget.name, widget.description, widget.category || "", widget.ownerPackage || "", ...(widget.tags || [])]
      .some((value) => value.toLowerCase().includes(query));
  }), [widgets, activeCategory, searchTerm]);

  async function perform(action: () => Promise<void>) {
    if (mutating) return;
    setMutating(true);
    setWidgetError(null);
    try {
      await action();
      await onChanged();
    } catch (error) {
      setWidgetError(error instanceof Error ? error.message.replaceAll("_", " ") : "Couldn’t update your widget.");
    } finally {
      setMutating(false);
    }
  }

  async function setVisible(visible: boolean) {
    if (!selected?.installed || !host.setWidgetVisible) return;
    await perform(() => host.setWidgetVisible!(selected.id, visible));
  }

  const categoryLabel = (id: string | undefined) =>
    categories.find((category) => category.id === id)?.label ?? "Widget";

  return (
    <>
      <section className="space-y-6 pb-8">
        <div className="relative overflow-hidden rounded-[22px] border border-border/70 bg-gradient-to-br from-muted/50 via-background to-primary/[0.055] p-5 sm:p-7">
          <div className="pointer-events-none absolute -right-24 -top-28 size-72 rounded-full bg-primary/[0.085] blur-3xl" />
          <div className="relative flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-xl">
              <div className="mb-3 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                <Boxes className="size-3.5 text-primary" /> Workbench collection
              </div>
              <h2 className="text-[24px] font-semibold tracking-[-0.045em] sm:text-[28px]">Your widget library</h2>
              <p className="mt-2 max-w-lg text-[12px] leading-[1.7] text-muted-foreground">
                Choose working widgets for your workspace.
              </p>
            </div>
            <div className="flex items-center gap-2 self-start rounded-full border border-border/80 bg-background/65 px-3 py-2 text-[10px] text-muted-foreground">
              <span className="size-1.5 rounded-full bg-emerald-400" />
              <span><strong className="font-semibold text-foreground">{ready}</strong> ready</span>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="relative block w-full sm:max-w-[280px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                aria-label="Search widgets"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="Search widgets or capabilities"
                className="h-10 w-full rounded-xl border border-border/80 bg-background/70 pl-10 pr-3 text-[12px] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/70 focus:ring-2 focus:ring-primary/10"
              />
            </label>
            <span className="text-[11px] text-muted-foreground">{filtered.length} of {ready} widgets</span>
          </div>
          <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="Filter widgets by category">
            {categories.filter((category) => category.id === "all" || widgets.some((widget) => widget.availability !== "demo" && widget.category === category.id)).map((category) => (
              <button
                key={category.id}
                type="button"
                aria-pressed={activeCategory === category.id}
                onClick={() => setActiveCategory(category.id)}
                className={cx(
                  "shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-medium transition-colors",
                  activeCategory === category.id
                    ? "border-foreground/80 bg-foreground text-background"
                    : "border-border/75 bg-background/40 text-muted-foreground hover:border-foreground/25 hover:text-foreground"
                )}
              >
                {category.label}
              </button>
            ))}
          </div>
        </div>

        {filtered.length ? (
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {filtered.map((widget) => {
              const demo = widget.availability === "demo";
              return (
                <button
                  type="button"
                  key={widget.id}
                  onClick={() => {setSelectedId(widget.id);setWidgetError(null);}}
                  className="group min-w-0 overflow-hidden rounded-[19px] border border-border/75 bg-background/65 text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-foreground/25 hover:bg-muted/20 hover:shadow-[0_14px_38px_-22px_rgba(0,0,0,0.5)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  aria-label={`Preview ${widget.name}${demo ? " concept" : " widget"}`}
                >
                  <div className="relative h-[158px] overflow-hidden border-b border-border/60 bg-gradient-to-br from-muted/50 via-muted/20 to-primary/[0.075] px-5 py-4">
                    <div className="pointer-events-none absolute -right-12 -top-12 size-36 rounded-full bg-primary/[0.07] blur-2xl" />
                    <div className="relative h-full grid place-items-center">{creativeWidgetCover(widget.id) ? <img src={creativeWidgetCover(widget.id)} alt="" className="h-full w-full object-cover rounded-xl"/> : <span className="text-sm font-medium text-foreground/80 text-center">{widget.name}</span>}</div>
                  </div>
                  <div className="space-y-2 p-4">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[12px] font-semibold tracking-[-0.015em] text-foreground">{widget.name}</p>
                        <p className="mt-0.5 text-[10px] text-muted-foreground">{categoryLabel(widget.category)}{widget.requiredProvider ? ` · ${widget.requiredProvider === "google_drive" ? "Google Drive" : widget.requiredProvider === "github" ? "GitHub" : "Cloudflare"}` : ""}</p>
                      </div>
                      <span className={cx(
                        "shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-medium",
                        demo ? "border-border bg-muted/45 text-muted-foreground" : "border-emerald-500/25 bg-emerald-500/10 text-emerald-400"
                      )}>
                        {demo ? "Concept" : widget.installed ? "Installed" : "Ready"}
                      </span>
                    </div>
                    <p className="line-clamp-2 min-h-[31px] text-[10px] leading-[1.55] text-muted-foreground">{widget.description}</p>
                    <div className="flex items-center justify-between border-t border-border/60 pt-2.5">
                      <span className="text-[10px] text-muted-foreground">{demo ? "Sample preview" : widget.installed ? "Installed on New Tab" : widget.installable ? "Click to install" : "Installation unavailable"}</span>
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-foreground/80">
                        {demo ? "Explore" : widget.installed ? "Manage" : "Install"} <ChevronRight className="size-3 transition-transform group-hover:translate-x-0.5" />
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-border p-12 text-center">
            <Search className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-3 text-[12px] font-medium">No widgets match your search.</p>
            <button type="button" className="mt-2 text-[11px] text-muted-foreground underline underline-offset-4" onClick={() => {setSearchTerm("");setActiveCategory("all");}}>Clear filters</button>
          </div>
        )}
      </section>

      <SettingsSheet
        open={Boolean(selected)}
        title={selected?.name || "Widget"}
        description={selected?.description}
        onClose={() => setSelectedId(null)}
      >
        {selected ? (
          <div className="space-y-5">
            <div className="overflow-hidden rounded-2xl border border-border/70 bg-gradient-to-br from-muted/45 to-primary/[0.06] p-5">
              <div className="mb-4 flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">{selected.availability === 'demo' ? 'Design preview' : selected.requiredProvider ? 'Provider-backed widget' : 'Packaged widget'}</span>
                <span className="rounded-full border border-border bg-background/75 px-2 py-0.5 text-[9px] text-muted-foreground">
                  {selected.availability === "demo" ? "Concept · sample data" : selected.requiredProvider ? "Read-only provider data" : "Packaged widget"}
                </span>
              </div>
              <div className="mx-auto min-h-40 max-w-sm"><div className="agentsam-widget"><BuiltinWidget widgetId={selected.id} configuration={selected.configuration} /></div></div>
            </div>
            <div className="rounded-lg border border-border/70 px-3">
              <PreferenceRow label="Status" description="Availability of this widget implementation." value={selected.availability === "demo" ? "Design concept · not installable" : selected.installed ? "Installed on your New Tab" : selected.installable ? "Ready to install" : "Installation service unavailable"} />
              <PreferenceRow label="Category" description="Widget library grouping." value={categoryLabel(selected.category)} />
              {selected.ownerPackage ? <PreferenceRow label="Proposed owner" description="Target package authority for this widget." value={selected.ownerPackage} /> : null}
              <PreferenceRow label="Sizes" description="Supported presentation sizes." value={selected.sizes.join(", ")} />
              {selected.availability !== "demo" ? (
                <>
                  <PreferenceRow label="Saved to" description="Where your widget installation and layout live." value={selected.preferenceScope} />
                  {selected.installed && host.setWidgetVisible ? (
                    <PreferenceRow label="Shown on New Tab"
                      description="Hide the widget without uninstalling it."
                      trailing={<Toggle enabled={selected.visible} onChange={(value) => void setVisible(value)} />}
                    />
                  ) : null}
                  {selected.installed && host.updateWidget ? (
                    <>
                      <PreferenceRow label="Pinned"
                        description="Keep this widget ahead of unpinned widgets."
                        trailing={<Toggle enabled={Boolean(selected.pinned)}
                          onChange={value => void perform(() => host.updateWidget!(selected.id, {pinned:value}))} />}
                      />
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 py-3">
                        <label htmlFor="widget-size" className="text-[12px] font-medium text-foreground">Widget size</label>
                        <select id="widget-size" value={selected.sizeClass || selected.sizes[0] || "small"}
                          disabled={mutating}
                          onChange={event => void perform(() => host.updateWidget!(selected.id, {sizeClass:event.target.value}))}
                          className="rounded-lg border border-border bg-background px-3 py-2 text-[12px]">
                          {selected.sizes.map(size => <option key={size} value={size}>{size}</option>)}
                        </select>
                      </div>
                      {selected.id === "countdown" && (
                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 py-3">
                          <label htmlFor="widget-duration" className="text-[12px] font-medium text-foreground">Countdown duration</label>
                          <select id="widget-duration" disabled={mutating}
                            value={Number(selected.configuration?.durationMs ?? 300000)}
                            onChange={event => void perform(() => host.updateWidget!(selected.id, {configuration:{durationMs:Number(event.target.value)}}))}
                            className="rounded-lg border border-border bg-background px-3 py-2 text-[12px]">
                            {[5,15,25,45,60].map(minutes => <option key={minutes} value={minutes*60000}>{minutes} min</option>)}
                          </select>
                        </div>
                      )}
                      {selected.id === "clock" && (
                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 py-3">
                          <label htmlFor="widget-timezone" className="text-[12px] font-medium text-foreground">Time zone</label>
                          <select id="widget-timezone" disabled={mutating}
                            value={String(selected.configuration?.timeZone ?? "UTC")}
                            onChange={event => void perform(() => host.updateWidget!(selected.id, {configuration:{timeZone:event.target.value}}))}
                            className="max-w-[65%] rounded-lg border border-border bg-background px-3 py-2 text-[12px]">
                            {[...new Set([String(selected.configuration?.timeZone ?? "UTC"),"UTC","America/Chicago","America/New_York","America/Los_Angeles","Europe/London","Asia/Tokyo"])].map(zone => <option key={zone} value={zone}>{zone}</option>)}
                          </select>
                        </div>
                      )}
                    </>
                  ) : null}
                </>
              ) : (
                <p className="py-3 text-[11px] leading-relaxed text-muted-foreground">
                  Preview only. This design will be enabled once its renderer, source adapter, and permissions are connected to a real package. No demo controls will mutate production data.
                </p>
              )}
            </div>
            {widgetError ? <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-[12px] text-destructive">{widgetError}</p> : null}
            <div className="flex flex-wrap gap-2 border-t border-border/70 pt-4">
              {selected.availability !== "demo" && !selected.installed && host.installWidget ? (
                <button type="button" disabled={mutating || !selected.installable}
                  onClick={() => void perform(() => host.installWidget!(selected.id))}
                  className="h-9 rounded-lg bg-primary px-4 text-[11px] font-medium text-primary-foreground disabled:opacity-40">
                  {mutating ? "Installing…" : "Install to New Tab"}
                </button>
              ) : null}
              {selected.installed && host.openWidget ? (
                <button type="button" onClick={() => host.openWidget?.(selected.id)}
                  className="h-9 rounded-lg bg-primary px-4 text-[11px] font-medium text-primary-foreground">Open New Tab</button>
              ) : null}
              {selected.installed && host.removeWidget ? (
                <button type="button" disabled={mutating}
                  onClick={() => void perform(() => host.removeWidget!(selected.id))}
                  className="h-9 rounded-lg border border-border px-4 text-[11px] hover:bg-muted disabled:opacity-40">
                  Remove widget
                </button>
              ) : null}
              <button type="button" onClick={() => setSelectedId(null)}
                className="h-9 rounded-lg border border-border px-4 text-[11px] text-muted-foreground hover:bg-muted">Close</button>
            </div>
          </div>
        ) : null}
      </SettingsSheet>
    </>
  );
}

function EmptyState({ title }: { title: string }) {
  return (
    <div className="flex min-h-28 items-center justify-center rounded-lg border border-dashed border-border bg-muted/10 px-6 text-center">
      <div>
        <Sparkles className="mx-auto size-4 text-muted-foreground" />
        <p className="mt-2 text-[11px] text-muted-foreground">{title}</p>
      </div>
    </div>
  );
}

function ModelTable({ models, host, onChanged }: {
  models: SettingsModel[];
  host: SettingsHost;
  onChanged: () => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");

  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      // The host snapshot re-runs credential-scoped discovery; it is not a
      // refresh of a hardcoded catalog or a platform-wide model list.
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Model discovery could not be refreshed.");
    } finally {
      setRefreshing(false);
    }
  }

  async function updateVisibility(model: SettingsModel, visible: boolean) {
    const credentialId = model.credentialId || "";
    const modelId = model.modelId || (
      model.id.startsWith(model.provider + ":") ? model.id.slice(model.provider.length + 1) : model.id
    );
    if (!credentialId || !modelId || !host.setModelVisibility) {
      setError("This model does not have an account-owned credential that can be configured.");
      return;
    }

    const key = credentialId + ":" + model.provider + ":" + modelId;
    setPending((current) => new Set(current).add(key));
    setError("");
    try {
      await host.setModelVisibility({ credentialId, provider: model.provider, modelId, visible });
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Model visibility could not be saved.");
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  const columns = "sm:grid-cols-[minmax(180px,1.5fr)_minmax(90px,.8fr)_minmax(120px,1fr)_minmax(52px,.5fr)_minmax(52px,.5fr)_minmax(74px,.7fr)_minmax(92px,.8fr)]";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-medium text-foreground">Live provider inventory</p>
          <p className="mt-0.5 text-[10px] text-muted-foreground">
            {models.length} model entries across connected credentials. Visibility is saved per credential.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-[11px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
        >
          <RefreshCw className={cx("size-3", refreshing && "animate-spin")} />
          {refreshing ? "Refreshing…" : "Refresh models"}
        </button>
      </div>
      {error ? <p role="alert" className="text-[11px] text-[var(--settings-warning-ink)]">{error}</p> : null}
      {models.length ? (
        <div className="overflow-hidden rounded-lg border border-border/70">
          <div className={cx("hidden border-b border-border/70 bg-muted/20 px-3 py-2 text-[9px] font-medium uppercase tracking-[0.11em] text-muted-foreground sm:grid", columns)}>
            <span>Model</span>
            <span>Provider</span>
            <span>Credential</span>
            <span>Tier</span>
            <span>Context</span>
            <span>Availability</span>
            <span>Model picker</span>
          </div>
          <div className="divide-y divide-border/60">
            {models.map((model, index) => {
              const modelId = model.modelId || model.id;
              const credentialId = model.credentialId || "unbound";
              const rowKey = credentialId + ":" + model.provider + ":" + modelId + ":" + index;
              const pendingKey = credentialId + ":" + model.provider + ":" + modelId;
              const saving = pending.has(pendingKey);
              const visible = model.visible !== false;
              const canConfigure = Boolean(model.credentialId && host.setModelVisibility);
              return (
                <div key={rowKey} className={cx("grid grid-cols-[minmax(0,1fr)_auto] gap-2 px-3 py-3", columns, "sm:items-center")}>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[12px] font-medium">
                      <span className="truncate">{model.name}</span>
                      {model.selected ? (
                        <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[8px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                          Selected
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-muted-foreground sm:hidden">
                      {model.provider} · {model.credentialName || model.source || "Connected credential"}
                      {model.credentialLast4 ? " · •••• " + model.credentialLast4 : ""}
                    </div>
                  </div>
                  <div className="hidden min-w-0 sm:block">
                    <div className="truncate text-[11px] text-muted-foreground">{model.provider}</div>
                  </div>
                  <div className="hidden min-w-0 sm:block">
                    <div className="truncate text-[11px] text-muted-foreground">{model.credentialName || "Connected credential"}</div>
                    <div className="truncate text-[9px] text-muted-foreground/70">
                      {model.credentialLast4 ? "•••• " + model.credentialLast4 : model.source || "Account-owned"}
                    </div>
                  </div>
                  <div className="hidden text-[11px] text-muted-foreground sm:block">{model.tier}</div>
                  <div className="hidden text-[11px] text-muted-foreground sm:block">{model.context}</div>
                  <div className="hidden sm:block">
                    <StatusPill
                      status={model.status}
                      label={model.enabled ? "Runnable" : model.availabilityStatus === "stale" ? "Stale" : "Unavailable"}
                    />
                  </div>
                  <label className="inline-flex items-center justify-end gap-1.5 text-[10px] text-muted-foreground sm:justify-start">
                    <input
                      type="checkbox"
                      checked={visible}
                      disabled={!canConfigure || saving}
                      aria-label={`${visible ? "Hide" : "Show"} ${model.name} for ${model.credentialName || model.provider}`}
                      onChange={(event) => void updateVisibility(model, event.target.checked)}
                      className="size-3.5 accent-current disabled:opacity-40"
                    />
                    <span>{saving ? "Saving…" : visible ? "Shown" : "Hidden"}</span>
                  </label>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <EmptyState title="No provider models were returned. Refresh discovery or verify the connected credentials." />
      )}
    </div>
  );
}
function ThemesView({ themes, host, onChanged }: { themes: SettingsTheme[]; host: SettingsHost; onChanged: () => void }) {
  return <SettingsThemeGallery themes={themes} host={host} onChanged={onChanged} />;
}

const freshAgent=():SettingsAgentDraft=>({
  name:"",slug:"",description:"",instructions:"",modelId:"",
  allowedTools:[],runInBackground:false,sandboxMode:"workspace-write",
  reasoningEffort:"auto",maxConcurrentThreads:3,active:true,
});
function agentDraft(row:SettingsAgent):SettingsAgentDraft{
 return {
  name:row.name,slug:row.slug||row.role||"",
  description:row.description||"",instructions:row.instructions||"",
  modelId:row.modelId||"",allowedTools:row.allowedTools||[],
  runInBackground:row.runInBackground===true,
  sandboxMode:row.sandboxMode==="read-only"?"read-only":"workspace-write",
  reasoningEffort:row.reasoningEffort||"auto",
  maxConcurrentThreads:row.maxConcurrentThreads||3,active:row.active!==false,
 };
}
function AgentsView({snapshot,view,host,onChanged}:{
  snapshot:SettingsSnapshot;view:string;host:SettingsHost;onChanged:()=>Promise<void>;
}){
  const [selected,setSelected]=useState<SettingsAgent|null>(null);
  const [profileTab,setProfileTab]=useState<AgentProfileTab>("Identity");
  const [draft,setDraft]=useState<SettingsAgentDraft>(freshAgent);
  const initialEditorDraft=useRef<SettingsAgentDraft>(freshAgent());
  const [editing,setEditing]=useState(false);
  const [instructionsEditorOpen,setInstructionsEditorOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [policy,setPolicy]=useState<SettingsAgentPolicy>(snapshot.agentPolicy||{
    allowSubagentSpawn:false,allowFanoutExecution:false,maxSpawnDepth:1,
    externalFileProtection:true,fileDeletionProtection:true,mcpToolsProtection:true,ignoreSymlinks:false,canRunPty:false,
  });
  useEffect(()=>{
    if(snapshot.agentPolicy)setPolicy(snapshot.agentPolicy);
  },[snapshot.agentPolicy]);
  const availableModels=[...new Map(snapshot.models.filter(model=>model.enabled&&model.visible!==false).map(model=>[model.id,model] as const)).values()];
  const selectedModel=availableModels.some(model=>model.id===draft.modelId);
  const verifiedModel=availableModels.find(model=>model.id===draft.modelId);
  const effortOptions=["auto",...(verifiedModel?.reasoningEfforts||[])];
  const formClass="agent-profile-field w-full min-h-10 rounded-lg border border-foreground/50 bg-background px-3 py-2 text-[12px] text-foreground outline-none transition-colors focus:border-foreground/70 focus-visible:ring-2 focus-visible:ring-foreground/25";
  const field=(label:string,value:string,onChange:(next:string)=>void,placeholder="")=>(
    <label className="block space-y-1.5">
      <span className="text-[11px] font-medium">{label}</span>
      <input className={formClass} value={value} placeholder={placeholder} onChange={event=>onChange(event.target.value)}/>
    </label>
  );
  function startNew(template?:SettingsAgent){
    const next=template?{...agentDraft(template),modelId:"",active:true}:freshAgent();
    initialEditorDraft.current=next;
    setSelected(null);setProfileTab("Identity");
    setDraft(next);
    setError("");setInstructionsEditorOpen(false);setEditing(true);
  }
  function startEdit(agent:SettingsAgent){
    initialEditorDraft.current=agentDraft(agent);
    setSelected(agent);setProfileTab("Identity");setDraft(agentDraft(agent));setError("");setInstructionsEditorOpen(false);setEditing(true);
  }
  if(view==="subagents"&&!editing){
    const companions=host.listAgentCompanions?.()||[];
    return <Section title="Subagents" description="Each profile owns its instructions, model, permissions, appearance and optional email identity. Open a profile to configure it." action={<button type="button" onClick={()=>startNew()} disabled={!host.saveAgent} className="min-h-10 rounded-full bg-primary px-4 py-2 text-[12px] font-semibold text-primary-foreground disabled:opacity-40">+ Create subagent</button>}>
      <div className="space-y-4">
        {snapshot.agents.length ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {snapshot.agents.map(agent=>{
              const companion=companions.find(item=>item.id===agent.slug)||companions.find(item=>item.id==="geaux");
              return <button key={agent.id} type="button" onClick={()=>startEdit(agent)} aria-label={"Open profile for "+agent.name} className="agent-profile-card flex min-h-28 items-center gap-4 rounded-2xl border border-border/70 p-4 text-left transition-colors hover:border-[var(--profile-accent)] hover:bg-muted/30">
                <span className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-2xl border border-border/70 bg-muted text-lg font-semibold">
                  {companion?.portraitUrl?<img src={companion.portraitUrl} alt={companion.name} className="h-full w-full object-cover"/>:agent.name.slice(0,1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold">{agent.name}</span>
                  <span className="mt-1 block truncate text-[11px] text-muted-foreground">{agent.slug} · {agent.active?"Enabled":"Archived"}</span>
                  <span className="mt-1 block truncate text-[11px] text-muted-foreground">{agent.modelId||"No model"}{companion?" · "+companion.name:""}</span>
                </span>
                <span className="shrink-0 text-[11px] font-medium text-muted-foreground">Edit →</span>
              </button>;
            })}
          </div>
        ):<div className="rounded-2xl border border-dashed border-border/70 p-6"><p className="text-[13px] font-medium">No subagents yet.</p><p className="mt-1 text-[12px] text-muted-foreground">Create a profile to give an agent its own instructions, tools, appearance and email identity.</p></div>}
        {snapshot.agentError?<p role="alert" className="text-[11px] text-[var(--settings-warning-ink)]">{snapshot.agentError}</p>:null}
      </div>
    </Section>;
  }
  async function saveAgent(){
    if(!host.saveAgent)return;
    if(!draft.name.trim()||!draft.slug.trim()||draft.instructions.trim().length<8){
      setError("Name, unique slug and instructions (8+ characters) are required.");return;
    }
    setBusy(true);setError("");
    try{
      await host.saveAgent(draft,selected?.id);
      await onChanged();setEditing(false);
    }catch(e){setError(e instanceof Error?e.message:"Could not save this agent.");}
    finally{setBusy(false);}
  }
  async function archive(agent:SettingsAgent){
    if(!host.archiveAgent||!window.confirm("Archive "+agent.name+"? It can be restored by editing the saved profile."))return;
    setBusy(true);setError("");
    try{await host.archiveAgent(agent.id);await onChanged();}
    catch(e){setError(e instanceof Error?e.message:"Unable to archive agent.");}
    finally{setBusy(false);}
  }
  async function savePolicy(){
    if(!host.updateAgentPolicy)return;
    setBusy(true);setError("");
    try{await host.updateAgentPolicy(policy);await onChanged();}
    catch(e){setError(e instanceof Error?e.message:"Could not update execution policy.");}
    finally{setBusy(false);}
  }
  const hasUnsavedChanges = JSON.stringify(draft) !== JSON.stringify(initialEditorDraft.current);
  function exitEditor() {
    if (hasUnsavedChanges && !window.confirm("Discard unsaved agent changes?")) return;
    setEditing(false);
    setError("");
  }
  if (editing) return (
      <PluginDetailPage agentProfile open={editing} title={selected?selected.name:"New agent"} description="Configure identity, tools, model, and execution rules for this account-owned agent."
        onBack={exitEditor}>
        <AgentIdentitySurface key={selected?.id||"new"} agent={selected} draft={draft} host={host} tab={profileTab} onTab={setProfileTab}/>
        <div className="space-y-5">
          <div hidden={profileTab!=="Identity"} className="space-y-5">
          <div className="border-b border-border/70 pb-3"><h3 className="text-[13px] font-semibold">Identity</h3><p className="mt-1 text-[11px] text-muted-foreground">Choose the name and short identifier used throughout your workspace.</p></div>
          <div className="grid gap-4 sm:grid-cols-2">
          {field("Agent name",draft.name,value=>setDraft(current=>({...current,name:value})),"Brand researcher")}
          {field("Slug",draft.slug,value=>setDraft(current=>({...current,slug:value.toLowerCase()})),"brand-researcher")}
          </div>
          <label className="block space-y-1.5"><span className="text-[11px] font-medium">Description</span><textarea rows={3} className={cx(formClass,"agent-profile-description resize-y leading-relaxed")} value={draft.description} placeholder="What this agent does" onChange={event=>setDraft(current=>({...current,description:event.target.value}))}/></label>
          <div className="border-b border-border/70 pb-3 pt-2"><h3 className="text-[13px] font-semibold">Instructions & execution</h3><p className="mt-1 text-[11px] text-muted-foreground">All permissions remain subject to your connected accounts and runtime approvals.</p></div>
          <label className="block space-y-2">
            <span className="text-[11px] font-medium">Execution model (verified inventory)</span>
            <select className={formClass} value={draft.modelId} onChange={event=>setDraft(current=>({...current,modelId:event.target.value,reasoningEffort:"auto"}))}>
              <option value="">No model selected</option>
              {draft.modelId&&!selectedModel?<option value={draft.modelId}>{draft.modelId} (saved; not verified)</option>:null}
              {availableModels.map(model=><option key={model.id} value={model.id}>{model.provider}: {model.name}</option>)}
            </select>
            {!availableModels.length?<p className="text-[10px] text-[var(--settings-warning-ink)]">No verified models discovered. You can save the agent, but cannot claim it is runnable yet.</p>:null}
          </label>
          <label className="block space-y-2">
            <span className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium">
              <span>Agent instructions</span>
              <button type="button" disabled={selected?.readOnly} onClick={()=>setInstructionsEditorOpen(true)}
                className="agent-profile-action inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-3 text-[11px] disabled:opacity-40">
                <ExternalLink size={13}/> Open document editor
              </button>
            </span>
            <textarea rows={11} value={draft.instructions}
              onChange={event=>setDraft(current=>({...current,instructions:event.target.value}))}
              className={cx(formClass,"min-h-[230px] resize-y leading-relaxed")} placeholder="Describe the role, task procedure and safeguards."/>
            <span className="block text-[10px] text-muted-foreground">Edit the instructions here or open the fullscreen document canvas. Save the agent profile to persist changes.</span>
          </label>
          </div>
          <div hidden={profileTab!=="Permissions"} className="space-y-5">
          <h3 className="font-semibold">Permissions</h3>
          <p className="text-sm text-muted-foreground">Agent tool access is limited by the account's connected resources and approval policy.</p>
          <label className="block space-y-2">
            <span className="text-[11px] font-medium">Allowed tool patterns (one per line)</span>
            <textarea rows={3} value={draft.allowedTools.join("\n")}
              onChange={event=>setDraft(current=>({...current,allowedTools:event.target.value.split(/[,\n]/).map(t=>t.trim()).filter(Boolean)}))}
              className={cx(formClass,"resize-y leading-relaxed")}/>
          </label>
          </div>
          <div hidden={profileTab!=="Computer"} className="space-y-5">
          <h3 className="font-semibold">Computer & execution</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-2 text-[11px] font-medium">Reasoning effort
              <select className={formClass} value={draft.reasoningEffort} onChange={event=>setDraft(current=>({...current,reasoningEffort:event.target.value as SettingsAgentDraft["reasoningEffort"]}))}>
                {draft.reasoningEffort&&!effortOptions.includes(draft.reasoningEffort)
                  ?<option value={draft.reasoningEffort}>{draft.reasoningEffort} (saved; not verified)</option>:null}
                {effortOptions.map(value=><option key={value} value={value}>{value==="auto"?"Model default":value}</option>)}
              </select>
            </label>
            <label className="space-y-2 text-[11px] font-medium">Sandbox permissions
              <select className={formClass} value={draft.sandboxMode} onChange={event=>setDraft(current=>({...current,sandboxMode:event.target.value as SettingsAgentDraft["sandboxMode"]}))}>
                <option value="read-only">Read-only</option>
                <option value="workspace-write">Workspace write (approval rules apply)</option>
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-[11px]">
            <input type="checkbox" checked={draft.runInBackground} onChange={event=>setDraft(current=>({...current,runInBackground:event.target.checked}))}/>
            Allow background execution where supported
          </label>
          <label className="flex items-center justify-between gap-3 text-[11px]">
            <span>Maximum concurrent threads</span>
            <select value={draft.maxConcurrentThreads} className="min-h-11 rounded-lg border border-foreground/60 bg-muted/20 px-2 py-1 focus-visible:outline-2 focus-visible:outline-violet-400" onChange={event=>setDraft(current=>({...current,maxConcurrentThreads:Number(event.target.value)}))}>
              {[1,2,3,4,5,6,8,10,12].map(n=><option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 text-[11px]">
            <input type="checkbox" checked={draft.active} onChange={event=>setDraft(current=>({...current,active:event.target.checked}))}/>
            Enabled
          </label>
          </div>
          {error?<p role="alert" className="rounded-lg border border-red-500/30 p-3 text-[11px] text-[var(--settings-danger-ink)]">{error}</p>:null}
          <div hidden={profileTab==="Mail"||profileTab==="Activity"} className="agent-profile-save-row justify-end gap-2 border-t border-border/70 pt-4 max-sm:flex-col-reverse">
            <button type="button" className="agent-profile-action rounded-lg border border-border px-4 py-2 text-[14px]" onClick={exitEditor}>Back to agents</button>
            <button type="button" disabled={busy||selected?.readOnly||!host.saveAgent} onClick={()=>void saveAgent()}
              className="agent-profile-primary agent-profile-confirm px-5 py-2 text-[14px] font-semibold disabled:opacity-40">Save agent</button>
          </div>
        </div>
        <AgentInstructionsEditor
          open={instructionsEditorOpen}
          title="SOUL.md"
          value={draft.instructions}
          onChange={(instructions)=>setDraft(current=>({...current,instructions}))}
          onClose={()=>setInstructionsEditorOpen(false)}
          onSave={()=>void saveAgent()}
          saving={busy}
          saveDisabled={Boolean(selected?.readOnly)||!host.saveAgent}
          error={error}
        />
      </PluginDetailPage>
  );
  if(view==="models"){
    return <Section title="Verified model inventory" description="Discovered per credential. Missing credentials and unsupported models are never silently substituted.">
      <ModelTable models={snapshot.models} host={host} onChanged={onChanged}/>
    </Section>;
  }
  if(view==="cloud"){
    return <Section title="Cloud agent execution" description="Remote runners are separate from saved agent profiles and connected provider accounts.">
      {snapshot.cloudAgents.length ? <Catalog items={snapshot.cloudAgents} /> : (
        <div className="rounded-2xl border border-dashed border-border/70 p-6">
          <p className="text-[14px] font-medium">No remote runner is connected yet.</p>
          <p className="mt-2.5 max-w-2xl text-[12px] leading-6 text-muted-foreground">
            Your saved agent profiles and local runtime remain available. Connect a machine or hosted execution lane before expecting work to run remotely.
          </p>
          {host.openSettingsUnit ? <div className="mt-5 flex flex-wrap gap-3">
            <button type="button" onClick={() => host.openSettingsUnit?.("runtime")}
              className="min-h-11 rounded-full border border-border px-4 py-2.5 text-[12px] font-medium hover:bg-muted">Configure machines &amp; runtimes</button>
            <button type="button" onClick={() => host.openSettingsUnit?.("customize")}
              className="min-h-11 rounded-full border border-border px-4 py-2.5 text-[12px] font-medium hover:bg-muted">Manage provider connections</button>
          </div> : null}
        </div>
      )}
    </Section>;
  }
  if(view==="policy"){
    return <Section title="Agent execution policy" description="Control when AgentSam can delegate work, run in parallel, and call connected MCP tools.">
      {snapshot.agentError?<p role="alert" className="text-[12px] text-[var(--settings-warning-ink)]">{snapshot.agentError}</p>:null}
      <div className="space-y-4 rounded-2xl border border-border/70 p-5">
        <label className="block space-y-2 text-[12px]">
          <span className="font-medium">Default approval mode</span>
          <select className={formClass} value={policy.approvalMode||"ask"} onChange={event=>setPolicy(current=>({...current,approvalMode:event.target.value as SettingsAgentPolicy["approvalMode"]}))}>
            <option value="ask">Ask for approval</option><option value="auto">Auto (allowlisted actions)</option><option value="custom">Custom policy</option>
          </select>
        </label>
        {([
          ["networkEnabled","Network access","Account policy for network-capable tools."],
          ["mcpEnabled","MCP tools","Account policy for registered MCP tools."],
          ["allowSubagentSpawn","Allow subagent spawning","Permit approved agent profiles to delegate work."],
          ["allowFanoutExecution","Allow parallel agent execution","Enable authorized fanout across eligible agent profiles."],
          ["externalFileProtection","Protect external files","Account policy for files outside the selected workspace; does not grant access."],
          ["fileDeletionProtection","Protect file deletion","Require protection for destructive file operations."],
          ["mcpToolsProtection","Protect MCP tools","Require MCP tool protection at the execution host."],
          ["ignoreSymlinks","Ignore symbolic links","Exclude symlinks when traversing a workspace."],
          ["canRunPty","Allow terminal sessions","Allow eligible terminal hosts to request PTY execution; device authentication is still required."],
        ] as const).map(([key,title,desc])=>(
          <label key={key} className="flex cursor-pointer items-center justify-between gap-3 border-b border-border/60 py-2">
            <span><span className="block text-[12px] font-medium">{title}</span>
            <span className="block text-[10px] text-muted-foreground">{desc}</span></span>
            <input type="checkbox" checked={policy[key]===true}
              onChange={event=>setPolicy(current=>({...current,[key]:event.target.checked}))}
              className="size-4 accent-primary"/>
          </label>
        ))}
        <label className="block space-y-2 text-[12px]">
          <span className="font-medium">Maximum spawn depth</span>
          <select className={formClass} value={policy.maxSpawnDepth}
            onChange={event=>setPolicy(current=>({...current,maxSpawnDepth:Number(event.target.value)}))}>
            {[0,1,2,3,4,5].map(value=><option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        {error?<p role="alert" className="text-[11px] text-[var(--settings-danger-ink)]">{error}</p>:null}
        <button type="button" onClick={()=>void savePolicy()} disabled={busy||!host.updateAgentPolicy||!!snapshot.agentError}
          className="min-h-11 rounded-full bg-primary px-5 py-2.5 text-[13px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50">
          Save execution policy
        </button>
      </div>
    </Section>;
  }
  return (
    <div className="agent-profiles space-y-5">
      <Section title="My agents"
        action={<button type="button" onClick={()=>startNew()} disabled={!host.saveAgent}
          className="agent-profile-primary inline-flex items-center gap-2 px-5 py-2 text-[14px] font-semibold disabled:opacity-50">
          <Plus className="size-3.5"/> New agent
        </button>}>
        {snapshot.agentError?<p role="alert" className="rounded-xl border border-amber-500/30 p-4 text-[12px] text-[var(--settings-warning-ink)]">
          Failed to load account agent records: {snapshot.agentError}
        </p>:snapshot.agents.length?(
          <div className="agent-profile-grid">
            {snapshot.agents.map(agent=>(
              <article key={agent.id} className="agent-profile-card p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Bot className="size-5 shrink-0 text-muted-foreground"/>
                    <div className="min-w-0"><p className="truncate text-[14px] font-semibold">{agent.name}</p>
                    <p className="text-[11px] text-muted-foreground">/{agent.slug}</p></div>
                  </div>
                  <span className={cx("rounded-full px-2.5 py-1 text-[11px] font-medium",agent.active?"agent-profile-enabled":"bg-muted text-muted-foreground")}>
                    {agent.active?"Enabled":"Archived"}
                  </span>
                </div>
                <p className="mt-3 line-clamp-2 text-[12px] leading-5 text-muted-foreground">{agent.description||"No description"}</p>
                <p className="mt-2.5 truncate text-[11px] text-muted-foreground">Model: {agent.modelId||"Unassigned"}</p>
                <div className="mt-5 flex gap-2 border-t border-border/70 pt-4">
                  <button type="button" className="agent-profile-action rounded-lg border border-border px-4 py-2 text-[13px] font-medium hover:bg-muted" onClick={()=>startEdit(agent)}>
                    {agent.readOnly?"View":"Edit"} profile
                  </button>
                  {!agent.readOnly&&agent.active&&host.archiveAgent?
                    <button type="button" disabled={busy} className="agent-profile-action rounded-lg px-4 py-2 text-[13px] font-medium text-muted-foreground hover:text-[var(--settings-danger-ink)]" onClick={()=>void archive(agent)}>Archive</button>:null}
                </div>
              </article>
            ))}
          </div>
        ):<p className="rounded-xl border border-dashed border-border/70 p-6 text-[12px] text-muted-foreground">
          No personal agent profiles are enabled in this account. Create one or start from a registered platform template.
        </p>}
      </Section>
      <Section title="Available templates" description="Existing platform agent profiles. Copy a template into your account before making changes.">
        <div className="agent-profile-grid">
          {(snapshot.agentTemplates||[]).map(agent=>(
            <button type="button" key={agent.id} onClick={()=>startNew(agent)} className="agent-profile-card p-5 text-left hover:border-[var(--profile-accent)]">
              <p className="text-[13px] font-semibold">{agent.name}</p>
              <p className="mt-1.5 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{agent.description||"Reusable agent template"}</p>
              <p className="mt-2.5 text-[13px] font-medium text-[var(--profile-accent-ink)]">Create from template →</p>
            </button>
          ))}
        </div>
      </Section>

    </div>
  );
}

function CustomizeView({
  snapshot,
  view,
  host,
  onChanged,
}: {
  snapshot: SettingsSnapshot;
  view: string;
  host: SettingsHost;
  onChanged: () => Promise<void>;
}) {
  if (view === "plugins") {
    return <PluginCustomizeView plugins={snapshot.plugins} pluginsError={snapshot.pluginsError} host={host} onChanged={onChanged} />;
  }
  if (view === "mcps") {
    return <PluginCustomizeView plugins={snapshot.plugins} pluginsError={snapshot.pluginsError} host={host} onChanged={onChanged} mcpOnly />;
  }
  if (view === "widgets") {
    return <WidgetCustomizeView widgets={snapshot.widgets} host={host} onChanged={onChanged} />;
  }
  if (view === "commands") {
    const access = snapshot.catalogAccess?.commands;
    if (access?.create && access.update && access.remove) {
      return <CatalogRegistryView kind="commands" items={snapshot.commands} access={access} host={host} onChanged={onChanged} />;
    }
    return <CommandRegistryView items={snapshot.commands} host={host} onChanged={onChanged} />;
  }
  if (view === "hooks") {
    const access = snapshot.catalogAccess?.hooks;
    if (access?.create && access.update && access.remove) {
      return <CatalogRegistryView kind="hooks" items={snapshot.hooks} access={access} host={host} onChanged={onChanged} />;
    }
    return <HooksRegistryView items={snapshot.hooks} access={access}
      error={snapshot.catalogErrors?.hooks} host={host} onChanged={onChanged} />;
  }
  if(view === "subagents") {
    return <AgentsView snapshot={snapshot} view="subagents" host={host} onChanged={onChanged}/>;
  }

  const registries: Record<CatalogRegistryKind, SettingsCatalogItem[]> = {
    mcps: snapshot.mcps,
    skills: snapshot.skills,
    rules: snapshot.rules,
    commands: snapshot.commands,
    hooks: snapshot.hooks,
  };
  const kind = (view in registries ? view : "skills") as CatalogRegistryKind;
  return (
    <CatalogRegistryView
      kind={kind}
      items={registries[kind]}
      access={snapshot.catalogAccess?.[kind]}
      host={host}
      onChanged={onChanged}
    />
  );
}

function SettingsHomeRow({
  icon: Icon,
  label,
  description,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[64px] w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted/70 text-muted-foreground">
        <Icon className="size-[18px]" strokeWidth={1.8} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{description}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
    </button>
  );
}

function GeneralView({
  snapshot,
  host,
  onChanged,
  view,
  onViewChange,
  securityView = false,
}: {
  snapshot: SettingsSnapshot | null;
  host: SettingsHost;
  onChanged: () => Promise<void>;
  view: string;
  onViewChange: (view: string) => void;
  securityView?: boolean;
}) {
  const [preferences, setPreferences] = useState<SettingsGeneralPreferences>(
    snapshot?.general.preferences || { openLastProject: false, showRuntimeReceipts: false },
  );
  const [accountProfile, setAccountProfile] = useState<SettingsAccountProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (snapshot?.general.preferences) setPreferences(snapshot?.general.preferences);
  }, [snapshot?.general.preferences]);

  useEffect(() => {
    let active = true;
    setAccountProfile(null);
    if (!host.account || (view !== "overview" && view !== "")) {
      return () => { active = false; };
    }
    const account = host.account;
    void settingsReadWithTimeout(() => account.readAccount())
      .then((overview) => { if (active) setAccountProfile(overview.profile); })
      .catch(() => { if (active) setAccountProfile(null); });
    return () => { active = false; };
  }, [host.account, view]);

  async function save() {
    if (!host.updateGeneralPreferences || !snapshot?.general.preferences) return;
    setBusy(true);
    setError("");
    try {
      await host.updateGeneralPreferences(preferences);
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save preferences");
    } finally {
      setBusy(false);
    }
  }

  const openUnit = (unit: SettingsUnitId) => host.openSettingsUnit?.(unit);
  const backToOverview = () => onViewChange("overview");

  if (view === "account") {
    return (
      <div className="w-full min-w-0">
        <button
          type="button"
          onClick={backToOverview}
          className="mb-4 inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
          <span>Settings</span>
        </button>
        <header className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <h1 className="text-xl font-semibold tracking-tight">Account</h1>
          {securityView && <button type="button" className="min-h-10 rounded-lg border border-border px-3 text-sm font-medium hover:bg-muted" onClick={() => onViewChange("security")}>Passkeys &amp; security</button>}
        </header>
        {host.account ? <SettingsAccountPanel host={host.account} /> : (
          <p role="status" className="rounded-xl border border-border/70 p-4 text-sm text-muted-foreground">
            Account management isn't available on this host.
          </p>
        )}
      </div>
    );
  }

  if (view === "preferences") {
    return (
      <div className="w-full min-w-0">
        <button
          type="button"
          onClick={backToOverview}
          className="mb-4 inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
          <span>Settings</span>
        </button>
        <h1 className="mb-4 text-[18px] font-semibold tracking-tight">Preferences</h1>
        <section className="overflow-hidden rounded-2xl border border-border/70 bg-card">
          {([
            ["openLastProject", "Open last project", "Restore the project you were using when AgentSam opens."],
            ["showRuntimeReceipts", "Show runtime receipts", "Show execution and verification receipts when available."],
          ] as const).map(([key, label, description], index) => (
            <label
              key={key}
              className={cx(
                "flex min-h-[72px] items-center justify-between gap-4 px-4 py-3",
                index ? "border-t border-border/60" : "",
              )}
            >
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-foreground">{label}</span>
                <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">{description}</span>
              </span>
              <input
                type="checkbox"
                checked={preferences[key]}
                disabled={busy || !snapshot?.general.preferences || !!snapshot.general.preferencesError}
                onChange={(event) => setPreferences((current) => ({ ...current, [key]: event.target.checked }))}
                className="size-5 shrink-0 accent-primary"
              />
            </label>
          ))}
        </section>
        {!snapshot?.general.preferences || snapshot.general.preferencesError ? (
          <div role="status" className="mt-3 rounded-xl border border-border p-3 text-sm">
            <p>{snapshot?.general.preferencesError || "Account preferences could not be verified yet."} Changes cannot be saved until verified preferences are available.</p>
            <button type="button" disabled={busy} className="mt-3 min-h-10 rounded-lg border border-border px-3 hover:bg-muted" onClick={() => {
              setBusy(true); setError("");
              void onChanged().catch(() => setError("Could not reload preferences. Retry to check again.")).finally(() => setBusy(false));
            }}>Reload preferences</button>
          </div>
        ) : null}
        {error ? <p role="alert" className="mt-3 text-[12px] text-[var(--settings-danger-ink)]">{error}</p> : null}
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            disabled={busy || !snapshot?.general.preferences || !!snapshot.general.preferencesError || !host.updateGeneralPreferences}
            onClick={() => void save()}
            className="min-h-10 rounded-full bg-primary px-5 text-[12px] font-semibold text-primary-foreground disabled:opacity-50"
          >
            {busy ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>
    );
  }

  const initials = (accountProfile?.displayName || accountProfile?.email || "A").trim().slice(0, 1).toUpperCase();
  const groups = [
    {
      title: "General",
      rows: [
        ...(securityView ? [{ icon: ShieldCheck, label: "Passkeys & security", description: "Manage passwordless sign-in and security", onClick: () => onViewChange("security") }] : []),
        { icon: Settings, label: "Preferences", description: "Startup and everyday application behavior", onClick: () => onViewChange("preferences") },
        { icon: Bell, label: "Notifications", description: "Choose what AgentSam should notify you about", onClick: () => openUnit("notifications") },
        { icon: BarChart3, label: "Plan & Usage", description: "Usage, activity and account limits", onClick: () => openUnit("usage") },
      ],
    },
    {
      title: "AgentSam",
      rows: [
        { icon: SlidersHorizontal, label: "Customize", description: "Plugins, apps, widgets, tools and skills", onClick: () => openUnit("customize") },
        { icon: Bot, label: "Agents", description: "Agents, models, cloud execution and policies", onClick: () => openUnit("agents") },
      ],
    },
    {
      title: "Workspace",
      rows: [
        { icon: Palette, label: "Brand & Design", description: "Brand identity and design systems", onClick: () => openUnit("design") },
        { icon: Paintbrush, label: "Themes", description: "Product themes and navigation", onClick: () => openUnit("themes") },
        { icon: Database, label: "Storage", description: "Connected storage and project destinations", onClick: () => openUnit("storage") },
      ],
    },
    {
      title: "Connections",
      rows: [
        { icon: Globe2, label: "Browser & Network", description: "Browser, device tunnel and provider connections", onClick: () => openUnit("network") },
        { icon: KeyRound, label: "Keys & Secrets", description: "Account credentials and provider secrets", onClick: () => openUnit("keys") },
      ],
    },
    {
      title: "Developer",
      rows: [
        { icon: GitPullRequest, label: "Git & PRs", description: "Repositories, branches and pull requests", onClick: () => openUnit("git-prs") },
        { icon: Code2, label: "Codebase", description: "Repository indexing and code intelligence", onClick: () => openUnit("codebase") },
        { icon: Cpu, label: "Machines & Runtimes", description: "Local and cloud execution environments", onClick: () => openUnit("runtime") },
        { icon: Webhook, label: "Operations", description: "Webhooks, email routing and delivery activity", onClick: () => openUnit("operations") },
        { icon: BookOpen, label: "Docs", description: "AgentSam capability and product documentation", onClick: () => openUnit("docs") },
      ],
    },
  ];

  return (
    <div className="w-full min-w-0 space-y-6">
      <h1 className="text-xl font-semibold tracking-tight text-foreground">Settings</h1>

      <button
        type="button"
        onClick={() => onViewChange("account")}
        className="flex min-h-[88px] w-full items-center gap-4 rounded-xl border border-border/70 bg-card px-5 py-4 text-left transition-colors hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      >
        <AccountAvatar key={accountProfile?.id} profile={accountProfile} initials={initials}
          className="size-14 border border-border text-[18px]" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-semibold text-foreground">Account</span>
          <span className="mt-0.5 block break-words text-sm text-muted-foreground">
            {accountProfile?.displayName || accountProfile?.email || "Manage your account"}
          </span>
          <span className="mt-0.5 block text-[11px] text-muted-foreground/80">
            {accountProfile?.email ? "Profile, sign-in and security" : "Profile and sign-in settings"}
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
      </button>

      <div className="grid items-start gap-5" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,420px),1fr))" }}>
      {groups.map((group) => (
        <section key={group.title} className="min-w-0">
          <h2 className="mb-2 text-sm font-semibold text-foreground">{group.title}</h2>
          <div className="overflow-hidden rounded-xl border border-border/70 bg-card divide-y divide-border/60">
            {group.rows.map((row) => <SettingsHomeRow key={row.label} {...row} />)}
          </div>
        </section>
      ))}
      </div>
    </div>
  );
}

export { readShellAppearancePreference, type ShellAppearancePreference } from "../appearance";

/** Brand identity is not a theme. Themes and editor appearance have separate Settings units. */
function DesignView({snapshot,host}:{
  snapshot:SettingsSnapshot;host:SettingsHost;onChanged:()=>Promise<void>;
}) {
  const brandPlugin=snapshot.plugins.find(plugin=>plugin.pluginKey==="agentsam-brand");
  const connected=Boolean(brandPlugin?.setupStatus==="connected" && brandPlugin.enabled);
  const [context,setContext]=useState<{pluginKey:string;contextTool:string;result:unknown}|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [brandSlug,setBrandSlug]=useState(()=>typeof window==="undefined"?"":new URLSearchParams(window.location.search).get("brand")||"");
  useEffect(()=>{
    let cancelled=false;
    setContext(null);
    setError("");
    if(!connected || !brandPlugin?.id || !host.readPluginWorkspace)return;
    setLoading(true);
    const requestedSlug=typeof window==="undefined"?brandSlug:new URLSearchParams(window.location.search).get("brand")||brandSlug;
    void host.readPluginWorkspace(brandPlugin.id,{brandSlug:requestedSlug||undefined}).then(value=>{
      if(!cancelled)setContext(value);
    }).catch(reason=>{
      if(!cancelled)setError(reason instanceof Error?reason.message:"Unable to read brand registry.");
    }).finally(()=>{if(!cancelled)setLoading(false);});
    return()=>{cancelled=true;};
  },[connected,brandPlugin?.id,host]);
  async function refreshBrandWorkspace() {
    if(!connected || !brandPlugin?.id || !host.readPluginWorkspace)return;
    setLoading(true);
    setError("");
    try {
      const requestedSlug=typeof window==="undefined"?brandSlug:new URLSearchParams(window.location.search).get("brand")||brandSlug;
      setContext(await host.readPluginWorkspace(brandPlugin.id,{brandSlug:requestedSlug||undefined}));
    } catch(reason) {
      setError(reason instanceof Error?reason.message:"Unable to refresh brand registry.");
    } finally {
      setLoading(false);
    }
  }
  const wrapped=context?.result&&typeof context.result==="object"&&!Array.isArray(context.result)
    ? context.result as Record<string,unknown>:null;
  const data=wrapped?.data&&typeof wrapped.data==="object"&&!Array.isArray(wrapped.data)
    ? wrapped.data as Record<string,unknown>:wrapped;
  return (
    <div className="space-y-5">
      <Section title="Brand identity" description="One shared multi-brand workspace backed by the existing brands registry, account-owned assets and approved BrandContract revisions.">
        {snapshot.pluginsError?(
          <div role="alert" className="rounded-xl border border-border/70 p-5">
            <p className="text-[13px] font-medium">Brand connection status unavailable</p>
            <p className="mt-2 text-[12px] text-muted-foreground">{snapshot.pluginsError}</p>
          </div>
        ):!connected?(
          <div className="rounded-xl border border-border/70 p-5">
            <p className="text-[13px] font-medium">Brand identity is not connected</p>
            <p className="mt-2 text-[12px] text-muted-foreground">
              Connect AgentSam Brand to inspect and manage the canonical multi-brand registry. Themes and editor appearance remain separate.
            </p>
            {host.openSettingsUnit?<button type="button" onClick={()=>host.openSettingsUnit?.("customize")}
              className="mt-4 rounded-lg border border-border px-3 py-2 text-[12px] hover:bg-muted">Open plugin connections →</button>:null}
          </div>
        ):loading && !data?<p role="status" className="text-[12px] text-muted-foreground">Loading your canonical brand registry…</p>
        :error && !data?<p role="alert" className="rounded-xl border border-amber-500/30 p-4 text-[12px] text-[var(--settings-warning-ink)]">{error}</p>
        :data?<div className="space-y-3">
          <BrandPluginWorkspace
            data={data}
            initialBrandSlug={brandSlug}
            onBrandSelected={setBrandSlug}
            onCreateBrand={host.createBrand?input=>host.createBrand!(input):undefined}
            onUpdateBrand={host.updateBrand?(slug,input)=>host.updateBrand!(slug,input):undefined}
            onRefresh={refreshBrandWorkspace}
          />
          {error?<p role="alert" className="text-[11px] text-[var(--settings-warning-ink)]">{error}</p>:null}
          {host.openPluginWorkspace?<button type="button" onClick={()=>host.openPluginWorkspace?.("agentsam-brand",brandSlug||undefined)}
            className="rounded-lg border border-border px-3 py-2 text-[12px] hover:bg-muted">Enter full Brand workspace →</button>:null}
        </div>
        :<div className="rounded-xl border border-dashed border-border/70 p-5">
          <p className="text-[13px] font-medium">Brand workspace has no response</p>
          <p className="mt-2 text-[12px] text-muted-foreground">The connection is present, but no registry data was returned.</p>
          <button type="button" onClick={()=>void refreshBrandWorkspace()} className="mt-3 rounded-lg border border-border px-3 py-2 text-[12px]">Retry</button>
        </div>}
      </Section>
      <Section title="Brand implementation" description="Logo and media assets, design tokens, application themes and campaign materials express the identity; they do not define it.">
        <p className="text-[12px] text-muted-foreground">
          Visual implementation belongs to its associated assets and applications. Theme installation and appearance settings remain under Themes—not Brand &amp; Design.
        </p>
        {host.openSettingsUnit?<button type="button" onClick={()=>host.openSettingsUnit?.("themes")}
          className="mt-3 rounded-lg border border-border px-3 py-2 text-[12px] hover:bg-muted">View themes separately →</button>:null}
      </Section>
      <Section title="Design spec sheet" description="Every token, type size, radius and component rule for a theme. Pair any brand's colors with any spec's structure to check it before you ship it.">
        <SettingsDesignSpecSheet themes={snapshot.themes}
          onOpenThemes={host.openSettingsUnit?()=>host.openSettingsUnit?.("themes"):undefined}/>
      </Section>
    </div>
  );
}

function GitView({snapshot,host}:{snapshot:SettingsSnapshot;host:SettingsHost}) {
  const data=snapshot.integrationStatus;
  const github=data?.providers.find(provider=>provider.provider==="github");
  const connection=snapshot.plugins.find(plugin=>
    plugin.providerKey==="github" && plugin.kind==="oauth" && Boolean(plugin.connectionRef)
  );
  const [verification,setVerification]=useState<"idle"|"checking"|"verified"|"failed">("idle");
  const [verifiedRepoCount,setVerifiedRepoCount]=useState(0);
  const [verifiedHasMore,setVerifiedHasMore]=useState(false);
  const [verificationError,setVerificationError]=useState("");

  const verifyAccess=async()=>{
    if (!connection || !host.listPluginRepositories) return;
    setVerification("checking");
    setVerificationError("");
    try {
      const result=await host.listPluginRepositories(connection.id);
      setVerifiedRepoCount(result.repositories.length);
      setVerifiedHasMore(result.hasMore);
      setVerification("verified");
    } catch (error) {
      const code=error instanceof Error?error.message:"";
      setVerificationError(
        code==="github_repositories_unreachable"
          ? "AgentSam could not reach GitHub from its Worker. The stored grant has not been verified; inspect Worker connectivity and retry."
          : code==="github_repository_access_denied"
          ? "GitHub rejected the saved authorization. Reconnect the GitHub plugin, then verify again."
          : "A live GitHub repository read failed. Check your connected GitHub account and retry."
      );
      setVerifiedRepoCount(0);
      setVerifiedHasMore(false);
      setVerification("failed");
    }
  };

  return (
    <>
      <Section title="GitHub authorization" description="A recorded OAuth grant and a successful live repository read are separate states.">
        {!data?.available ? (
          <p role="status" className="rounded-xl border border-amber-500/25 p-4 text-[12px] text-foreground">
            OAuth connection status is unavailable. No disconnected state is inferred.
          </p>
        ) : (
          <div className="rounded-xl border border-border/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[13px] font-medium">GitHub</span>
              <StatusPill status={verification==="verified"?"healthy":verification==="failed"?"attention":"unknown"}
                label={verification==="verified"?"Repository read verified":verification==="failed"?"Verification failed":github?.activeCount?"OAuth grant recorded · unverified":"No active grant recorded"}/>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              {verification==="verified"
                ? `Live GitHub API read succeeded for ${verifiedRepoCount} repositor${verifiedRepoCount===1?"y":"ies"}${verifiedHasMore?" (first 100 returned)":""}. This does not grant new write permissions.`
                : github?.activeCount
                  ? "A GitHub OAuth record exists. Token refresh, live API authorization and repository access are not established until verification succeeds."
                  : "No active GitHub OAuth grant was found in the current account. Connect GitHub through Customize → Plugins."}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {connection && host.listPluginRepositories ? (
                <button type="button" disabled={verification==="checking"} onClick={()=>void verifyAccess()}
                  className="rounded-lg border border-border px-3 py-2 text-[12px] font-medium hover:bg-muted disabled:opacity-50">
                  {verification==="checking"?"Checking GitHub…":verification==="verified"?"Recheck GitHub access":"Verify GitHub access"}
                </button>
              ) : null}
              {host.openSettingsUnit ? (
                <button type="button" onClick={()=>host.openSettingsUnit?.("customize")}
                  className="rounded-lg border border-border px-3 py-2 text-[12px] hover:bg-muted">
                  Manage GitHub plugin
                </button>
              ) : null}
            </div>
            {verificationError ? (
              <p role="alert" className="mt-3 text-[12px] text-[var(--settings-warning-ink)]">{verificationError}</p>
            ) : null}
          </div>
        )}
      </Section>
      <Section title="Registered repositories" description="Account-owned references from code_repositories. These are not live GitHub API results.">
        {!data?.repositoriesAvailable ? (
          <p className="text-[12px] text-muted-foreground">Repository registry unavailable.</p>
        ) : data.repositories.length ? (
          <div className="divide-y divide-border/70 rounded-xl border border-border/70">
            {data.repositories.map(repo=>(
              <div key={repo.id} className="flex flex-wrap justify-between gap-3 p-4">
                <div className="min-w-0">
                  <p className="break-words text-[12px] font-medium">{repo.fullName||repo.name}</p>
                  <p className="mt-1 text-[10px] text-muted-foreground">{repo.provider} · branch {repo.defaultBranch||"unspecified"}</p>
                </div>
                <span className="text-[10px] text-muted-foreground">Registered</span>
              </div>
            ))}
          </div>
        ) : <p className="rounded-xl border border-dashed border-border/70 p-5 text-[12px] text-muted-foreground">
          No repositories are registered to this account.
        </p>}
      </Section>
      <p className="text-[11px] text-muted-foreground">
        Repository verification is read-only. PR enforcement and repository mutation require their existing host-owned authorization and policy checks.
      </p>
    </>
  );
}

function CodebaseView({ snapshot }: { snapshot: SettingsSnapshot }) {
  return (
    <>
      <Section title="Repository intelligence" description={snapshot.codebase.policy}>
        <div className="grid gap-3 sm:grid-cols-3">
          <MetricCard label="Indexed files" value={snapshot.codebase.indexedFiles} detail="Current code index" />
          <MetricCard label="Symbols" value={snapshot.codebase.symbols} detail="AST nodes" />
          <MetricCard label="Dependencies" value={snapshot.codebase.dependencies} detail="Graph edges" />
        </div>
      </Section>
      <Section title="Indexing status" description="Repository indexing settings are reported by the connected codebase service; this screen does not invent or change an index policy.">
        <div className="rounded-lg border border-border/70 px-3">
          <PreferenceRow label="Current branch" description="Repository ref used for deterministic inspection." value={snapshot.codebase.branch} />
          <PreferenceRow label="Indexing policy" description="Latest policy state reported by the repository host." value={snapshot.codebase.policy} />
        </div>
      </Section>
    </>
  );
}

function NetworkView({ snapshot, host }: { snapshot: SettingsSnapshot; host: SettingsHost }) {
  return (
    <Section title="Browser & network capabilities" description="Local, OAuth and tunnel state are separate capabilities.">
      <div className="rounded-lg border border-border/70 px-3">
        <PreferenceRow label="Browser runtime" description="Browser automation availability." value={snapshot.network.browser} />
        <PreferenceRow label="Device tunnel" description="Most recently recorded health of registered local connections." value={snapshot.network.tunnel} />
        <PreferenceRow label="Cloudflare OAuth" description="Connected infrastructure account." value={snapshot.network.oauth} />
        <PreferenceRow label="Connections API" description="Reachability of the account connections registry during this refresh." trailing={<StatusPill status={snapshot.network.health} />} />
      </div>
      {host.openSettingsUnit && <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => host.openSettingsUnit?.("runtime")}
          className="rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted">
          Machines & Runtimes · connect terminal
        </button>
        <button type="button" onClick={() => host.openSettingsUnit?.("customize")}
          className="rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted">
          Manage provider OAuth
        </button>
      </div>}
    </Section>
  );
}

function StorageView({ snapshot, host, onChanged }: {
  snapshot:SettingsSnapshot;host:SettingsHost;onChanged:()=>Promise<void>;
}) {
  return <SettingsStoragePanel snapshot={snapshot} host={host} onChanged={onChanged}/>;
}

function UsageView({ metrics, host }: { metrics: SettingsUsage[]; host: SettingsHost }) {
  const [report, setReport] = useState<{ host: SettingsHost; metrics: SettingsUsage[] } | null>(null);
  const [failure, setFailure] = useState<{ host: SettingsHost; message: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const canRead = Boolean(host.readToolUsage);
  const result = canRead ? (report?.host === host ? report.metrics : null) : metrics;
  const error = failure?.host === host ? failure.message : null;
  const loading = canRead && result === null && error === null;
  useEffect(() => {
    if (!host.readToolUsage) return;
    let active = true;
    setReport(null);
    setFailure(null);
    void settingsReadWithTimeout(() => host.readToolUsage!()).then(value => {
      if (active) setReport({ host, metrics: value });
    }).catch(cause => {
      const code = cause instanceof Error ? cause.message : "";
      if (active) setFailure({ host, message: code === "session_required"
        ? "Sign in with your account again, then retry."
        : code === "settings_access_denied"
          ? "This session does not have access to account usage. Check your account and permissions."
          : "The account usage service could not verify current tool receipts. Retry to check again." });
    });
    return () => { active = false; };
  }, [host, refresh]);
  return (
    <div className="grid min-w-0 items-start gap-6" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,420px),1fr))" }}>
      <SettingsBillingPanel host={host} />
      <section className="min-w-0 space-y-4" aria-label="Measured platform usage">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">Recorded tool usage</h2>
            <p className="mt-1 text-sm leading-5 text-muted-foreground">Account tool receipts for the last 30 days; not invoiced or total provider costs.</p>
          </div>
          {canRead && <button type="button" className="min-h-11 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted disabled:opacity-60" disabled={loading} onClick={() => { setReport(null); setFailure(null); setRefresh(value => value + 1); }}>
            <RefreshCw className="mr-2 inline size-4" aria-hidden="true" />{loading ? "Checking…" : "Refresh usage"}
          </button>}
        </header>
        {loading ? <div role="status" className="rounded-xl border border-border bg-card p-4">
          <p className="text-sm font-medium">Checking account tool receipts…</p>
          <div aria-hidden="true" className="mt-4 space-y-3">
            <div className="h-5 w-2/3 animate-pulse rounded bg-muted" /><div className="h-5 w-1/2 animate-pulse rounded bg-muted" />
          </div>
        </div> : error || !result?.length ? <div role={error ? "alert" : "status"} className="rounded-xl border border-border bg-card p-4">
          <p className="text-sm font-semibold">{error ? "Usage unavailable" : "No verified usage data"}</p>
          <p className="mt-2 text-sm leading-5 text-muted-foreground">{error || "This host does not provide verified tool usage measurements. No total spend can be inferred."}</p>
          {canRead && <button type="button" className="mt-4 min-h-11 rounded-lg border border-border px-3 text-sm font-medium hover:bg-muted" onClick={() => { setReport(null); setFailure(null); setRefresh(value => value + 1); }}>Retry usage</button>}
        </div> : <dl className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {result.map((metric) => <div key={metric.label} className="min-w-0 px-4 py-4">
            <dt className="text-sm font-medium text-muted-foreground">{metric.label}</dt>
            <dd className="mt-1 break-words text-2xl font-semibold tracking-tight tabular-nums">{metric.value}</dd>
            <dd className="mt-2 break-words text-xs leading-5 text-muted-foreground">{metric.detail}</dd>
          </div>)}
        </dl>}
        {host.openUsageAnalytics && <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 text-sm font-medium hover:bg-muted" onClick={() => host.openUsageAnalytics?.()}>Open platform usage analytics <ArrowUpRight className="size-4" aria-hidden="true" /></button>}
      </section>
    </div>
  );
}

const CHANNEL_ROWS: Array<{
  id: keyof SettingsNotificationChannels;
  label: string;
  description: string;
}> = [
  {
    id: "in_app",
    label: "In-app inbox",
    description: "Show notices in AgentSam for this account.",
  },
  {
    id: "email",
    label: "Email",
    description: "Deliver through the notification email on this account.",
  },
  {
    id: "push",
    label: "Web push",
    description: "Alerts on your phone or computer, even when Agent Sam is closed.",
  },
  {
    id: "imessage",
    label: "iMessage / SMS",
    description: "Text approvals and alerts to the number above from your Mac.",
  },
];

function defaultNotificationProfile(snapshot: SettingsSnapshot): SettingsNotificationProfile {
  if (snapshot.notificationProfile) return snapshot.notificationProfile;
  return {
    email: "",
    phone: "",
    loginEmail: null,
    channels: { email: true, push: false, imessage: false, in_app: true },
    events: snapshot.notifications,
  };
}

function PushDeviceRow({
  device,
  disabled,
  onEnabled,
}: {
  device: SettingsPushDevice;
  disabled: boolean;
  onEnabled: () => Promise<void>;
}) {
  const [state, setState] = useState<SettingsPushDeviceState | null>(null);
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState("");
  const refresh = useCallback(async () => {
    try { setState(await device.state()); } catch { setState(null); }
  }, [device]);
  useEffect(() => { void refresh(); }, [refresh]);

  async function run(action: () => Promise<void>, done: string) {
    setWorking(true);
    setNote("");
    try {
      await action();
      setNote(done);
    } catch (e) {
      setNote(e instanceof Error ? friendlyPushError(e.message) : "Something went wrong");
    } finally {
      setWorking(false);
      await refresh();
    }
  }

  if (!state) return null;
  const blocked = !state.supported || state.permission === "denied" || !state.configured;
  const status = !state.supported
    ? "This browser can't receive push alerts. On iPhone, add AgentSam to your Home Screen (Share → Add to Home Screen), open it from there, then turn alerts on."
    : state.permission === "denied"
      ? "Alerts are blocked for this site. Open your browser's site settings for AgentSam, allow Notifications, then come back and turn alerts on."
      : !state.configured
        ? "Push isn't configured on the server yet. Email and iMessage below still work; check back after the next deploy."
        : state.subscribed
          ? `This device is receiving alerts${state.deviceCount > 1 ? ` (${state.deviceCount} devices registered on this account)` : ""}.`
          : "This device isn't receiving alerts yet.";
  const button = "rounded-lg border border-border px-3 py-1.5 text-[11px] font-medium hover:bg-muted/40 disabled:opacity-50";
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border/50 py-3">
      <p className="min-w-0 flex-1 text-[11px] text-muted-foreground">{note || status}</p>
      {state.subscribed ? (
        <>
          <button type="button" className={button} disabled={working || disabled} onClick={() => void run(() => device.sendTest(), "Test alert sent.")}>Send test</button>
          <button type="button" className={button} disabled={working || disabled} onClick={() => void run(() => device.disable(), "Alerts turned off on this device.")}>Turn off here</button>
        </>
      ) : (
        blocked ? (
          <button type="button" className={button} disabled={working} onClick={() => void refresh()}>Check again</button>
        ) : (
          <button type="button" className={button} disabled={working || disabled} onClick={() => void run(async () => { await device.enable(); await onEnabled(); }, "Alerts are on for this device.")}>Turn on for this device</button>
        )
      )}
    </div>
  );
}

function friendlyPushError(code: string) {
  if (code === "permission_denied") return "Alerts are blocked for this site in your browser settings.";
  if (code === "vapid_not_configured") return "Push alerts aren't set up for this workspace yet.";
  if (code === "no_devices") return "No device is registered for alerts yet.";
  return "Couldn't update alerts on this device.";
}

function NotifyStatusPanel({
  host,
  profile,
  onTurnOnAll,
}: {
  host: SettingsHost;
  profile: SettingsNotificationProfile;
  onTurnOnAll: () => Promise<void>;
}) {
  const [status, setStatus] = useState<SettingsNotifyStatus | null>(null);
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const refresh = useCallback(async () => {
    if (!host.notifyChannels) return;
    try { setStatus(await host.notifyChannels.status()); } catch { setStatus(null); }
  }, [host]);
  useEffect(() => { void refresh(); }, [refresh, profile.channels, profile.events]);
  if (!host.notifyChannels) return null;
  const button = "rounded-lg border border-border px-3 py-1.5 text-[11px] font-medium hover:bg-muted/40 disabled:opacity-50";
  async function run(action: () => Promise<void>, done: string) {
    setWorking(true); setNote("");
    try { await action(); setNote(done); }
    catch (e) {
      const code = e instanceof Error ? e.message : "";
      setNote(
        code.startsWith("resend_")
          ? "Email provider isn't connected yet — connect Resend, then test again."
          : code === "phone_not_configured"
            ? "Add your phone number above, save, then test again."
            : code === "no_devices"
              ? "No device is registered yet — turn on alerts for this device below."
              : "That test didn't go through. Check the channel setup and try again.",
      );
    } finally { setWorking(false); await refresh(); }
  }
  const allOn = profile.channels.in_app && profile.channels.email && profile.channels.push
    && profile.channels.imessage && profile.events.every((e) => e.enabled);
  return (
    <div className="mb-3 space-y-2 rounded-xl border border-border/70 p-4">
      <p className="text-[12px] font-medium">Delivery status</p>
      <p className="text-[11px] text-muted-foreground">
        {status
          ? `Push: ${status.push.configured ? `${status.push.devices} device${status.push.devices === 1 ? "" : "s"} registered` : "not configured on the server"} · Email: ${status.email.connected ? "provider connected" : "provider not connected"}${status.email.has_address ? "" : ", no address saved"} · iMessage: ${status.imessage.has_phone ? "number saved, sends from your Mac" : "no number saved"}`
          : "Checking channel setup…"}
      </p>
      {status && status.recent.length > 0 ? (
        <p className="text-[11px] text-muted-foreground">
          Last delivery: {status.recent[0].channel} · {status.recent[0].event} · {status.recent[0].status}
          {status.recent[0].error ? ` (${status.recent[0].error})` : ""}
        </p>
      ) : null}
      {note ? <p className="text-[11px]">{note}</p> : null}
      <div className="flex flex-wrap gap-2">
        {!allOn ? (
          <button type="button" className={button} disabled={working}
            onClick={() => void run(onTurnOnAll, "All channels and events are on. Turn on alerts for this device below to receive push here.")}>
            Turn on all notifications
          </button>
        ) : null}
        <button type="button" className={button} disabled={working}
          onClick={() => void run(() => host.notifyChannels!.test("email"), "Test email sent.")}>
          Send test email
        </button>
        <button type="button" className={button} disabled={working}
          onClick={() => void run(() => host.notifyChannels!.test("imessage"), "Test iMessage queued — it sends from your Mac when the pump runs.")}>
          Send test iMessage
        </button>
        {status && !status.email.connected ? (
          <a className={button} href={status.email.connect_path}>Connect email provider</a>
        ) : null}
      </div>
    </div>
  );
}

function NotificationsView({
  snapshot,
  host,
  onChanged,
}: {
  snapshot: SettingsSnapshot;
  host: SettingsHost;
  onChanged: () => Promise<void>;
}) {
  const [profile, setProfile] = useState<SettingsNotificationProfile>(() =>
    defaultNotificationProfile(snapshot),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setProfile(defaultNotificationProfile(snapshot));
  }, [snapshot.notificationProfile, snapshot.notifications, snapshot.notificationProfileError]);

  async function persist(next: SettingsNotificationProfile) {
    if (!host.updateNotificationSettings) return;
    setBusy(true);
    setError("");
    try {
      await host.updateNotificationSettings({
        email: next.email,
        phone: next.phone,
        channels: next.channels,
        events: next.events.map(({ id, enabled }) => ({ id, enabled })),
      });
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save notification settings");
    } finally {
      setBusy(false);
    }
  }
  const save = () => persist(profile);

  const canSave = !!host.updateNotificationSettings && !snapshot.notificationProfileError;

  return (
    <>
      <Section
        title="Contact"
        description="Where this account should receive email and phone deliveries. Login identity stays separate."
      >
        {snapshot.notificationProfileError ? (
          <p
            role="alert"
            className="mb-3 rounded-xl border border-amber-500/25 p-3 text-[11px] text-[var(--settings-warning-ink)]"
          >
            {snapshot.notificationProfileError}. Changes cannot be saved until the service is available.
          </p>
        ) : null}
        <div className="space-y-3 rounded-xl border border-border/70 p-4">
          {profile.loginEmail ? (
            <PreferenceRow
              label="Login email"
              description="Account identity used to sign in. Not overwritten by notification email."
              value={profile.loginEmail}
            />
          ) : null}
          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium">Notification email</span>
            <span className="block text-[10px] text-muted-foreground">
              Where email alerts are sent.
            </span>
            <input
              type="email"
              autoComplete="email"
              value={profile.email}
              disabled={!canSave}
              onChange={(event) =>
                setProfile((current) => ({ ...current, email: event.target.value }))
              }
              placeholder="you@company.com"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-[12px] outline-none focus:border-foreground/40 disabled:opacity-60"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium">Phone / iMessage handle</span>
            <span className="block text-[10px] text-muted-foreground">
              Used for iMessage approvals and alerts.
            </span>
            <input
              type="tel"
              autoComplete="tel"
              value={profile.phone}
              disabled={!canSave}
              onChange={(event) =>
                setProfile((current) => ({ ...current, phone: event.target.value }))
              }
              placeholder="+1 337 555 0100"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-[12px] outline-none focus:border-foreground/40 disabled:opacity-60"
            />
          </label>
        </div>
      </Section>

      <Section title="Channels" description="Choose which transports may deliver for this account.">
        <NotifyStatusPanel
          host={host}
          profile={profile}
          onTurnOnAll={async () => {
            const next = {
              ...profile,
              channels: { in_app: true, email: true, push: true, imessage: true },
              events: profile.events.map((e) => ({ ...e, enabled: true })),
            };
            setProfile(next);
            await persist(next);
          }}
        />
        <div className="rounded-lg border border-border/70 px-3">
          {CHANNEL_ROWS.map((row) => (
            <Fragment key={row.id}>
              <PreferenceRow
                label={row.label}
                description={row.description}
                trailing={
                  <Toggle
                    enabled={profile.channels[row.id]}
                    onChange={(enabled) => {
                      const next = { ...profile, channels: { ...profile.channels, [row.id]: enabled } };
                      setProfile(next);
                      void persist(next);
                    }}
                  />
                }
              />
              {row.id === "push" && host.pushDevice ? (
                <PushDeviceRow
                  device={host.pushDevice}
                  disabled={busy}
                  onEnabled={() => {
                    const next = { ...profile, channels: { ...profile.channels, push: true } };
                    setProfile(next);
                    return persist(next);
                  }}
                />
              ) : null}
            </Fragment>
          ))}
        </div>
      </Section>

      <Section title="Events" description="Only actionable changes should interrupt the user.">
        <div className="rounded-lg border border-border/70 px-3">
          {profile.events.map((item) => (
            <PreferenceRow
              key={item.id}
              label={item.label}
              description={item.description}
              trailing={
                <Toggle
                  enabled={item.enabled}
                  onChange={(enabled) => {
                    const next = {
                      ...profile,
                      events: profile.events.map((candidate) =>
                        candidate.id === item.id ? { ...candidate, enabled } : candidate,
                      ),
                    };
                    setProfile(next);
                    void persist(next);
                  }}
                />
              }
            />
          ))}
        </div>
        {error ? (
          <p role="alert" className="mt-3 text-[11px] text-[var(--settings-danger-ink)]">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          disabled={busy || !canSave}
          onClick={() => void save()}
          className="mt-4 rounded-lg bg-foreground px-4 py-2 text-[11px] font-medium text-background disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
        >
          Save contact details
        </button>
      </Section>
    </>
  );
}

function DocsView({host}: {host:SettingsHost}) {
  const topic = typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("topic")
    : null;
  return <>
    <Section title="Documentation" description="Guides for AgentSam workflows. Contextual help links land here.">
      <div className="space-y-3">
        <a href="/help/cms" className="flex items-center gap-3 rounded-lg border border-border px-4 py-3 hover:bg-muted/35">
          <BookOpen className="size-4" /><span className="min-w-0 flex-1"><span className="block text-sm font-medium">Sites, themes, and CMS</span><span className="block text-xs text-muted-foreground">Connected websites, content-only records, drafts, and publish checks</span></span><ChevronRight className="size-4" />
        </a>
        <a href="/admin/settings/docs?topic=artwork" className="flex items-center gap-3 rounded-lg border border-border px-4 py-3 hover:bg-muted/35">
          <ImageIcon className="size-4" /><span className="min-w-0 flex-1"><span className="block text-sm font-medium">Artwork Help</span><span className="block text-xs text-muted-foreground">File formats, print resolution, color, and production guidelines</span></span><ChevronRight className="size-4" />
        </a>
        <a href="/admin/media" className="flex items-center gap-3 rounded-lg border border-border px-4 py-3 hover:bg-muted/35">
          <FolderOpen className="size-4" /><span className="min-w-0 flex-1"><span className="block text-sm font-medium">Media Library</span><span className="block text-xs text-muted-foreground">Images, videos, models, and files</span></span><ChevronRight className="size-4" />
        </a>
      </div>
    </Section>
    {topic === "artwork" ? (
      <Section title="Artwork Help" description="Production guidance formerly under Products → Artwork Help.">
        <div className="space-y-3 rounded-lg border border-border/70 p-4 text-sm leading-6 text-muted-foreground">
          <p>Use print-ready artwork at the product’s required resolution. Prefer vector or high-resolution PNG/TIFF sources; keep color profiles consistent with the fulfillment partner.</p>
          <p>Open Product Studio when you need to attach artwork to a catalog item. MovieMode stays under Apps for timeline editing.</p>
          <div className="flex flex-wrap gap-2 pt-1">
            <a href="/admin/products" className="rounded-lg border border-border px-3 py-2 text-xs text-foreground hover:bg-muted">Store Products</a>
            <a href="/admin/products/create" className="rounded-lg border border-border px-3 py-2 text-xs text-foreground hover:bg-muted">Product Studio</a>
            {host.openSettingsUnit ? <button type="button" onClick={() => host.openSettingsUnit?.("docs")} className="rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted">All docs</button> : null}
          </div>
        </div>
      </Section>
    ) : null}
  </>;
}

function KeysSubView({ view, host, onChanged }: { view: string; host: SettingsHost; onChanged: () => Promise<void> }) {
  return <SettingsKeysPage view={view} host={host} onChanged={onChanged} />;
}

function renderUnit(
  unit: SettingsUnitId,
  snapshot: SettingsSnapshot,
  view: string,
  host: SettingsHost,
  onChanged: () => Promise<void>,
  onViewChange: (view: string) => void,
) {
  switch (unit) {
    case "general":
      return <GeneralView snapshot={snapshot} host={host} onChanged={onChanged} view={view} onViewChange={onViewChange} />;
    case "agents":
      return <AgentsView snapshot={snapshot} view={view} host={host} onChanged={onChanged} />;
    case "customize":
      return <CustomizeView snapshot={snapshot} view={view} host={host} onChanged={onChanged} />;
    case "design":
      return <DesignView snapshot={snapshot} host={host} onChanged={onChanged} />;
    case "git-prs":
      return <GitView snapshot={snapshot} host={host} />;
    case "codebase":
      return <CodebaseView snapshot={snapshot} />;
    case "network":
      return <NetworkView snapshot={snapshot} host={host} />;
    case "themes":
      return <ThemesView themes={snapshot.themes} host={host} onChanged={onChanged} />;
    case "storage":
      return <StorageView snapshot={snapshot} host={host} onChanged={onChanged} />;
    case "keys":
      return <KeysSubView host={host} view={view} onChanged={onChanged} />;
    case "usage":
      return <UsageView metrics={snapshot.usage} host={host} />;
    case "notifications":
      return <NotificationsView snapshot={snapshot} host={host} onChanged={onChanged} />;
    case "docs":
      return <DocsView host={host} />;
    default:
      return null;
  }
}

export function SettingsProductPage({
  manifest,
  host,
  unitId,
  requestedView,
  onViewChange,
  renderCustomView,
}: {
  manifest: SettingsManifest;
  host: SettingsHost;
  unitId: SettingsUnitId;
  requestedView?: string;
  onViewChange?: (view: string) => void;
  /** Optional host-owned extension surfaces for verified first-party settings views. */
  renderCustomView?: (unitId: SettingsUnitId, view: string) => ReactNode | null;
}) {
  const unit = manifest.units.find((candidate) => candidate.id === unitId) ?? manifest.units[0];
  const defaultView = unit?.views?.[0]?.id ?? "";
  const [activeView, setActiveView] = useState(requestedView || defaultView);
  const [snapshotState, setSnapshotState] = useState<{ host: SettingsHost; value: SettingsSnapshot } | null>(null);
  const snapshot = snapshotState?.host === host ? snapshotState.value : null;
  const setSnapshot = (value: SettingsSnapshot) => setSnapshotState({ host, value });
  const [loadError, setLoadError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    setActiveView(requestedView || defaultView);
  }, [requestedView, defaultView, unitId]);

  const validView = useMemo(() => {
    if (!unit?.views?.length) return "";
    return unit.views.some((candidate) => candidate.id === activeView)
      ? activeView
      : defaultView;
  }, [activeView, defaultView, unit]);

  const customView = unit ? renderCustomView?.(unit.id, validView) ?? null : null;
  const hasCustomView = customView !== null;
  const independentGeneral = unit?.id === "general" && (validView === "overview" || validView === "account" || validView === "");
  const independentUsage = unit?.id === "usage" && Boolean(host.readToolUsage);
  const independentView = independentGeneral || independentUsage;

  useEffect(() => {
    if (hasCustomView || independentView) return;
    let cancelled = false;
    const refresh = () => {
      void snapshotSettingsWithTimeout(host).then((next) => {
        if (!cancelled) {
          setSnapshot(next);
          setLoadError(false);
        }
      }).catch(() => {
        if (!cancelled) setLoadError(true);
      });
    };
    refresh();
    const unsubscribe = host.subscribe?.(unitId, refresh);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [host, unitId, retryKey, hasCustomView, independentView]);

  if (!unit) return null;

  const changeView = (view: string) => {
    setActiveView(view);
    onViewChange?.(view);
  };

  if (!snapshot && !hasCustomView && !independentView) {
    return (
      <div className="flex h-full min-h-[300px] flex-col items-center justify-center gap-3 px-5 text-center">
        <h1 className="text-base font-semibold text-foreground">Settings</h1>
        <p className="max-w-sm text-sm text-muted-foreground">
          {loadError ? "Your settings could not be loaded. No preferences were changed." : "Loading settings…"}
        </p>
        {loadError ? <button type="button" className="rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground" onClick={() => { setLoadError(false); setRetryKey(value => value + 1); }}>Retry settings</button> : null}
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className={cx("w-full px-4 py-4 pb-[max(24px,env(safe-area-inset-bottom))] sm:px-6 lg:px-8 lg:py-5", ["keys", "operations", "runtime", "storage", "codebase", "customize"].includes(unit.id) ? "max-w-none" : "mx-auto max-w-[1180px]")}>
        <PageHeader unit={unit} />
        <SegmentNav unit={unit} activeView={validView} onViewChange={changeView} />
        <div className={unit.views?.length && unit.id !== "general" ? "" : "pt-0"}>
          {customView && unit.id === "general" ? <>
            <button type="button" onClick={() => changeView("overview")} className="mb-4 inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground"><ChevronLeft className="size-4" aria-hidden="true" />Settings</button>
            {customView}
          </> : customView ?? (unit.id === "general" ? (
            <GeneralView snapshot={snapshot} host={host} onChanged={async () => {
              setSnapshot(await snapshotSettingsWithTimeout(host));
            }} view={validView} onViewChange={changeView}
              securityView={Boolean(unit.views?.some(view => view.id === "security") && renderCustomView)} />
          ) : independentUsage ? <UsageView metrics={[]} host={host} /> : (snapshot && renderUnit(unit.id, snapshot, validView, host, async () => {
            setSnapshot(await host.snapshot());
          }, changeView)))}
        </div>
      </div>
    </div>
  );
}


export { SettingsAccountPanel } from "./account";
export { SettingsDesignSpecSheet } from "./design-spec";

export { BrandPluginWorkspace } from "./brand-workspace";
