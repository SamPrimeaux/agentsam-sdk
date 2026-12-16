import { AlertCircle, Check, Cloud, LoaderCircle, Plus, RefreshCw, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import type {
  WorkCloudflareEmailDomainDetail,
  WorkCloudflareEmailOverview,
  WorkCloudflareEmailSendingPreview,
} from "../../contracts/index";

type RuleInput = { localPart: string; action: "forward" | "worker" | "drop"; destination?: string };
type Props = {
  open: boolean;
  onClose: () => void;
  onConnect?: () => void | Promise<void>;
  onLoadOverview?: () => Promise<WorkCloudflareEmailOverview>;
  onLoadDomain?: (zoneId: string) => Promise<WorkCloudflareEmailDomainDetail>;
  onSyncDomain?: (zoneId: string) => Promise<WorkCloudflareEmailDomainDetail>;
  onEnableRouting?: (zoneId: string) => Promise<WorkCloudflareEmailDomainDetail>;
  onPreviewSending?: (zoneId: string, name?: string) => Promise<WorkCloudflareEmailSendingPreview>;
  onEnableSending?: (zoneId: string, name?: string) => Promise<void>;
  onCreateDestination?: (email: string) => Promise<void>;
  onCreateRule?: (zoneId: string, input: RuleInput) => Promise<void>;
  onUpdateRule?: (zoneId: string, ruleId: string, enabled: boolean) => Promise<void>;
  onDeleteRule?: (zoneId: string, ruleId: string) => Promise<void>;
};

const fieldStyle: CSSProperties = {
  width: "100%", minWidth: 0, border: "1px solid var(--agentsam-work-border)",
  borderRadius: 8, padding: "9px 10px", background: "var(--agentsam-work-panel)",
  color: "var(--agentsam-work-text)", font: "inherit", fontSize: 12,
};
const panelStyle: CSSProperties = {
  border: "1px solid var(--agentsam-work-border)", borderRadius: 12,
  background: "var(--agentsam-work-panel)", padding: 13, minWidth: 0,
};
const buttonStyle: CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 };

function Status({ state, goodLabel, pendingLabel }: { state: boolean; goodLabel: string; pendingLabel: string }) {
  return <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10, color: state ? "var(--agentsam-work-success)" : "var(--agentsam-work-muted)" }}>
    {state ? <Check size={12} /> : <AlertCircle size={12} />}{state ? goodLabel : pendingLabel}
  </span>;
}

