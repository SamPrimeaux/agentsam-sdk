import "./agent-profiles.css";
export { AgentProfileHero } from "./agent-profile-hero";
export { AgentInstructionsEditor } from "./agent-instructions-editor";
import { AgentIdentitySurface, type AgentProfileTab } from "./agent-identity-surface";
import { snapshotSettingsWithTimeout } from "./snapshot-timeout";
import { PluginCustomizeView, PluginDetailPage, type ProviderPluginDetailRenderer } from "./plugins/plugin-customize-view";
import { cx, PreferenceRow, Toggle, Tooltip } from "./settings-view-primitives";
import { SettingsBillingPanel, SettingsPlansPanel } from "./billing";
import { SettingsUsageAnalytics } from "./usage-analytics";
import { AccountAvatar, SettingsAccountPanel } from "./account";
import { SettingsDesignSpecSheet } from "./design-spec";
import { BrandPluginWorkspace } from "./brand-workspace";
import { AgentInstructionsEditor } from "./agent-instructions-editor";
import { SettingsStoragePanel } from "./storage";
import { SettingsKeysPage } from "@inneranimalmedia/agentsam-key-manager/SettingsKeysPage";
export { SettingsBillingPanel, SettingsPlansPanel } from "./billing";
export { SettingsUsageAnalytics } from "./usage-analytics";
export { SettingsGearButton } from "./settings-gear";
import { SettingsThemeGallery } from "./themes";
import { CatalogRegistryView, type CatalogRegistryKind } from "./catalog-registry";
import { CommandRegistryView, HooksRegistryView } from "./runtime-catalog";
import { BuiltinWidget, creativeWidgetCover } from "@inneranimalmedia/agentsam-workbench/widgets";
import type { AgentSamWidgetProviderData } from "@inneranimalmedia/agentsam-contracts/widgets";
export { SettingsThemeGallery } from "./themes";
export { SettingsConnectionsPanel, connectedDeviceName, normalizeConnectionCode, reachableConnection, type SettingsConnectionsHost, type SettingsConnectionInvite, type SettingsConnectionLink } from "./connections";
export { SettingsMachinesPanel, settingsMachineStatus, settingsMachineAggregateStatus, settingsMachineCheckedConnection, settingsMachineProbeFailure, settingsMachineEnrollmentMatch, groupSettingsMachines, type SettingsMachineEnrollment, type SettingsMachineHost, type SettingsMachine, type SettingsMachineConnection, type SettingsMachineProbeFailure } from "./machines";
export { SETTINGS_SNAPSHOT_TIMEOUT_MS, snapshotSettingsWithTimeout } from "./snapshot-timeout";
import {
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
  ExternalLink,
  Paintbrush,
  Palette,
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
} from "react";
import type { SettingsAccountProfile } from "../contracts/account";
import type {
  HealthState,
  SettingsCatalogItem,
  SettingsCatalogKind,
  SettingsBreadcrumb,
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
  SettingsSnapshot,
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
  connections: Globe2,
  webhook: Webhook,
  theme: Paintbrush,
  storage: Database,
  key: KeyRound,
  usage: BarChart3,
  bell: Bell,
  docs: BookOpen,
};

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
                      trailing={<Toggle label="Shown on New Tab" enabled={selected.visible} onChange={(value) => void setVisible(value)} />}
                    />
                  ) : null}
                  {selected.installed && host.updateWidget ? (
                    <>
                      <PreferenceRow label="Pinned"
                        description="Keep this widget ahead of unpinned widgets."
                        trailing={<Toggle label="Pinned" enabled={Boolean(selected.pinned)}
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
  // Keep only user-edited fields. Refreshes may change the account snapshot but
  // must not discard an in-progress edit or save unrelated stale preferences.
  const [policyEdits,setPolicyEdits]=useState<Partial<SettingsAgentPolicy>>({});
  const [policySaved,setPolicySaved]=useState(false);
  const policy:SettingsAgentPolicy={
    allowSubagentSpawn:false,allowFanoutExecution:false,maxSpawnDepth:1,
    ...snapshot.agentPolicy,...policyEdits,
  };
  const setPolicy=(update:(current:SettingsAgentPolicy)=>SettingsAgentPolicy)=>{
    setPolicySaved(false);
    setPolicyEdits(edits=>{
      const before={...policy,...edits};
      const after=update(before);
      return {...edits,...Object.fromEntries(Object.entries(after).filter(([key,value])=>before[key as keyof SettingsAgentPolicy]!==value))};
    });
  };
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
    if(!host.updateAgentPolicy||!snapshot.agentPolicy||!Object.keys(policyEdits).length)return;
    setBusy(true);setError("");setPolicySaved(false);
    try{
      await host.updateAgentPolicy(policyEdits);
      await onChanged();
      setPolicyEdits({});
      setPolicySaved(true);
    }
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
      <fieldset disabled={busy||!snapshot.agentPolicy} className="space-y-4 rounded-2xl border border-border/70 p-5">
        <label className="block space-y-2 text-[12px]">
          <span className="font-medium">Default approval mode</span>
          <span className="block text-[10px] text-muted-foreground">Saved mode: {snapshot.agentPolicy?.approvalMode||"Unavailable"}. Auto does not waive execution boundaries or consequential-action review.</span>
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
        {([
          ["maxCostPerCallUsd","Spend limit per call","The most one model call may cost. Leave empty for no limit."],
          ["maxCostPerSessionUsd","Spend limit per chat","Counts the most each call could cost, so a chat can stop before it has spent this much. Leave empty for no limit."],
        ] as const).map(([key,title,desc])=>(
          <label key={key} className="block space-y-2 text-[12px]">
            <span className="block font-medium">{title} (USD)</span>
            <input className={formClass} type="number" inputMode="decimal" min={0} step="0.01" placeholder="No limit"
              value={policy[key]??""}
              onChange={event=>{const next=event.target.value===""?null:Number(event.target.value);
                if(next===null||Number.isFinite(next))setPolicy(current=>({...current,[key]:next}));}}/>
            <span className="block text-[10px] text-muted-foreground">{desc}</span>
          </label>
        ))}
        {error?<p role="alert" className="text-[11px] text-[var(--settings-danger-ink)]">{error==="agent_policy_conflict"?"The account policy changed during this request. Refresh and retry your changes.":error}</p>:null}
        {policySaved?<p role="status" className="text-[11px] text-muted-foreground">Execution policy saved and verified.</p>:null}
        <button type="button" onClick={()=>void savePolicy()} disabled={busy||!host.updateAgentPolicy||!!snapshot.agentError||!snapshot.agentPolicy||!Object.keys(policyEdits).length}
          className="min-h-11 rounded-full bg-primary px-5 py-2.5 text-[13px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50">
          Save execution policy
        </button>
      </fieldset>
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
  renderPluginDetail,
  initialPluginKey,
}: {
  snapshot: SettingsSnapshot;
  view: string;
  host: SettingsHost;
  onChanged: () => Promise<void>;
  renderPluginDetail?: ProviderPluginDetailRenderer;
  initialPluginKey?: string;
}) {
  if (view === "plugins") {
    return <PluginCustomizeView plugins={snapshot.plugins} pluginsError={snapshot.pluginsError} host={host} onChanged={onChanged} renderPluginDetail={renderPluginDetail} initialPluginKey={initialPluginKey} />;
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
      className="flex min-h-[68px] w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted/70 text-muted-foreground">
        <Icon className="size-[18px]" strokeWidth={1.8} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-foreground">{label}</span>
        <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">{description}</span>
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
  hasSecurityView,
}: {
  snapshot: SettingsSnapshot;
  host: SettingsHost;
  onChanged: () => Promise<void>;
  view: string;
  onViewChange: (view: string) => void;
  hasSecurityView: boolean;
}) {
  const [preferences, setPreferences] = useState<SettingsGeneralPreferences>(
    snapshot.general.preferences || { openLastProject: false, showRuntimeReceipts: false },
  );
  const [accountProfile, setAccountProfile] = useState<SettingsAccountProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (snapshot.general.preferences) setPreferences(snapshot.general.preferences);
  }, [snapshot.general.preferences]);

  useEffect(() => {
    let active = true;
    if (!host.account) {
      setAccountProfile(null);
      return () => { active = false; };
    }
    void host.account.readAccount()
      .then((overview) => { if (active) setAccountProfile(overview.profile); })
      .catch(() => { if (active) setAccountProfile(null); });
    return () => { active = false; };
  }, [host.account]);

  async function save() {
    if (!host.updateGeneralPreferences) return;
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
      <div className="mx-auto w-full max-w-[760px]">
        <button
          type="button"
          onClick={backToOverview}
          className="mb-4 inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
          <span className="hidden sm:inline">Settings</span>
        </button>
        {host.account ? <SettingsAccountPanel host={host.account} /> : (
          <p className="rounded-xl border border-border/70 p-4 text-sm text-muted-foreground">
            Account management isn't available on this host.
          </p>
        )}
      </div>
    );
  }

  if (view === "preferences") {
    return (
      <div className="mx-auto w-full max-w-[760px]">
        <button
          type="button"
          onClick={backToOverview}
          className="mb-4 inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
          <span className="hidden sm:inline">Settings</span>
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
                onChange={(event) => setPreferences((current) => ({ ...current, [key]: event.target.checked }))}
                className="size-5 shrink-0 accent-primary"
              />
            </label>
          ))}
        </section>
        {snapshot.general.preferencesError ? (
          <p role="alert" className="mt-3 rounded-xl border border-amber-500/25 p-3 text-[12px] text-[var(--settings-warning-ink)]">
            {snapshot.general.preferencesError}. Changes cannot be saved until the service is available.
          </p>
        ) : null}
        {error ? <p role="alert" className="mt-3 text-[12px] text-[var(--settings-danger-ink)]">{error}</p> : null}
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            disabled={busy || !!snapshot.general.preferencesError || !host.updateGeneralPreferences}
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
        { icon: Settings, label: "Preferences", description: "Startup and everyday application behavior", onClick: () => onViewChange("preferences") },
        ...(hasSecurityView ? [{ icon: ShieldCheck, label: "Security", description: "Touch ID, passkeys and approval confirmation", onClick: () => onViewChange("security") }] : []),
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
        { icon: Globe2, label: "Connections", description: "Connect your phone and other computers", onClick: () => openUnit("connections") },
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
    <div className="mx-auto w-full max-w-[760px] space-y-5">
      <h1 className="hidden text-[20px] font-semibold tracking-tight text-foreground md:block">Settings</h1>

      <button
        type="button"
        onClick={() => onViewChange("account")}
        className="flex min-h-[88px] w-full items-center gap-3 rounded-2xl border border-border/70 bg-card px-4 py-4 text-left transition-colors hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      >
        <AccountAvatar key={accountProfile?.id} profile={accountProfile} initials={initials}
          className="size-14 border border-border text-[18px]" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-semibold text-foreground">Account</span>
          <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">
            {accountProfile?.displayName || accountProfile?.email || "Manage your account"}
          </span>
          <span className="mt-0.5 block text-[11px] text-muted-foreground/80">
            {accountProfile?.email ? "Profile, sign-in and security" : "Profile and sign-in settings"}
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
      </button>

      {groups.map((group) => (
        <section key={group.title}>
          <h2 className="mb-2 px-1 text-[13px] font-semibold text-foreground">{group.title}</h2>
          <div className="overflow-hidden rounded-2xl border border-border/70 bg-card divide-y divide-border/60">
            {group.rows.map((row) => <SettingsHomeRow key={row.label} {...row} />)}
          </div>
        </section>
      ))}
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

