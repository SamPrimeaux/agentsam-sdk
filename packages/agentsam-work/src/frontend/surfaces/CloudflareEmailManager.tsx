import {
  Activity, AlertCircle, ArrowLeft, CheckCircle2, ChevronRight, Cloud,
  Inbox, LoaderCircle, Mail, Plus, RefreshCw, Search, ShieldCheck, Trash2, Unlock, X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import type {
  WorkCloudflareEmailActivityEvent,
  WorkCloudflareEmailDestination,
  WorkCloudflareEmailDomainDetail,
  WorkCloudflareEmailOverview,
  WorkCloudflareEmailSendingPreview,
} from "../../contracts/index";

type RuleAction = "forward" | "worker" | "drop";
type RuleInput = { localPart: string; action: RuleAction; destination?: string };
type ActivityRange = "30m" | "1h" | "6h" | "12h" | "24h" | "7d" | "30d";
type View = "domains" | "domain" | "destinations";
type DomainTab = "overview" | "activity" | "rules" | "settings";
type RuleEditor = { id?: string; localPart: string; action: RuleAction; destination: string };

type Props = {
  presentation?: "drawer" | "page";
  open: boolean;
  onClose: () => void;
  onConnect?: () => void | Promise<void>;
  onConnectActivity?: () => void | Promise<void>;
  onLoadOverview?: () => Promise<WorkCloudflareEmailOverview>;
  onLoadDomain?: (zoneId: string) => Promise<WorkCloudflareEmailDomainDetail>;
  onSyncDomain?: (zoneId: string) => Promise<WorkCloudflareEmailDomainDetail>;
  onLoadDestinations?: () => Promise<WorkCloudflareEmailDestination[]>;
  onLoadActivity?: (zoneId: string, range: ActivityRange) => Promise<WorkCloudflareEmailActivityEvent[]>;
  onEnableRouting?: (zoneId: string) => Promise<WorkCloudflareEmailDomainDetail>;
  onUnlockRoutingDns?: (zoneId: string) => Promise<void>;
  onDisableRouting?: (zoneId: string) => Promise<void>;
  onUpdateSubaddressing?: (zoneId: string, enabled: boolean) => Promise<void>;
  onPreviewSending?: (zoneId: string, name?: string) => Promise<WorkCloudflareEmailSendingPreview>;
  onEnableSending?: (zoneId: string, name?: string) => Promise<void>;
  onCreateDestination?: (email: string) => Promise<void>;
  onCreateRule?: (zoneId: string, input: RuleInput) => Promise<void>;
  onSaveRule?: (zoneId: string, ruleId: string, input: RuleInput) => Promise<void>;
  onUpdateRule?: (zoneId: string, ruleId: string, enabled: boolean) => Promise<void>;
  onDeleteRule?: (zoneId: string, ruleId: string) => Promise<void>;
};

const colors = {
  canvas: "var(--agentsam-work-canvas)",
  panel: "var(--agentsam-work-panel)",
  subtle: "var(--agentsam-work-panel-subtle)",
  border: "var(--agentsam-work-border)",
  text: "var(--agentsam-work-text)",
  muted: "var(--agentsam-work-muted)",
  accent: "var(--agentsam-work-accent)",
  success: "var(--agentsam-work-success)",
  warning: "var(--agentsam-work-warning)",
  danger: "var(--agentsam-work-danger)",
};

const cardStyle: CSSProperties = {
  minWidth: 0,
  border: "1px solid " + colors.border,
  borderRadius: 12,
  background: colors.panel,
  padding: 16,
};

const inputStyle: CSSProperties = {
  width: "100%",
  minWidth: 0,
  height: 38,
  border: "1px solid " + colors.border,
  borderRadius: 8,
  padding: "0 11px",
  background: colors.canvas,
  color: colors.text,
  font: "inherit",
  fontSize: 13,
  outline: "none",
};

const mutedStyle: CSSProperties = { color: colors.muted, fontSize: 12, lineHeight: 1.55 };
const buttonBase: CSSProperties = {
  minHeight: 34,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 7,
  border: "1px solid " + colors.border,
  borderRadius: 8,
  padding: "0 11px",
  background: colors.panel,
  color: colors.text,
  font: "inherit",
  fontSize: 12,
  fontWeight: 550,
  whiteSpace: "nowrap",
  cursor: "pointer",
};

function Button({
  children, onClick, disabled, primary, danger, type = "button", title,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  primary?: boolean;
  danger?: boolean;
  type?: "button" | "submit";
  title?: string;
}) {
  const style: CSSProperties = {
    ...buttonBase,
    ...(primary ? { borderColor: colors.accent, background: colors.accent, color: "white" } : {}),
    ...(danger ? { borderColor: colors.danger, color: colors.danger } : {}),
    ...(disabled ? { opacity: 0.5, cursor: "not-allowed" } : {}),
  };
  return <button type={type} title={title} onClick={onClick} disabled={disabled} style={style}>{children}</button>;
}

function StatusPill({ tone = "muted", children }: { tone?: "success" | "warning" | "danger" | "muted"; children: React.ReactNode }) {
  const color = tone === "success" ? colors.success : tone === "warning" ? colors.warning : tone === "danger" ? colors.danger : colors.muted;
  return <span style={{
    display: "inline-flex", alignItems: "center", gap: 5, minHeight: 22,
    padding: "2px 8px", borderRadius: 999, border: "1px solid " + color,
    color, background: "transparent", fontSize: 11, fontWeight: 600, whiteSpace: "nowrap",
  }}>{children}</span>;
}

function SectionTitle({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 15, fontWeight: 650, letterSpacing: "-0.2px" }}>{title}</div>
      {description ? <div style={{ ...mutedStyle, marginTop: 4 }}>{description}</div> : null}
    </div>
    {action}
  </div>;
}

function Notice({ tone = "info", children }: { tone?: "info" | "warning" | "danger" | "success"; children: React.ReactNode }) {
  const color = tone === "danger" ? colors.danger : tone === "warning" ? colors.warning : tone === "success" ? colors.success : colors.accent;
  return <div role="status" style={{
    display: "flex", alignItems: "flex-start", gap: 9, padding: "11px 13px",
    border: "1px solid " + color, borderRadius: 9, color, background: colors.subtle,
    fontSize: 12, lineHeight: 1.55,
  }}><AlertCircle size={15} style={{ flex: "0 0 auto", marginTop: 1 }} /> <div>{children}</div></div>;
}

function LoadingState({ label }: { label: string }) {
  return <div style={{ ...cardStyle, display: "flex", alignItems: "center", gap: 10, color: colors.muted, fontSize: 13 }}>
    <LoaderCircle size={17} className="animate-spin" /> {label}
  </div>;
}