export function CloudflareEmailManager(props: Props) {
  const {
    open, onClose, onConnect, onLoadOverview, onLoadDomain, onSyncDomain,
    onEnableRouting, onPreviewSending, onEnableSending, onCreateDestination, onCreateRule,
    onUpdateRule, onDeleteRule,
  } = props;
  const [overview, setOverview] = useState<WorkCloudflareEmailOverview | null>(null);
  const [detail, setDetail] = useState<WorkCloudflareEmailDomainDetail | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState("");
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const [confirmRouting, setConfirmRouting] = useState(false);
  const [sendingPreview, setSendingPreview] = useState<WorkCloudflareEmailSendingPreview | null>(null);
  const [destinationOpen, setDestinationOpen] = useState(false);
  const [destinationEmail, setDestinationEmail] = useState("");
  const [ruleOpen, setRuleOpen] = useState(false);
  const [ruleLocalPart, setRuleLocalPart] = useState("");
  const [ruleAction, setRuleAction] = useState<RuleInput["action"]>("worker");
  const [ruleDestination, setRuleDestination] = useState("");
  const [deleteRuleId, setDeleteRuleId] = useState("");

  const selectedDomain = useMemo(
    () => overview?.domains.find(item => item.zoneId === selectedZoneId) || null,
    [overview, selectedZoneId],
  );
  const verifiedDestinations = detail?.destinations.filter(item => item.verified) || [];

  const loadOverview = useCallback(async () => {
    if (!onLoadOverview) return;
    setLoading(true);
    setError("");
    try {
      const result = await onLoadOverview();
      setOverview(result);
      setSelectedZoneId(current => result.domains.some(item => item.zoneId === current)
        ? current
        : result.domains.find(item => item.domain === "inneranimalmedia.com")?.zoneId || result.domains[0]?.zoneId || "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "cloudflare_email_overview_failed");
    } finally {
      setLoading(false);
    }
  }, [onLoadOverview]);

  const loadDomain = useCallback(async (zoneId: string) => {
    if (!zoneId || !onLoadDomain || overview?.connection.status !== "connected") {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    setError("");
    setConfirmRouting(false);
    setSendingPreview(null);
    try {
      setDetail(await onLoadDomain(zoneId));
    } catch (cause) {
      setDetail(null);
      setError(cause instanceof Error ? cause.message : "cloudflare_email_domain_load_failed");
    } finally {
      setDetailLoading(false);
    }
  }, [onLoadDomain, overview?.connection.status]);

  useEffect(() => {
    if (!open) return;
    void loadOverview();
  }, [open, loadOverview]);

  useEffect(() => {
    if (!open || !selectedZoneId || overview?.connection.status !== "connected") return;
    void loadDomain(selectedZoneId);
  }, [open, selectedZoneId, overview?.connection.status, loadDomain]);

  const refreshAll = async () => {
    await loadOverview();
    if (selectedZoneId && overview?.connection.status === "connected") await loadDomain(selectedZoneId);
  };

  const run = async (key: string, action: () => Promise<void>, refresh = true) => {
    setWorking(key);
    setError("");
    try {
      await action();
      if (refresh && selectedZoneId) await loadDomain(selectedZoneId);
      if (refresh) await loadOverview();
      setConfirmRouting(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "cloudflare_email_operation_failed");
    } finally {
      setWorking("");
    }
  };

  if (!open) return null;

  const connection = overview?.connection;
  const needsScope = connection?.status === "needs_scope";
  const disconnected = connection?.status === "disconnected";
  const routingReady = detail ? detail.routing.enabled && detail.routing.status === "ready" : false;
  const externalMx = detail?.mx.state === "external" || selectedDomain?.mxState === "external";
  const unknownMx = detail?.mx.state === "unknown" || selectedDomain?.mxState === "unknown";
  const sendingConflicts = (sendingPreview?.errors || []).filter(issue => !["mx.missing", "spf.missing", "dkim.missing", "dmarc.missing"].includes(issue.code));

  return (
    <div
      role="presentation"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 120, display: "flex", justifyContent: "flex-end", background: "rgba(10,14,20,.48)" }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Cloudflare Email management"
        style={{ width: "min(860px, 100vw)", height: "100%", display: "flex", flexDirection: "column", background: "var(--agentsam-work-canvas)", color: "var(--agentsam-work-text)", borderLeft: "1px solid var(--agentsam-work-border)", boxShadow: "-18px 0 60px rgba(0,0,0,.18)" }}
      >
        <header style={{ display: "flex", alignItems: "center", gap: 12, padding: "17px 20px", borderBottom: "1px solid var(--agentsam-work-border)", background: "var(--agentsam-work-panel)" }}>
          <div style={{ width: 34, height: 34, borderRadius: 10, display: "grid", placeItems: "center", background: "var(--agentsam-work-panel-subtle)" }}><Cloud size={18} /></div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 700 }}>Cloudflare Email</div>
            <div style={{ marginTop: 2, fontSize: 11, color: "var(--agentsam-work-muted)" }}>Domains, inbound routing and sender authentication</div>
          </div>
          <button type="button" className="agentsam-work-toolbar-button" style={buttonStyle} onClick={() => void refreshAll()} disabled={loading || detailLoading} aria-label="Refresh Cloudflare Email status">
            {loading || detailLoading ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} />} Refresh
          </button>
          <button type="button" className="agentsam-work-toolbar-button" onClick={onClose} aria-label="Close Cloudflare Email"><X size={15} /></button>
        </header>

        <div style={{ flex: 1, overflowY: "auto", padding: 18, display: "grid", alignContent: "start", gap: 14 }}>
          {error ? <div role="alert" style={{ ...panelStyle, borderColor: "var(--agentsam-work-danger)", color: "var(--agentsam-work-danger)", fontSize: 11 }}>{error}</div> : null}

          <div style={{ ...panelStyle, display: "flex", alignItems: "center", gap: 10 }}>
            <ShieldCheck size={17} color={connection?.status === "connected" ? "var(--agentsam-work-success)" : "var(--agentsam-work-warning)"} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 12, fontWeight: 650 }}>{connection?.accountLabel || "Cloudflare connection"}</div>
              <div style={{ marginTop: 2, fontSize: 10, color: "var(--agentsam-work-muted)" }}>
                {connection?.status === "connected" ? "Email Routing and Email Sending permissions are active." : needsScope ? "The existing Cloudflare connection needs the email-specific permissions." : disconnected ? "Connect the existing Cloudflare account to manage email." : "Checking the Cloudflare connection…"}
              </div>
            </div>
            {connection?.status === "connected" ? <Status state={true} goodLabel="Connected" pendingLabel="Needs access" /> : null}
            {needsScope || disconnected ? <button type="button" className="agentsam-work-toolbar-button" data-primary="true" style={buttonStyle} onClick={() => void onConnect?.()} disabled={!onConnect || Boolean(working)}>{needsScope ? "Enable email access" : "Connect Cloudflare"}</button> : null}
          </div>

          {loading && !overview ? <div className="agentsam-work-empty"><LoaderCircle size={18} className="animate-spin" /> Loading Cloudflare domains…</div> : null}
          {overview?.domains.length ? (
            <div style={{ display: "grid", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ fontSize: 11, fontWeight: 700 }}>Managed domains</div>
                <div style={{ fontSize: 10, color: "var(--agentsam-work-muted)" }}>{overview.domains.length} Cloudflare zones owned by this account</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <select aria-label="Select domain" value={selectedZoneId} onChange={event => setSelectedZoneId(event.target.value)} style={{ ...fieldStyle, flex: 1 }}>
                  {overview.domains.map(item => <option key={item.zoneId} value={item.zoneId}>{item.domain}</option>)}
                </select>
                {selectedDomain ? <span style={{ whiteSpace: "nowrap", fontSize: 10, color: selectedDomain.mxState === "cloudflare" ? "var(--agentsam-work-success)" : selectedDomain.mxState === "external" ? "var(--agentsam-work-warning)" : "var(--agentsam-work-muted)" }}>
                  {selectedDomain.mxState === "cloudflare" ? "Cloudflare MX" : selectedDomain.mxState === "external" ? "External MX" : selectedDomain.mxState === "none" ? "No MX" : "MX unknown"}
                </span> : null}
              </div>
            </div>
          ) : null}

          {(needsScope || disconnected) ? (
            <div style={{ ...panelStyle, display: "grid", gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 650 }}>One connection. Just the missing permissions.</div>
              <div style={{ fontSize: 11, color: "var(--agentsam-work-muted)", lineHeight: 1.55 }}>
                AgentSam reuses your current Cloudflare account. Authorizing Email Routing and Email Sending does not create another account connection or require an API token.
              </div>
              {connection?.missingScopes?.length ? <div style={{ fontSize: 10, color: "var(--agentsam-work-muted)" }}>{connection.missingScopes.length} permission scopes will be requested.</div> : null}
            </div>
          ) : null}

          {connection?.status === "connected" && selectedDomain ? (
            <>
              {detailLoading ? <div className="agentsam-work-empty"><LoaderCircle size={18} className="animate-spin" /> Checking {selectedDomain.domain}…</div> : null}
              {detail ? (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 9 }}>
                    <div style={panelStyle}>
                      <div style={{ fontSize: 10, color: "var(--agentsam-work-muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Inbound routing</div>
                      <div style={{ marginTop: 7, fontSize: 14, fontWeight: 700 }}>{detail.routing.enabled && detail.routing.status === "ready" ? "Active" : detail.routing.status === "misconfigured" ? "Needs attention" : "Not enabled"}</div>
                      <div style={{ marginTop: 5 }}><Status state={detail.routing.enabled && detail.routing.status === "ready" && detail.mx.state === "cloudflare"} goodLabel="Cloudflare MX verified" pendingLabel={detail.mx.state === "external" ? "External mail provider" : "Routing not verified"} /></div>
                    </div>
                    <div style={panelStyle}>
                      <div style={{ fontSize: 10, color: "var(--agentsam-work-muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Outbound sending</div>
                      <div style={{ marginTop: 7, fontSize: 14, fontWeight: 700 }}>{detail.sending.enabled ? "Configured" : "Not configured"}</div>
                      <div style={{ marginTop: 5 }}><Status state={detail.sending.enabled} goodLabel="Sender domain active" pendingLabel="Sending DNS not provisioned" /></div>
                    </div>
                  </div>

                  <section style={panelStyle}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700 }}>Email Routing</div>
                        <div style={{ marginTop: 3, fontSize: 10, color: "var(--agentsam-work-muted)" }}>Receive mail and forward it or process it with the AgentSam Worker.</div>
                      </div>
                      {routingReady ? <Status state goodLabel="Ready" pendingLabel="Not ready" /> : null}
                    </div>
                    {externalMx ? (
                      <div style={{ marginTop: 11, padding: 10, borderRadius: 9, background: "var(--agentsam-work-panel-subtle)", color: "var(--agentsam-work-warning)", fontSize: 11, lineHeight: 1.5 }}>
                        Existing MX records point to another mail provider. AgentSam will not replace them automatically. Plan a mail cutover first if you want Cloudflare to receive this domain.
                        {detail.mx.records.length ? <div style={{ marginTop: 6, color: "var(--agentsam-work-muted)", overflowWrap: "anywhere" }}>{detail.mx.records.join(" · ")}</div> : null}
                      </div>
                    ) : unknownMx ? (
                      <div style={{ marginTop: 11, padding: 10, borderRadius: 9, background: "var(--agentsam-work-panel-subtle)", color: "var(--agentsam-work-warning)", fontSize: 11, lineHeight: 1.5 }}>
                        DNS could not be checked, so routing changes are paused. Refresh the domain status and try again; no MX records will be changed while the current provider is unknown.
                      </div>
                    ) : null}
                    {!routingReady && !externalMx && !unknownMx ? (
                      <div style={{ marginTop: 11, display: "grid", gap: 8 }}>
                        {confirmRouting ? (
                          <div style={{ padding: 10, borderRadius: 9, background: "var(--agentsam-work-panel-subtle)", fontSize: 11, lineHeight: 1.5 }}>
                            Cloudflare will add and lock the required MX and SPF records for <strong>{detail.domain.domain}</strong>. This changes inbound mail routing for this domain.
                            <div style={{ display: "flex", justifyContent: "flex-end", gap: 7, marginTop: 9 }}>
                              <button type="button" className="agentsam-work-toolbar-button" onClick={() => setConfirmRouting(false)}>Cancel</button>
                              <button type="button" className="agentsam-work-toolbar-button" data-primary="true" onClick={() => void run("routing", async () => { if (!onEnableRouting) throw new Error("cloudflare_email_routing_unavailable"); await onEnableRouting(detail.domain.zoneId); })} disabled={Boolean(working)}>{working === "routing" ? "Enabling…" : "Confirm and enable"}</button>
                            </div>
                          </div>
                        ) : (
                          <button type="button" className="agentsam-work-toolbar-button" style={{ ...buttonStyle, alignSelf: "flex-start" }} onClick={() => setConfirmRouting(true)} disabled={Boolean(working)}>Enable Email Routing</button>
                        )}
                      </div>
                    ) : null}
                    {routingReady ? <div style={{ marginTop: 10, fontSize: 10, color: "var(--agentsam-work-muted)" }}>Plus-addressing: {detail.routing.supportSubaddress ? "enabled" : "not enabled"}</div> : null}
                  </section>

                  <section style={panelStyle}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700 }}>Email Sending</div>
                        <div style={{ marginTop: 3, fontSize: 10, color: "var(--agentsam-work-muted)" }}>Provision Cloudflare sender authentication without changing the domain's root MX records.</div>
                      </div>
                      {detail.sending.enabled ? <Status state goodLabel="Configured" pendingLabel="Not configured" /> : null}
                    </div>
                    {detail.sending.enabled ? (
                      <div style={{ marginTop: 10, display: "grid", gap: 4, fontSize: 10, color: "var(--agentsam-work-muted)" }}>
                        <div>Domain: <strong style={{ color: "var(--agentsam-work-text)" }}>{detail.sending.name}</strong></div>
                        {detail.sending.dkimSelector ? <div>DKIM selector: {detail.sending.dkimSelector}</div> : null}
                        {detail.sending.returnPathDomain ? <div>Return path: {detail.sending.returnPathDomain}</div> : null}
                      </div>
                    ) : (
                      <div style={{ marginTop: 11, display: "grid", gap: 9 }}>
                        <div style={{ fontSize: 10, color: "var(--agentsam-work-muted)", lineHeight: 1.5 }}>
                          Preview checks the exact DNS records and conflicts before Cloudflare provisions the sender domain. If no DMARC record exists, Cloudflare adds <code>p=reject</code>; an existing DMARC record is left unchanged. If other services send from this domain, confirm their SPF/DKIM alignment first.
                        </div>
                        {!sendingPreview ? (
                          <button type="button" className="agentsam-work-toolbar-button" style={{ ...buttonStyle, alignSelf: "flex-start" }} onClick={() => void run("sending-preview", async () => { if (!onPreviewSending) throw new Error("cloudflare_email_sending_preview_unavailable"); setSendingPreview(await onPreviewSending(detail.domain.zoneId, detail.domain.domain)); }, false)} disabled={Boolean(working)}>
                            {working === "sending-preview" ? "Checking DNS…" : "Preview DNS changes"}
                          </button>
                        ) : (
                          <div style={{ display: "grid", gap: 8, padding: 10, borderRadius: 9, background: "var(--agentsam-work-panel-subtle)" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                              <div style={{ fontSize: 11, fontWeight: 650 }}>DNS preview · {sendingPreview.records.length} records</div>
                              <button type="button" className="agentsam-work-toolbar-button" onClick={() => setSendingPreview(null)}>Clear</button>
                            </div>
                            {sendingPreview.records.map((record, index) => (
                              <div key={`${record.type}:${record.name}:${index}`} style={{ paddingTop: 6, borderTop: "1px solid var(--agentsam-work-border)", display: "grid", gap: 2, fontSize: 10 }}>
                                <div style={{ fontWeight: 650 }}>{record.type} · {record.name}</div>
                                <div style={{ color: "var(--agentsam-work-muted)", overflowWrap: "anywhere" }}>{record.content}{record.priority != null ? ` · priority ${record.priority}` : ""}</div>
                              </div>
                            ))}
                            {sendingPreview.errors.map((issue, index) => (
                              <div key={`${issue.code}:${index}`} style={{ fontSize: 10, color: sendingConflicts.includes(issue) ? "var(--agentsam-work-danger)" : "var(--agentsam-work-warning)" }}>
                                {issue.code}{issue.missing?.name ? ` · missing ${issue.missing.type} ${issue.missing.name}` : ""}{issue.existing?.name ? ` · conflicts with ${issue.existing.type} ${issue.existing.name}` : ""}
                              </div>
                            ))}
                            {sendingConflicts.length ? (
                              <div style={{ fontSize: 10, color: "var(--agentsam-work-danger)" }}>Resolve the DNS conflicts above before provisioning. No DNS changes have been made.</div>
                            ) : (
                              <div style={{ display: "flex", justifyContent: "flex-end", gap: 7, marginTop: 3 }}>
                                <button type="button" className="agentsam-work-toolbar-button" onClick={() => setSendingPreview(null)}>Cancel</button>
                                <button type="button" className="agentsam-work-toolbar-button" data-primary="true" onClick={() => void run("sending", async () => { if (!onEnableSending) throw new Error("cloudflare_email_sending_unavailable"); await onEnableSending(detail.domain.zoneId, detail.domain.domain); })} disabled={Boolean(working)}>{working === "sending" ? "Provisioning…" : "Provision sender domain"}</button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </section>

                  <section style={panelStyle}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700 }}>Destination addresses</div>
                        <div style={{ marginTop: 3, fontSize: 10, color: "var(--agentsam-work-muted)" }}>Verified inboxes that Cloudflare can forward mail to.</div>
                      </div>
                      <button type="button" className="agentsam-work-toolbar-button" style={buttonStyle} onClick={() => setDestinationOpen(value => !value)}><Plus size={13} /> Add destination</button>
                    </div>
                    {destinationOpen ? (
                      <form onSubmit={event => { event.preventDefault(); void run("destination", async () => { if (!onCreateDestination) throw new Error("cloudflare_email_destination_unavailable"); await onCreateDestination(destinationEmail); setDestinationEmail(""); setDestinationOpen(false); }); }} style={{ display: "flex", gap: 7, marginTop: 10 }}>
                        <input type="email" required value={destinationEmail} onChange={event => setDestinationEmail(event.target.value)} placeholder="name@example.com" style={fieldStyle} />
                        <button type="submit" className="agentsam-work-toolbar-button" data-primary="true" disabled={Boolean(working) || !destinationEmail.trim()}>{working === "destination" ? "Adding…" : "Add"}</button>
                      </form>
                    ) : null}
                    <div style={{ display: "grid", gap: 7, marginTop: 10 }}>
                      {detail.destinations.length ? detail.destinations.map(item => (
                        <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 0", borderTop: "1px solid var(--agentsam-work-border)" }}>
                          <div style={{ minWidth: 0, flex: 1, fontSize: 11, overflowWrap: "anywhere" }}>{item.email}</div>
                          <Status state={item.verified} goodLabel="Verified" pendingLabel="Verification pending" />
                        </div>
                      )) : <div style={{ padding: "12px 0", color: "var(--agentsam-work-muted)", fontSize: 11 }}>No forwarding destinations yet.</div>}
                    </div>
                  </section>

                  <section style={panelStyle}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700 }}>Routing rules</div>
                        <div style={{ marginTop: 3, fontSize: 10, color: "var(--agentsam-work-muted)" }}>Send specific addresses to a verified inbox, the AgentSam Worker, or drop them.</div>
                      </div>
                      <button type="button" className="agentsam-work-toolbar-button" style={buttonStyle} onClick={() => setRuleOpen(value => !value)} disabled={!routingReady}><Plus size={13} /> Add rule</button>
                    </div>
                    {ruleOpen ? (
                      <form onSubmit={event => { event.preventDefault(); void run("rule", async () => { if (!onCreateRule) throw new Error("cloudflare_email_rule_unavailable"); await onCreateRule(detail.domain.zoneId, { localPart: ruleLocalPart, action: ruleAction, ...(ruleAction === "forward" ? { destination: ruleDestination } : {}) }); setRuleLocalPart(""); setRuleOpen(false); }); }} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(130px,.8fr)", gap: 7, marginTop: 10 }}>
                        <input value={ruleLocalPart} onChange={event => setRuleLocalPart(event.target.value)} required placeholder="address name" style={fieldStyle} aria-label="Email address local part" />
                        <select value={ruleAction} onChange={event => setRuleAction(event.target.value as RuleInput["action"])} style={fieldStyle} aria-label="Routing action">
                          <option value="worker">AgentSam Worker</option><option value="forward">Forward to email</option><option value="drop">Drop</option>
                        </select>
                        {ruleAction === "forward" ? (
                          <select value={ruleDestination} onChange={event => setRuleDestination(event.target.value)} required style={{ ...fieldStyle, gridColumn: "1 / -1" }} aria-label="Verified destination">
                            <option value="">Select a verified destination</option>
                            {verifiedDestinations.map(item => <option key={item.id} value={item.email}>{item.email}</option>)}
                          </select>
                        ) : null}
                        <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "flex-end", gap: 7 }}>
                          <button type="button" className="agentsam-work-toolbar-button" onClick={() => setRuleOpen(false)}>Cancel</button>
                          <button type="submit" className="agentsam-work-toolbar-button" data-primary="true" disabled={Boolean(working) || !ruleLocalPart.trim() || (ruleAction === "forward" && !ruleDestination)}>{working === "rule" ? "Creating…" : "Create rule"}</button>
                        </div>
                      </form>
                    ) : null}
                    <div style={{ display: "grid", gap: 7, marginTop: 10 }}>
                      {detail.rules.length ? detail.rules.map(rule => {
                        const address = rule.matcher?.value || "All unmatched addresses";
                        const actionName = rule.action?.type === "worker" ? "AgentSam Worker" : rule.action?.type === "forward" ? `Forward · ${rule.action.value?.[0] || "destination"}` : rule.action?.type === "drop" ? "Drop" : "Unknown action";
                        const managed = rule.source === "wrangler";
                        return (
                          <div key={rule.id} style={{ display: "flex", alignItems: "center", gap: 9, padding: "9px 0", borderTop: "1px solid var(--agentsam-work-border)" }}>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontSize: 11, fontWeight: 600, overflowWrap: "anywhere" }}>{address}</div>
                              <div style={{ marginTop: 3, fontSize: 10, color: "var(--agentsam-work-muted)" }}>{actionName}{managed ? " · Worker-managed" : ""}</div>
                            </div>
                            <span style={{ fontSize: 10, color: rule.enabled ? "var(--agentsam-work-success)" : "var(--agentsam-work-muted)" }}>{rule.enabled ? "Active" : "Paused"}</span>
                            {!managed ? <>
                              <button type="button" className="agentsam-work-toolbar-button" onClick={() => void run("rule:" + rule.id, async () => { if (!onUpdateRule) throw new Error("cloudflare_email_rule_unavailable"); await onUpdateRule(detail.domain.zoneId, rule.id, !rule.enabled); })} disabled={Boolean(working)}>{rule.enabled ? "Pause" : "Resume"}</button>
                              {deleteRuleId === rule.id ? (
                                <div style={{ display: "flex", gap: 4 }}>
                                  <button type="button" className="agentsam-work-toolbar-button" onClick={() => setDeleteRuleId("")}>Cancel</button>
                                  <button type="button" className="agentsam-work-toolbar-button" onClick={() => void run("delete:" + rule.id, async () => { if (!onDeleteRule) throw new Error("cloudflare_email_rule_unavailable"); await onDeleteRule(detail.domain.zoneId, rule.id); setDeleteRuleId(""); })} disabled={Boolean(working)}>Delete</button>
                                </div>
                              ) : <button type="button" className="agentsam-work-toolbar-button" onClick={() => setDeleteRuleId(rule.id)} aria-label={`Delete ${address}`}>Delete</button>}
                            </> : null}
                          </div>
                        );
                      }) : <div style={{ padding: "12px 0", color: "var(--agentsam-work-muted)", fontSize: 11 }}>No routing rules found for this domain.</div>}
                    </div>
                  </section>

                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button type="button" className="agentsam-work-toolbar-button" style={buttonStyle} onClick={() => void run("sync", async () => { if (!onSyncDomain) throw new Error("cloudflare_email_sync_unavailable"); setDetail(await onSyncDomain(detail.domain.zoneId)); }, false)} disabled={Boolean(working)}>
                      {working === "sync" ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />} Sync provider status
                    </button>
                  </div>
                </>
              ) : null}
            </>
          ) : null}

          {overview && !overview.domains.length ? <div className="agentsam-work-empty">No Cloudflare zones are registered to this AgentSam account.</div> : null}
        </div>
      </section>
    </div>
  );
}