function UsageView({ snapshot, host }: { snapshot: SettingsSnapshot; host: SettingsHost }) {
  return (
    <>
      <SettingsPlansPanel host={host} />
      <SettingsBillingPanel host={host} />
      <SettingsUsageAnalytics usage={snapshot.usage} />
      <Section title="Measured platform usage" description="Usage estimates are separate from invoiced charges.">
        <p className="mb-3 text-xs text-muted-foreground">Recorded tool call costs are not the same as complete model, infrastructure, or invoice spending.</p>
        {snapshot.usage.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {snapshot.usage.map((metric) => <MetricCard key={metric.label} {...metric} />)}
        </div> : <p className="text-xs text-muted-foreground">No verified account-scoped usage measurements are available from this host.</p>}
      </Section>
    </>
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
    ? state.unsupportedReason ?? "This browser can't receive push alerts. On iPhone, add AgentSam to your Home Screen (Share → Add to Home Screen), open it from there, then turn alerts on."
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
          host.openSettingsUnit ? (
            <button type="button" className={button} onClick={() => host.openSettingsUnit?.("customize")}>Connect email provider</button>
          ) : (
            <a className={button} href={status.email.connect_path}>Connect email provider</a>
          )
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
                    label={row.label}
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
                  label={item.label}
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
  hasSecurityView: boolean,
  renderPluginDetail?: ProviderPluginDetailRenderer,
  initialPluginKey?: string,
) {
  switch (unit) {
    case "general":
      return <GeneralView snapshot={snapshot} host={host} onChanged={onChanged} view={view} onViewChange={onViewChange} hasSecurityView={hasSecurityView} />;
    case "agents":
      return <AgentsView snapshot={snapshot} view={view} host={host} onChanged={onChanged} />;
    case "customize":
      return <CustomizeView snapshot={snapshot} view={view} host={host} onChanged={onChanged} renderPluginDetail={renderPluginDetail} initialPluginKey={initialPluginKey} />;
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
      return <UsageView snapshot={snapshot} host={host} />;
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
  renderViewIntro,
  renderPluginDetail,
  initialPluginKey,
}: {
  manifest: SettingsManifest;
  host: SettingsHost;
  unitId: SettingsUnitId;
  requestedView?: string;
  onViewChange?: (view: string) => void;
  /** Optional host-owned extension surfaces for verified first-party settings views. */
  renderCustomView?: (unitId: SettingsUnitId, view: string) => ReactNode | null;
  /** Host-owned introduction before the existing view, retaining its controls. */
  renderViewIntro?: (unitId: SettingsUnitId, view: string) => ReactNode | null;
  /** Render the host's existing provider-specific management surface in its plugin detail. */
  renderPluginDetail?: ProviderPluginDetailRenderer;
  initialPluginKey?: string;
}) {
  const unit = manifest.units.find((candidate) => candidate.id === unitId) ?? manifest.units[0];
  const defaultView = unit?.views?.[0]?.id ?? "";
  const [activeView, setActiveView] = useState(requestedView || defaultView);
  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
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

  useEffect(() => {
    if (hasCustomView) return;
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
  }, [host, unitId, retryKey, hasCustomView]);

  if (!unit) return null;

  const changeView = (view: string) => {
    setActiveView(view);
    onViewChange?.(view);
  };

  if (!snapshot && !hasCustomView) {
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
          {customView && unit.id === "general" ? (
            <button
              type="button"
              onClick={() => changeView("overview")}
              className="mb-4 inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ChevronLeft className="size-4" />
              <span>Settings</span>
            </button>
          ) : null}
          {renderViewIntro?.(unit.id, validView)}
          {customView ?? (snapshot && renderUnit(unit.id, snapshot, validView, host, async () => {
            setSnapshot(await host.snapshot());
          }, changeView, unit.views?.some((candidate) => candidate.id === "security") ?? false, renderPluginDetail, initialPluginKey))}
        </div>
      </div>
    </div>
  );
}


export { SettingsAccountPanel } from "./account";
export { SettingsDesignSpecSheet } from "./design-spec";

export { BrandPluginWorkspace } from "./brand-workspace";