function EmptyState({ icon, title, description, action }: {
  icon?: React.ReactNode; title: string; description: string; action?: React.ReactNode;
}) {
  return <div style={{ ...cardStyle, minHeight: 190, display: "grid", justifyItems: "center", alignContent: "center", gap: 9, textAlign: "center" }}>
    <div style={{ width: 38, height: 38, borderRadius: 11, display: "grid", placeItems: "center", background: colors.subtle, color: colors.muted }}>{icon || <Mail size={18} />}</div>
    <div style={{ fontSize: 14, fontWeight: 650 }}>{title}</div>
    <div style={{ ...mutedStyle, maxWidth: 430 }}>{description}</div>
    {action}
  </div>;
}

function friendlyError(cause: unknown): string {
  const error = cause as { code?: string; message?: string; status?: number };
  const code = String(error?.code || error?.message || "");
  const messages: Record<string, string> = {
    cloudflare_connection_required: "Connect your Cloudflare account to continue.",
    cloudflare_connection_unavailable: "The Cloudflare connection is unavailable. Refresh the page and try again.",
    cloudflare_email_scopes_required: "This action needs additional Cloudflare access. Review the requested access to continue.",
    cloudflare_email_permission_denied: "Cloudflare did not allow this change. Review the access granted to AgentSam.",
    cloudflare_zone_not_owned: "This domain is no longer available in the connected Cloudflare account.",
    external_mx_conflict: "This domain is receiving email through another provider. Review the DNS configuration before enabling Email Routing.",
    email_dns_lookup_failed: "DNS could not be checked. Try again in a moment.",
    cloudflare_email_routing_not_ready: "Email Routing must be active before you can add a routing rule.",
    cloudflare_email_rule_exists: "A routing rule already exists for this address.",
    verified_destination_required: "Choose a verified destination address before saving this rule.",
    invalid_destination_email: "Enter a valid email address.",
    email_sending_dns_conflict: "The DNS preview found a conflict. Resolve the listed records before enabling Email Sending.",
  };
  if (messages[code]) return messages[code];
  if (code.includes("Request failed") || error?.status === 404) return "We couldn't load this information. Refresh the page and try again.";
  if (code.includes("401") || code.includes("authenticated_account_required")) return "Sign in to AgentSam to manage email.";
  if (code.includes("403")) return "You don't have permission to make this change.";
  return "We couldn't complete that request. Try again.";
}

function formatDate(value?: string | null, withTime = false): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, withTime
    ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", year: "numeric" }).format(date);
}

function inboundState(domain: { canReceive: boolean; mxState: string }) {
  if (domain.canReceive) return { label: "Enabled", tone: "success" as const };
  if (domain.mxState === "external") return { label: "Other provider", tone: "warning" as const };
  if (domain.mxState === "unknown") return { label: "Unable to check", tone: "muted" as const };
  return { label: "Not configured", tone: "muted" as const };
}

function outboundState(domain: { canSend: boolean }) {
  return domain.canSend
    ? { label: "Enabled", tone: "success" as const }
    : { label: "Not configured", tone: "muted" as const };
}

function activityStatus(status?: string) {
  const value = String(status || "").toLowerCase().replace(/[_-]/g, " ");
  if (value === "forwarded" || value === "handled" || value === "delivered" || value === "sent") return { label: value[0].toUpperCase() + value.slice(1), tone: "success" as const };
  if (value === "rejected" || value === "delivery failed" || value === "failed" || value === "error" || value === "spam rejected") return { label: value.replace(/\b\w/g, char => char.toUpperCase()), tone: "danger" as const };
  if (value === "dropped") return { label: "Dropped", tone: "warning" as const };
  return { label: value ? value.replace(/\b\w/g, char => char.toUpperCase()) : "Unknown", tone: "muted" as const };
}

function authLabel(value?: string | boolean | null) {
  if (value === true || String(value).toLowerCase() === "pass") return "Pass";
  if (value === false || String(value).toLowerCase() === "fail") return "Fail";
  return value ? String(value) : "Not reported";
}

export function CloudflareEmailManager(props: Props) {
  const {
    presentation = "drawer", open, onClose, onConnect, onConnectActivity,
    onLoadOverview, onLoadDomain, onLoadDestinations, onLoadActivity,
    onEnableRouting, onUnlockRoutingDns, onDisableRouting, onUpdateSubaddressing,
    onPreviewSending, onEnableSending, onCreateDestination, onCreateRule,
    onSaveRule, onUpdateRule, onDeleteRule,
  } = props;
  const isPage = presentation === "page";
  const [view, setView] = useState<View>("domains");
  const [tab, setTab] = useState<DomainTab>("overview");
  const [overview, setOverview] = useState<WorkCloudflareEmailOverview | null>(null);
  const [detail, setDetail] = useState<WorkCloudflareEmailDomainDetail | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState("");
  const [destinations, setDestinations] = useState<WorkCloudflareEmailDestination[]>([]);
  const [activity, setActivity] = useState<WorkCloudflareEmailActivityEvent[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<WorkCloudflareEmailActivityEvent | null>(null);
  const [activityRange, setActivityRange] = useState<ActivityRange>("24h");
  const [activityAccessRequired, setActivityAccessRequired] = useState(false);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [destinationsLoading, setDestinationsLoading] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const [confirmRouting, setConfirmRouting] = useState(false);
  const [confirmDisableRouting, setConfirmDisableRouting] = useState(false);
  const [confirmUnlockRouting, setConfirmUnlockRouting] = useState(false);
  const [sendingPreview, setSendingPreview] = useState<WorkCloudflareEmailSendingPreview | null>(null);
  const [destinationOpen, setDestinationOpen] = useState(false);
  const [destinationEmail, setDestinationEmail] = useState("");
  const [ruleEditor, setRuleEditor] = useState<RuleEditor | null>(null);
  const [deleteRuleId, setDeleteRuleId] = useState("");
  const [subaddressSaving, setSubaddressSaving] = useState(false);

  const selectedDomain = useMemo(
    () => overview?.domains.find(item => item.zoneId === selectedZoneId) || null,
    [overview, selectedZoneId],
  );
  const verifiedDestinations = useMemo(
    () => (detail?.destinations || destinations).filter(item => item.verified),
    [detail, destinations],
  );
  const filteredDomains = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (overview?.domains || []).filter(item => !query || item.domain.toLowerCase().includes(query));
  }, [overview, search]);

  const loadOverview = useCallback(async () => {
    if (!onLoadOverview) return;
    setLoading(true);
    setError("");
    try {
      const result = await onLoadOverview();
      setOverview(result);
      setSelectedZoneId(current => result.domains.some(item => item.zoneId === current) ? current : "");
    } catch (cause) {
      setError(friendlyError(cause));
    } finally {
      setLoading(false);
    }
  }, [onLoadOverview]);

  const loadDomain = useCallback(async (zoneId: string) => {
    if (!zoneId || !onLoadDomain) return;
    setDetailLoading(true);
    setError("");
    setConfirmRouting(false);
    setSendingPreview(null);
    try {
      setDetail(await onLoadDomain(zoneId));
    } catch (cause) {
      setDetail(null);
      setError(friendlyError(cause));
    } finally {
      setDetailLoading(false);
    }
  }, [onLoadDomain]);

  const loadDestinations = useCallback(async () => {
    if (!onLoadDestinations) {
      setDestinations(detail?.destinations || []);
      return;
    }
    setDestinationsLoading(true);
    setError("");
    try {
      setDestinations(await onLoadDestinations());
    } catch (cause) {
      setError(friendlyError(cause));
    } finally {
      setDestinationsLoading(false);
    }
  }, [onLoadDestinations, detail?.destinations]);

  const loadActivity = useCallback(async (zoneId: string, range: ActivityRange) => {
    if (!onLoadActivity) return;
    setActivityLoading(true);
    setActivityAccessRequired(false);
    setSelectedEvent(null);
    setError("");
    try {
      setActivity(await onLoadActivity(zoneId, range));
    } catch (cause) {
      const issue = cause as { code?: string; missingScopes?: string[] };
      if (issue?.code === "cloudflare_email_scopes_required" || issue?.missingScopes?.includes("analytics.read")) {
        setActivityAccessRequired(true);
        setActivity([]);
      } else {
        setError(friendlyError(cause));
      }
    } finally {
      setActivityLoading(false);
    }
  }, [onLoadActivity]);

  useEffect(() => {
    if (open) void loadOverview();
  }, [open, loadOverview]);

  useEffect(() => {
    if (open && view === "domain" && selectedZoneId && overview?.connection.status === "connected") {
      void loadDomain(selectedZoneId);
    }
  }, [open, view, selectedZoneId, overview?.connection.status, loadDomain]);

  useEffect(() => {
    if (open && view === "destinations" && overview?.connection.status === "connected") void loadDestinations();
  }, [open, view, overview?.connection.status, loadDestinations]);

  useEffect(() => {
    if (open && view === "domain" && tab === "activity" && selectedZoneId && overview?.connection.status === "connected") {
      void loadActivity(selectedZoneId, activityRange);
    }
  }, [open, view, tab, selectedZoneId, activityRange, overview?.connection.status, loadActivity]);

  const refresh = async () => {
    await loadOverview();
    if (view === "domain" && selectedZoneId) await loadDomain(selectedZoneId);
    if (view === "destinations") await loadDestinations();
    if (view === "domain" && tab === "activity" && selectedZoneId) await loadActivity(selectedZoneId, activityRange);
  };

  const runAction = async (key: string, action: () => Promise<void>, reload = true) => {
    setWorking(key);
    setError("");
    try {
      await action();
      if (reload && selectedZoneId && view === "domain") await loadDomain(selectedZoneId);
      if (reload) await loadOverview();
      if (view === "destinations") await loadDestinations();
    } catch (cause) {
      setError(friendlyError(cause));
    } finally {
      setWorking("");
    }
  };

  const openDomain = (zoneId: string) => {
    setSelectedZoneId(zoneId);
    setDetail(null);
    setTab("overview");
    setView("domain");
    setError("");
  };

  const openDestinations = () => {
    setDestinationOpen(false);
    setView("destinations");
    setError("");
  };

  const backToDomains = () => {
    setView("domains");
    setDetail(null);
    setError("");
  };

  const startRuleEdit = (rule?: WorkCloudflareEmailDomainDetail["rules"][number]) => {
    const address = rule?.matcher?.value || "";
    const action = rule?.action?.type;
    setRuleEditor({
      id: rule?.id,
      localPart: address.includes("@") ? address.slice(0, address.lastIndexOf("@")) : "",
      action: action === "forward" || action === "drop" ? action : "worker",
      destination: rule?.action?.value?.[0] || "",
    });
  };

  const saveRule = async (event: FormEvent) => {
    event.preventDefault();
    if (!detail || !ruleEditor) return;
    const input: RuleInput = {
      localPart: ruleEditor.localPart.trim(),
      action: ruleEditor.action,
      ...(ruleEditor.action === "forward" ? { destination: ruleEditor.destination } : {}),
    };
    await runAction("rule", async () => {
      if (ruleEditor.id) {
        if (!onSaveRule) throw new Error("rule_edit_unavailable");
        await onSaveRule(detail.domain.zoneId, ruleEditor.id, input);
      } else {
        if (!onCreateRule) throw new Error("rule_create_unavailable");
        await onCreateRule(detail.domain.zoneId, input);
      }
      setRuleEditor(null);
    });
  };

  if (!open) return null;

  const connection = overview?.connection;
  const connected = connection?.status === "connected";
  const needsScope = connection?.status === "needs_scope";
  const disconnected = connection?.status === "disconnected";
  const routingReady = Boolean(detail?.routing.enabled && detail.routing.status === "ready");
  const externalMx = detail?.mx.state === "external" || selectedDomain?.mxState === "external";
  const unknownMx = detail?.mx.state === "unknown" || selectedDomain?.mxState === "unknown";
  const sendingConflicts = (sendingPreview?.errors || []).filter(issue =>
    !["mx.missing", "spf.missing", "dkim.missing", "dmarc.missing"].includes(issue.code));

  const heading = view === "destinations" ? "Destination addresses"
    : view === "domain" ? selectedDomain?.domain || detail?.domain.domain || "Email Routing"
    : "Email Routing";
  const subheading = view === "destinations"
    ? "Verified inboxes that can receive forwarded messages."
    : view === "domain"
      ? "Manage inbound routing, sender authentication and delivery settings for this domain."
      : "Manage how incoming email is received and delivered across your domains.";

  const page = (
    <div style={{ width: "100%", minWidth: 0, color: colors.text }}>
      <div style={{ width: "100%", maxWidth: 1260, margin: "0 auto", padding: isPage ? "24px 26px 48px" : 18, display: "grid", gap: 18, alignContent: "start" }}>
        <header style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12, minWidth: 0 }}>
            {view !== "domains" ? <Button onClick={backToDomains}><ArrowLeft size={14} /> Domains</Button> : <div style={{ width: 36, height: 36, display: "grid", placeItems: "center", border: "1px solid " + colors.border, borderRadius: 10, background: colors.panel }}><Mail size={17} /></div>}
            <div style={{ minWidth: 0 }}>
              {view === "domain" ? <div style={{ ...mutedStyle, marginBottom: 4 }}>Email Routing <ChevronRight size={11} style={{ display: "inline", verticalAlign: "middle" }} /> {heading}</div> : null}
              <h1 style={{ margin: 0, fontSize: 23, lineHeight: 1.2, fontWeight: 700, letterSpacing: "-0.7px" }}>{heading}</h1>
              <div style={{ ...mutedStyle, marginTop: 5, maxWidth: 650 }}>{subheading}</div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {view !== "destinations" && connected ? <Button onClick={openDestinations}><Inbox size={14} /> Destination addresses</Button> : null}
            <Button onClick={() => void refresh()} disabled={loading || detailLoading || destinationsLoading || activityLoading}>
              {loading || detailLoading || destinationsLoading || activityLoading ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} />} Refresh
            </Button>
            {!isPage ? <Button onClick={onClose} title="Close email management"><X size={14} /></Button> : null}
          </div>
        </header>

        {error ? <Notice tone="danger">{error}</Notice> : null}

        {!connected && !loading && view === "domains" ? (
          <div style={{ ...cardStyle, display: "flex", alignItems: "center", gap: 13, flexWrap: "wrap" }}>
            <ShieldCheck size={21} color={needsScope ? colors.warning : colors.muted} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 650 }}>{needsScope ? "Review Cloudflare access" : "Connect Cloudflare"}</div>
              <div style={{ ...mutedStyle, marginTop: 3 }}>
                {needsScope
                  ? "AgentSam needs access to manage Email Routing and Email Sending for your domains. Review the requested access in Cloudflare before continuing."
                  : "Connect your Cloudflare account to manage email for your domains."}
              </div>
            </div>
            <Button primary onClick={() => void onConnect?.()} disabled={!onConnect}>{needsScope ? "Review access" : "Connect Cloudflare"}</Button>
          </div>
        ) : null}

        {loading && !overview ? <LoadingState label="Loading domains…" /> : null}

        {view === "domains" && connected ? (
          <section style={{ display: "grid", gap: 12 }}>
            <SectionTitle title="Domains" description="Choose a domain to manage its email settings and routing rules." />
            <div style={{ ...cardStyle, padding: 0, overflow: "hidden" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 9, padding: 12, borderBottom: "1px solid " + colors.border }}>
                <Search size={15} color={colors.muted} />
                <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search domains" aria-label="Search domains" style={{ ...inputStyle, height: 34, border: 0, background: "transparent", padding: 0 }} />
                <span style={{ ...mutedStyle, whiteSpace: "nowrap" }}>{filteredDomains.length} of {overview?.domains.length || 0}</span>
              </div>
              {filteredDomains.length ? (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 720, fontSize: 12 }}>
                    <thead><tr style={{ color: colors.muted, textAlign: "left", background: colors.subtle }}>
                      {["Domain", "Inbound email", "Outbound email", "DNS"].map(label => <th key={label} style={{ padding: "11px 14px", fontWeight: 600, borderBottom: "1px solid " + colors.border }}>{label}</th>)}
                      <th style={{ width: 32, borderBottom: "1px solid " + colors.border }} />
                    </tr></thead>
                    <tbody>
                      {filteredDomains.map(domain => {
                        const inbound = inboundState(domain);
                        const outbound = outboundState(domain);
                        const dnsLabel = domain.mxState === "cloudflare" ? "Cloudflare" : domain.mxState === "external" ? "External provider" : domain.mxState === "none" ? "Not configured" : "Unable to check";
                        return <tr key={domain.zoneId} onClick={() => openDomain(domain.zoneId)} onKeyDown={event => { if (event.key === "Enter") openDomain(domain.zoneId); }} tabIndex={0} role="button" style={{ cursor: "pointer", borderBottom: "1px solid " + colors.border }}>
                          <td style={{ padding: "13px 14px", fontWeight: 650 }}>{domain.domain}</td>
                          <td style={{ padding: "13px 14px" }}><StatusPill tone={inbound.tone}>{inbound.label}</StatusPill></td>
                          <td style={{ padding: "13px 14px" }}><StatusPill tone={outbound.tone}>{outbound.label}</StatusPill></td>
                          <td style={{ padding: "13px 14px", color: colors.muted }}>{dnsLabel}</td>
                          <td style={{ padding: "13px 14px", textAlign: "right" }}><ChevronRight size={15} color={colors.muted} /></td>
                        </tr>;
                      })}
                    </tbody>
                  </table>
                </div>
              ) : <div style={{ padding: 24 }}><EmptyState icon={<Search size={18} />} title="No matching domains" description="Try another search term." /></div>}
            </div>
          </section>
        ) : null}

        {view === "domains" && connected && overview?.domains.length === 0 ? (
          <EmptyState icon={<Cloud size={18} />} title="No domains available" description="No domains were found in the connected Cloudflare account." />
        ) : null}

        {view === "domain" && detailLoading && !detail ? <LoadingState label={"Loading " + (selectedDomain?.domain || "domain") + "…"} /> : null}

        {view === "domain" && detail ? (
          <>
            <nav aria-label="Domain email settings" style={{ display: "flex", gap: 4, borderBottom: "1px solid " + colors.border, overflowX: "auto" }}>
              {([
                ["overview", "Overview"],
                ["activity", "Activity log"],
                ["rules", "Routing rules"],
                ["settings", "Settings"],
              ] as Array<[DomainTab, string]>).map(([id, label]) => (
                <button key={id} type="button" onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined} style={{
                  minHeight: 39, padding: "0 13px", border: 0, borderBottom: "2px solid " + (tab === id ? colors.accent : "transparent"),
                  background: "transparent", color: tab === id ? colors.text : colors.muted, font: "inherit",
                  fontSize: 12, fontWeight: tab === id ? 650 : 500, cursor: "pointer", whiteSpace: "nowrap",
                }}>{label}</button>
              ))}
            </nav>

            {tab === "overview" ? (
              <div style={{ display: "grid", gap: 14 }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 10 }}>
                  <div style={cardStyle}>
                    <div style={{ ...mutedStyle, fontSize: 11 }}>Inbound email</div>
                    <div style={{ marginTop: 8, fontSize: 19, fontWeight: 700 }}>{routingReady ? "Active" : detail.routing.enabled ? "Needs attention" : "Not enabled"}</div>
                    <div style={{ marginTop: 7 }}><StatusPill tone={routingReady ? "success" : externalMx ? "warning" : "muted"}>{routingReady ? "Ready to receive" : externalMx ? "Another provider is configured" : "Not receiving mail"}</StatusPill></div>
                  </div>
                  <div style={cardStyle}>
                    <div style={{ ...mutedStyle, fontSize: 11 }}>Outbound email</div>
                    <div style={{ marginTop: 8, fontSize: 19, fontWeight: 700 }}>{detail.sending.enabled ? "Active" : "Not configured"}</div>
                    <div style={{ marginTop: 7 }}><StatusPill tone={detail.sending.enabled ? "success" : "muted"}>{detail.sending.enabled ? "Sender domain configured" : "Sending setup available"}</StatusPill></div>
                  </div>
                  <div style={cardStyle}>
                    <div style={{ ...mutedStyle, fontSize: 11 }}>Routing rules</div>
                    <div style={{ marginTop: 8, fontSize: 19, fontWeight: 700 }}>{detail.rules.length}</div>
                    <div style={{ marginTop: 7, ...mutedStyle }}>Rules for addresses on this domain</div>
                  </div>
                  <div style={cardStyle}>
                    <div style={{ ...mutedStyle, fontSize: 11 }}>Destination addresses</div>
                    <div style={{ marginTop: 8, fontSize: 19, fontWeight: 700 }}>{detail.destinations.filter(item => item.verified).length}</div>
                    <div style={{ marginTop: 7, ...mutedStyle }}>Verified forwarding inboxes</div>
                  </div>
                </div>

                <section style={cardStyle}>
                  <SectionTitle title="Email Routing" description="Receive messages sent to this domain and route them to an inbox or an AgentSam Worker." action={routingReady ? <StatusPill tone="success"><CheckCircle2 size={12} /> Active</StatusPill> : <StatusPill tone={externalMx ? "warning" : "muted"}>{externalMx ? "Other provider" : "Not enabled"}</StatusPill>} />
                  {externalMx ? <Notice tone="warning">This domain's MX records point to another email provider. Review your mail migration before enabling Email Routing. AgentSam will not replace those records automatically.</Notice> : null}
                  {unknownMx ? <Notice tone="warning">DNS could not be checked. Refresh the domain before changing inbound routing.</Notice> : null}
                  {!routingReady && !externalMx && !unknownMx ? (
                    <div style={{ marginTop: 14, display: "grid", gap: 10 }}>
                      {confirmRouting ? (
                        <Notice tone="warning">
                          Cloudflare will add and lock the DNS records required for inbound email. This changes where new messages for this domain are delivered.
                          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 11 }}>
                            <Button onClick={() => setConfirmRouting(false)}>Cancel</Button>
                            <Button primary disabled={!onEnableRouting || Boolean(working)} onClick={() => void runAction("enable-routing", async () => {
                              if (!onEnableRouting) throw new Error("routing_enable_unavailable");
                              await onEnableRouting(detail.domain.zoneId);
                              setConfirmRouting(false);
                            })}>{working === "enable-routing" ? "Enabling…" : "Confirm and enable"}</Button>
                          </div>
                        </Notice>
                      ) : <Button primary onClick={() => setConfirmRouting(true)} disabled={!onEnableRouting || Boolean(working)}><Plus size={14} /> Enable Email Routing</Button>}
                    </div>
                  ) : <div style={{ marginTop: 12, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                    <div style={mutedStyle}>Manage addresses and delivery actions for this domain.</div>
                    <Button onClick={() => setTab("rules")}>Manage routing rules <ChevronRight size={13} /></Button>
                  </div>}
                </section>

                <section style={cardStyle}>
                  <SectionTitle title="Email Sending" description="Authenticate this domain so AgentSam can send email on its behalf." action={detail.sending.enabled ? <StatusPill tone="success"><CheckCircle2 size={12} /> Configured</StatusPill> : <StatusPill>Not configured</StatusPill>} />
                  {detail.sending.enabled ? (
                    <div style={{ marginTop: 13, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 12 }}>
                      <div><div style={mutedStyle}>Sending domain</div><div style={{ marginTop: 4, fontSize: 13, fontWeight: 600 }}>{detail.sending.name}</div></div>
                      <div><div style={mutedStyle}>DKIM selector</div><div style={{ marginTop: 4, fontSize: 13, fontWeight: 600 }}>{detail.sending.dkimSelector || "Managed by Cloudflare"}</div></div>
                      <div><div style={mutedStyle}>Return path</div><div style={{ marginTop: 4, fontSize: 13, fontWeight: 600 }}>{detail.sending.returnPathDomain || "Managed by Cloudflare"}</div></div>
                    </div>
                  ) : (
                    <div style={{ marginTop: 13, display: "grid", gap: 10 }}>
                      <div style={mutedStyle}>Review the DNS records Cloudflare will add before enabling sending. Existing DMARC records are left unchanged.</div>
                      {!sendingPreview ? <Button onClick={() => void runAction("sending-preview", async () => {
                        if (!onPreviewSending) throw new Error("sending_preview_unavailable");
                        setSendingPreview(await onPreviewSending(detail.domain.zoneId, detail.domain.domain));
                      }, false)} disabled={!onPreviewSending || Boolean(working)}>{working === "sending-preview" ? <LoaderCircle size={14} className="animate-spin" /> : <Search size={14} />} Review DNS changes</Button> : (
                        <div style={{ display: "grid", gap: 9, padding: 12, border: "1px solid " + colors.border, borderRadius: 9, background: colors.subtle }}>
                          <div style={{ fontSize: 13, fontWeight: 650 }}>DNS changes · {sendingPreview.records.length} records</div>
                          {sendingPreview.records.map((record, index) => <div key={record.type + ":" + record.name + ":" + index} style={{ paddingTop: 7, borderTop: "1px solid " + colors.border, display: "grid", gap: 3 }}>
                            <div style={{ fontSize: 12, fontWeight: 650 }}>{record.type} · {record.name}</div>
                            <div style={{ ...mutedStyle, overflowWrap: "anywhere" }}>{record.content}{record.priority != null ? " · Priority " + record.priority : ""}</div>
                          </div>)}
                          {sendingPreview.errors.map((issue, index) => <div key={issue.code + ":" + index} style={{ color: sendingConflicts.includes(issue) ? colors.danger : colors.warning, fontSize: 12 }}>{issue.message || issue.code}</div>)}
                          {sendingConflicts.length ? <Notice tone="danger">Resolve these DNS conflicts before enabling Email Sending. No changes have been made.</Notice> : (
                            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                              <Button onClick={() => setSendingPreview(null)}>Cancel</Button>
                              <Button primary onClick={() => void runAction("enable-sending", async () => {
                                if (!onEnableSending) throw new Error("sending_enable_unavailable");
                                await onEnableSending(detail.domain.zoneId, detail.domain.domain);
                                setSendingPreview(null);
                              })} disabled={!onEnableSending || Boolean(working)}>{working === "enable-sending" ? "Enabling…" : "Enable Email Sending"}</Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </section>
              </div>
            ) : null}

            {tab === "activity" ? (
              <div style={{ display: "grid", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                  <SectionTitle title="Activity log" description="Review messages received by this domain and how they were handled." />
                  <select aria-label="Activity time range" value={activityRange} onChange={event => setActivityRange(event.target.value as ActivityRange)} style={{ ...inputStyle, width: 170 }}>
                    <option value="30m">Last 30 minutes</option><option value="1h">Last hour</option><option value="6h">Last 6 hours</option><option value="12h">Last 12 hours</option><option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option>
                  </select>
                </div>
                {activityAccessRequired ? (
                  <div style={{ ...cardStyle, display: "grid", justifyItems: "center", textAlign: "center", gap: 10, padding: 28 }}>
                    <div style={{ width: 42, height: 42, borderRadius: 12, display: "grid", placeItems: "center", background: colors.subtle }}><Activity size={20} color={colors.muted} /></div>
                    <div style={{ fontSize: 15, fontWeight: 650 }}>Enable email activity</div>
                    <div style={{ ...mutedStyle, maxWidth: 480 }}>Allow AgentSam to read email activity from Cloudflare so you can review delivery results and authentication checks for this domain.</div>
                    <Button primary onClick={() => void (onConnectActivity || onConnect)?.()} disabled={!onConnectActivity && !onConnect}>Continue to Cloudflare</Button>
                    <div style={{ ...mutedStyle, maxWidth: 460, fontSize: 11 }}>Cloudflare will show this request alongside access already granted to AgentSam.</div>
                  </div>
                ) : activityLoading ? <LoadingState label="Loading email activity…" /> : activity.length ? (
                  <div style={{ display: "grid", gridTemplateColumns: selectedEvent ? "minmax(0,1.35fr) minmax(280px,.85fr)" : "minmax(0,1fr)", gap: 12, alignItems: "start" }}>
                    <div style={{ ...cardStyle, padding: 0, overflow: "hidden" }}>
                      <div style={{ overflowX: "auto" }}>
                        <table style={{ width: "100%", minWidth: 660, borderCollapse: "collapse", fontSize: 12 }}>
                          <thead><tr style={{ textAlign: "left", color: colors.muted, background: colors.subtle }}>
                            {["Subject", "Sender", "Recipient", "Received", "Result"].map(label => <th key={label} style={{ padding: "11px 12px", borderBottom: "1px solid " + colors.border, fontWeight: 600 }}>{label}</th>)}
                          </tr></thead>
                          <tbody>{activity.map((event, index) => {
                            const status = activityStatus(event.status);
                            const selected = selectedEvent === event;
                            return <tr key={event.messageId || event.datetime + ":" + index} onClick={() => setSelectedEvent(event)} style={{ cursor: "pointer", background: selected ? colors.subtle : "transparent", borderBottom: "1px solid " + colors.border }}>
                              <td style={{ padding: "12px", maxWidth: 190, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600 }}>{event.subject || "(No subject)"}</td>
                              <td style={{ padding: "12px", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{event.from || "—"}</td>
                              <td style={{ padding: "12px", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{event.to || "—"}</td>
                              <td style={{ padding: "12px", whiteSpace: "nowrap", color: colors.muted }}>{formatDate(event.datetime, true)}</td>
                              <td style={{ padding: "12px" }}><StatusPill tone={status.tone}>{status.label}</StatusPill></td>
                            </tr>;
                          })}</tbody>
                        </table>
                      </div>
                    </div>
                    {selectedEvent ? (
                      <aside style={{ ...cardStyle, display: "grid", gap: 13 }}>
                        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                          <div><div style={{ fontSize: 14, fontWeight: 650 }}>{selectedEvent.subject || "(No subject)"}</div><div style={{ ...mutedStyle, marginTop: 4 }}>{formatDate(selectedEvent.datetime, true)}</div></div>
                          <Button onClick={() => setSelectedEvent(null)} title="Close message details"><X size={13} /></Button>
                        </div>
                        <div style={{ display: "grid", gap: 8 }}>
                          <div><div style={mutedStyle}>Sender</div><div style={{ marginTop: 3, fontSize: 12, overflowWrap: "anywhere" }}>{selectedEvent.from || "—"}</div></div>
                          <div><div style={mutedStyle}>Recipient</div><div style={{ marginTop: 3, fontSize: 12, overflowWrap: "anywhere" }}>{selectedEvent.to || "—"}</div></div>
                          <div><div style={mutedStyle}>Result</div><div style={{ marginTop: 4 }}><StatusPill tone={activityStatus(selectedEvent.status).tone}>{activityStatus(selectedEvent.status).label}</StatusPill></div></div>
                          {selectedEvent.action ? <div><div style={mutedStyle}>Action</div><div style={{ marginTop: 3, fontSize: 12 }}>{selectedEvent.action}</div></div> : null}
                          {selectedEvent.ruleMatched ? <div><div style={mutedStyle}>Routing rule</div><div style={{ marginTop: 3, fontSize: 12, overflowWrap: "anywhere" }}>{selectedEvent.ruleMatched}</div></div> : null}
                        </div>
                        <div style={{ borderTop: "1px solid " + colors.border, paddingTop: 12 }}>
                          <div style={{ fontSize: 13, fontWeight: 650, marginBottom: 9 }}>Authentication</div>
                          {(["spf", "dkim", "dmarc"] as const).map(key => <div key={key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "6px 0", borderTop: "1px solid " + colors.border, fontSize: 12 }}>
                            <span style={{ textTransform: "uppercase", color: colors.muted }}>{key}</span><strong>{authLabel(selectedEvent[key])}</strong>
                          </div>)}
                        </div>
                        {selectedEvent.errorDetail ? <Notice tone="danger">{selectedEvent.errorDetail}</Notice> : null}
                        {selectedEvent.messageId ? <div><div style={mutedStyle}>Message ID</div><div style={{ marginTop: 3, fontSize: 11, overflowWrap: "anywhere" }}>{selectedEvent.messageId}</div></div> : null}
                      </aside>
                    ) : null}
                  </div>
                ) : <EmptyState icon={<Activity size={18} />} title="No email activity" description="No routing events were found for this domain in the selected time range." />}
              </div>
            ) : null}

            {tab === "rules" ? (
              <div style={{ display: "grid", gap: 12 }}>
                <SectionTitle title="Routing rules" description="Choose what happens when an email address on this domain receives a message." action={<Button primary onClick={() => startRuleEdit()} disabled={!routingReady || Boolean(working)}><Plus size={14} /> Create routing rule</Button>} />
                {!routingReady ? <Notice tone="warning">Enable Email Routing before creating or changing routing rules.</Notice> : null}
                {ruleEditor ? (
                  <form onSubmit={saveRule} style={{ ...cardStyle, display: "grid", gap: 12 }}>
                    <SectionTitle title={ruleEditor.id ? "Edit routing rule" : "Create routing rule"} description="Set the address and the action to take when a message arrives." />
                    <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: 8, alignItems: "end" }}>
                      <label style={{ display: "grid", gap: 6, fontSize: 12, fontWeight: 600 }}>
                        Email pattern
                        <input required autoFocus value={ruleEditor.localPart} onChange={event => setRuleEditor({ ...ruleEditor, localPart: event.target.value })} placeholder="support" style={inputStyle} />
                      </label>
                      <div style={{ height: 38, display: "flex", alignItems: "center", color: colors.muted, fontSize: 13 }}>@{detail.domain.domain}</div>
                    </div>
                    <label style={{ display: "grid", gap: 6, fontSize: 12, fontWeight: 600 }}>
                      Action
                      <select value={ruleEditor.action} onChange={event => setRuleEditor({ ...ruleEditor, action: event.target.value as RuleAction })} style={inputStyle}>
                        <option value="forward">Send to an email</option><option value="worker">Send to a Worker</option><option value="drop">Drop</option>
                      </select>
                    </label>
                    {ruleEditor.action === "forward" ? (
                      <label style={{ display: "grid", gap: 6, fontSize: 12, fontWeight: 600 }}>
                        Destination
                        <select value={ruleEditor.destination} onChange={event => setRuleEditor({ ...ruleEditor, destination: event.target.value })} required style={inputStyle}>
                          <option value="">Select a verified destination</option>
                          {verifiedDestinations.map(item => <option key={item.id} value={item.email}>{item.email}</option>)}
                        </select>
                        {!verifiedDestinations.length ? <span style={{ ...mutedStyle, fontWeight: 400 }}>Add and verify a destination address before creating a forwarding rule.</span> : null}
                      </label>
                    ) : null}
                    {ruleEditor.action === "worker" ? <div style={mutedStyle}>Messages will be passed to the AgentSam Worker for processing.</div> : null}
                    {ruleEditor.action === "drop" ? <div style={mutedStyle}>Matching messages will be discarded without forwarding.</div> : null}
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                      <Button onClick={() => setRuleEditor(null)}>Cancel</Button>
                      <Button primary type="submit" disabled={Boolean(working) || !ruleEditor.localPart.trim() || (ruleEditor.action === "forward" && !ruleEditor.destination) || (Boolean(ruleEditor.id) && !onSaveRule) || (!ruleEditor.id && !onCreateRule)}>{working === "rule" ? "Saving…" : "Save rule"}</Button>
                    </div>
                  </form>
                ) : null}
                <div style={{ ...cardStyle, padding: 0, overflow: "hidden" }}>
                  {detail.rules.length ? <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", minWidth: 700, borderCollapse: "collapse", fontSize: 12 }}>
                      <thead><tr style={{ textAlign: "left", color: colors.muted, background: colors.subtle }}>
                        {["Routing rule", "Action", "Status", ""].map(label => <th key={label} style={{ padding: "11px 13px", borderBottom: "1px solid " + colors.border, fontWeight: 600 }}>{label}</th>)}
                      </tr></thead>
                      <tbody>{detail.rules.map(rule => {
                        const address = rule.matcher?.value || "All unmatched addresses";
                        const actionLabel = rule.action?.type === "worker" ? "AgentSam Worker" : rule.action?.type === "forward" ? "Send to " + (rule.action.value?.[0] || "destination") : rule.action?.type === "drop" ? "Drop" : "Unknown action";
                        const managed = rule.source === "wrangler";
                        return <tr key={rule.id} style={{ borderBottom: "1px solid " + colors.border }}>
                          <td style={{ padding: "12px 13px", fontWeight: 600 }}>{address}</td>
                          <td style={{ padding: "12px 13px", color: colors.muted }}>{actionLabel}</td>
                          <td style={{ padding: "12px 13px" }}><StatusPill tone={rule.enabled ? "success" : "muted"}>{rule.enabled ? "Active" : "Paused"}</StatusPill>{managed ? <span style={{ marginLeft: 7, color: colors.muted, fontSize: 11 }}>Managed by Worker</span> : null}</td>
                          <td style={{ padding: "12px 13px", textAlign: "right", whiteSpace: "nowrap" }}>
                            {!managed ? <div style={{ display: "inline-flex", gap: 6 }}>
                              <Button onClick={() => void runAction("toggle:" + rule.id, async () => {
                                if (!onUpdateRule) throw new Error("rule_update_unavailable");
                                await onUpdateRule(detail.domain.zoneId, rule.id, !rule.enabled);
                              })} disabled={Boolean(working)}>{rule.enabled ? "Pause" : "Enable"}</Button>
                              <Button onClick={() => startRuleEdit(rule)} disabled={!routingReady || Boolean(working)}>Edit</Button>
                              <Button danger onClick={() => setDeleteRuleId(rule.id)} disabled={Boolean(working)}><Trash2 size={13} /> Delete</Button>
                            </div> : <span style={{ color: colors.muted }}>Managed outside AgentSam</span>}
                            {deleteRuleId === rule.id ? <div style={{ marginTop: 8, display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 7 }}>
                              <span style={{ color: colors.muted, fontSize: 11 }}>Delete this rule?</span>
                              <Button onClick={() => setDeleteRuleId("")}>Cancel</Button>
                              <Button danger onClick={() => void runAction("delete:" + rule.id, async () => {
                                if (!onDeleteRule) throw new Error("rule_delete_unavailable");
                                await onDeleteRule(detail.domain.zoneId, rule.id);
                                setDeleteRuleId("");
                              })} disabled={Boolean(working)}>Confirm delete</Button>
                            </div> : null}
                          </td>
                        </tr>;
                      })}</tbody>
                    </table>
                  </div> : <div style={{ padding: 18 }}><EmptyState icon={<Mail size={18} />} title="No routing rules" description="Create a rule to decide where messages sent to this domain should go." action={<Button primary onClick={() => startRuleEdit()} disabled={!routingReady}><Plus size={14} /> Create routing rule</Button>} /></div>}
                </div>
              </div>
            ) : null}

            {tab === "settings" ? (
              <div style={{ display: "grid", gap: 14 }}>
                <section style={cardStyle}>
                  <SectionTitle title="Subaddressing" description={"Allow plus-addresses such as billing+invoices@" + detail.domain.domain + " to match the billing@ rule."} action={<StatusPill tone={detail.routing.supportSubaddress ? "success" : "muted"}>{detail.routing.supportSubaddress ? "Enabled" : "Disabled"}</StatusPill>} />
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 14, flexWrap: "wrap" }}>
                    <div style={mutedStyle}>{detail.routing.supportSubaddress ? "Messages sent to plus-addresses can match their base address rule." : "Plus-addresses are matched as separate addresses."}</div>
                    <Button primary={detail.routing.supportSubaddress} onClick={() => void runAction("subaddress", async () => {
                      if (!onUpdateSubaddressing) throw new Error("subaddressing_update_unavailable");
                      setSubaddressSaving(true);
                      try { await onUpdateSubaddressing(detail.domain.zoneId, !detail.routing.supportSubaddress); }
                      finally { setSubaddressSaving(false); }
                    })} disabled={!onUpdateSubaddressing || subaddressSaving || Boolean(working)}>{subaddressSaving ? "Saving…" : detail.routing.supportSubaddress ? "Turn off" : "Turn on"}</Button>
                  </div>
                </section>

                <section style={cardStyle}>
                  <SectionTitle title="DNS records" description="Records Cloudflare uses to receive and authenticate email for this domain." action={<StatusPill tone={detail.routing.status === "unlocked" ? "warning" : detail.routing.enabled ? "success" : "muted"}>{detail.routing.status === "unlocked" ? "Unlocked" : detail.routing.enabled ? "Managed by Cloudflare" : "Not configured"}</StatusPill>} />
                  {detail.routingDnsRecords?.length ? <div style={{ marginTop: 13, overflowX: "auto" }}>
                    <table style={{ width: "100%", minWidth: 650, borderCollapse: "collapse", fontSize: 12 }}>
                      <thead><tr style={{ textAlign: "left", color: colors.muted, background: colors.subtle }}>
                        {["Type", "Name", "Value", "Priority", "TTL"].map(label => <th key={label} style={{ padding: "10px 9px", borderBottom: "1px solid " + colors.border, fontWeight: 600 }}>{label}</th>)}
                      </tr></thead>
                      <tbody>{detail.routingDnsRecords.map((record, index) => <tr key={record.type + ":" + record.name + ":" + index} style={{ borderBottom: "1px solid " + colors.border }}>
                        <td style={{ padding: "10px 9px", fontWeight: 650 }}>{record.type}</td>
                        <td style={{ padding: "10px 9px", overflowWrap: "anywhere" }}>{record.name}</td>
                        <td style={{ padding: "10px 9px", maxWidth: 360, overflowWrap: "anywhere", color: colors.muted }}>{record.content}</td>
                        <td style={{ padding: "10px 9px", color: colors.muted }}>{record.priority ?? "—"}</td>
                        <td style={{ padding: "10px 9px", color: colors.muted }}>{record.ttl === 1 ? "Auto" : record.ttl ? record.ttl + " sec" : "—"}</td>
                      </tr>)}</tbody>
                    </table>
                  </div> : <div style={{ marginTop: 12, ...mutedStyle }}>DNS records will appear here after Email Routing is enabled.</div>}
                  {detail.routing.enabled && detail.routing.status !== "unlocked" ? (
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginTop: 15, paddingTop: 13, borderTop: "1px solid " + colors.border }}>
                      <div><div style={{ fontSize: 13, fontWeight: 600 }}>Unlock DNS records</div><div style={mutedStyle}>Allow these records to be edited in Cloudflare DNS when moving to another email provider.</div></div>
                      {confirmUnlockRouting ? <div style={{ display: "flex", gap: 7, alignItems: "center" }}><Button onClick={() => setConfirmUnlockRouting(false)}>Cancel</Button><Button primary onClick={() => void runAction("unlock-routing", async () => {
                        if (!onUnlockRoutingDns) throw new Error("routing_unlock_unavailable");
                        await onUnlockRoutingDns(detail.domain.zoneId);
                        setConfirmUnlockRouting(false);
                      })} disabled={!onUnlockRoutingDns || Boolean(working)}>{working === "unlock-routing" ? "Unlocking…" : "Confirm unlock"}</Button></div>
                        : <Button onClick={() => setConfirmUnlockRouting(true)} disabled={!onUnlockRoutingDns || Boolean(working)}><Unlock size={13} /> Unlock records</Button>}
                    </div>
                  ) : detail.routing.status === "unlocked" ? <div style={{ marginTop: 13 }}><Notice tone="warning">These records are unlocked. Changes to them can interrupt inbound email.</Notice></div> : null}
                </section>

                {detail.routing.enabled ? <section style={{ ...cardStyle, borderColor: colors.danger }}>
                  <SectionTitle title="Disable Email Routing" description="Stop receiving email through Cloudflare for this domain." />
                  <div style={{ marginTop: 12, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <div style={mutedStyle}>Disabling Email Routing stops inbound processing and removes the DNS records Cloudflare added for routing.</div>
                    {confirmDisableRouting ? <div style={{ display: "flex", gap: 7 }}><Button onClick={() => setConfirmDisableRouting(false)}>Cancel</Button><Button danger onClick={() => void runAction("disable-routing", async () => {
                      if (!onDisableRouting) throw new Error("routing_disable_unavailable");
                      await onDisableRouting(detail.domain.zoneId);
                      setConfirmDisableRouting(false);
                    })} disabled={!onDisableRouting || Boolean(working)}>{working === "disable-routing" ? "Disabling…" : "Confirm disable"}</Button></div>
                      : <Button danger onClick={() => setConfirmDisableRouting(true)} disabled={!onDisableRouting || Boolean(working)}>Disable Email Routing</Button>}
                  </div>
                </section> : null}
              </div>
            ) : null}
          </>
        ) : null}

        {view === "destinations" ? (
          <section style={{ display: "grid", gap: 12 }}>
            <SectionTitle title="Verified inboxes" description="Add and verify the addresses that can receive forwarded messages." action={<Button primary onClick={() => setDestinationOpen(value => !value)}><Plus size={14} /> Add address</Button>} />
            {destinationOpen ? <form onSubmit={event => {
              event.preventDefault();
              void runAction("destination", async () => {
                if (!onCreateDestination) throw new Error("destination_create_unavailable");
                await onCreateDestination(destinationEmail.trim());
                setDestinationEmail("");
                setDestinationOpen(false);
              });
            }} style={{ ...cardStyle, display: "grid", gap: 10 }}>
              <div style={{ fontSize: 13, fontWeight: 650 }}>Add a destination address</div>
              <div style={mutedStyle}>Cloudflare will send a verification email to this address. It can receive forwarded messages after verification.</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input type="email" required value={destinationEmail} onChange={event => setDestinationEmail(event.target.value)} placeholder="name@example.com" style={{ ...inputStyle, flex: "1 1 280px" }} />
                <Button type="submit" primary disabled={!destinationEmail.trim() || Boolean(working) || !onCreateDestination}>{working === "destination" ? "Sending…" : "Send verification"}</Button>
                <Button onClick={() => { setDestinationOpen(false); setDestinationEmail(""); }}>Cancel</Button>
              </div>
            </form> : null}
            {destinationsLoading ? <LoadingState label="Loading destination addresses…" /> : destinations.length ? (
              <div style={{ ...cardStyle, padding: 0, overflow: "hidden" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                  <thead><tr style={{ textAlign: "left", color: colors.muted, background: colors.subtle }}>
                    {["Email address", "Status", "Added"].map(label => <th key={label} style={{ padding: "11px 14px", borderBottom: "1px solid " + colors.border, fontWeight: 600 }}>{label}</th>)}
                  </tr></thead>
                  <tbody>{destinations.map(item => <tr key={item.id} style={{ borderBottom: "1px solid " + colors.border }}>
                    <td style={{ padding: "13px 14px", fontWeight: 600 }}>{item.email}</td>
                    <td style={{ padding: "13px 14px" }}><StatusPill tone={item.verified ? "success" : "warning"}>{item.verified ? "Verified" : "Verification pending"}</StatusPill></td>
                    <td style={{ padding: "13px 14px", color: colors.muted }}>{formatDate(item.created)}</td>
                  </tr>)}</tbody>
                </table>
              </div>
            ) : <EmptyState icon={<Inbox size={18} />} title="No destination addresses" description="Add an inbox and verify it before using it in a forwarding rule." action={<Button primary onClick={() => setDestinationOpen(true)}><Plus size={14} /> Add address</Button>} />}
          </section>
        ) : null}
      </div>
    </div>
  );

  if (isPage) return page;
  return <div role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }} style={{ position: "fixed", inset: 0, zIndex: 120, display: "flex", justifyContent: "flex-end", background: "rgba(10,14,20,.48)" }}>
    <section role="dialog" aria-modal="true" aria-label="Email Routing management" style={{ width: "min(1120px, 100vw)", height: "100%", overflowY: "auto", background: colors.canvas, borderLeft: "1px solid " + colors.border, boxShadow: "-18px 0 60px rgba(0,0,0,.18)" }}>
      {page}
    </section>
  </div>;
}
