import { IconAction } from '@/components/ui/icon-action';
import { Hand, Settings2, ShieldCheck, Check, RefreshCw, X, Terminal, AlertCircle, ChevronDown, Clock, Github, Cloud, Mail, Globe, Database, CreditCard, Folder } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { fetchWithPasskey, loadPasskeys, needsDeviceKeySetup, openSecurityInBrowser, passkeyForApproval, passkeyForChange, securityResponseError, usesDeviceKey } from "@/lib/security/passkeys";
import { approvalAction } from "@/lib/security/passkey-flow";
import { buildNavigateDeepLink } from "@/lib/desktop/open-deep-link";

import { presentApproval, type ApprovalPresentationInput } from "./approval-presentation";
import "./code-approval-menu.css";
import { loadComposerCatalog } from "../../../agentsam/plugins";
import type { ComposerCatalogEntry } from "@inneranimalmedia/agentsam-workbench/capabilities";

function ApprovalIcon({ url, darkUrl, fallback }: { url?: string; darkUrl?: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) return <>{fallback}</>;
  return <><img className="code-approval-brand-light" src={url} alt="" onError={() => setFailed(true)}/><img className="code-approval-brand-dark" src={darkUrl || url} alt="" onError={() => setFailed(true)}/></>;
}

function approvalPlugin(item: Approval, catalog: ComposerCatalogEntry[]) {
  const normalize = (input: string) => input.toLowerCase().replace(/[^a-z0-9]+/g, ".");
  const key = normalize(item.toolKey || item.toolName || item.handlerKey || "");
  const explicit = normalize(item.pluginKey || "");
  return catalog.filter(entry => entry.pluginKey && (entry.kind === "plugin" || entry.kind === "mcp")).sort((a,b) => (b.pluginKey?.length || 0) - (a.pluginKey?.length || 0)).find(entry => {
    const candidate = normalize(entry.pluginKey || "");
    return !!candidate && (explicit === candidate || key === candidate || key.startsWith(candidate + ".") || key.startsWith("agentsam." + candidate + "."));
  });
}

type Approval = ApprovalPresentationInput & {
  id: string;
  conversationId?: string;
  sessionId?: string;
  actionSummary?: string;
  toolName?: string;
  toolKey?: string;
  riskLevel?: string;
  expiresAt?: number;
  sanitizedInput?: Record<string, unknown>;
};
const endpoint = "/api/agent-control/v1/approvals";
const policyEndpoint = "/api/settings/agents/policy";
type ApprovalMode = "ask" | "auto" | "custom";
const MODE_LABEL: Record<ApprovalMode, string> = {
  ask: "Ask for approval",
  auto: "Run automatically",
  custom: "Custom",
};

export function CodeApprovalMenu({ sessionId, inline = false, resourceFilter }: { sessionId?: string; inline?: boolean; resourceFilter?: string }) {
  const [open, setOpen] = useState(false);
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 640px)").matches);
  const [items, setItems] = useState<Approval[]>([]);
  const [error, setError] = useState("");
  const [decisionError, setDecisionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [listReady, setListReady] = useState(false);
  const [action, setAction] = useState<"approve" | "deny" | "policy" | null>(null);
  const actionInFlight = useRef(false);
  const [security, setSecurity] = useState<Awaited<ReturnType<typeof loadPasskeys>> | null>(null);
  const desktop = usesDeviceKey();
  const hasBrowserKey = security?.passkeys.some(key => key.kind === "webauthn");
  const hasDeviceKey = security?.passkeys.some(key => key.kind === "device");
  const desktopLink = buildNavigateDeepLink("/admin/agentsam");
  const [revision, setRevision] = useState(0);
  const [history, setHistory] = useState(resourceFilter !== "mail");
  const [catalog,setCatalog] = useState<ComposerCatalogEntry[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [mode, setMode] = useState<ApprovalMode | null>(null);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 640px)");
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!inline) return;
    const abort = new AbortController();
    loadComposerCatalog(abort.signal).then(entries => {
      if (!abort.signal.aborted) setCatalog(entries);
    }).catch(() => {});
    return () => abort.abort();
  }, [inline]);

  useEffect(() => {
    if (inline) return;
    const abort = new AbortController();
    fetch(policyEndpoint, { credentials: "same-origin", signal: abort.signal })
      .then(async response => {
        if (!response.ok) throw Error("Execution policy unavailable (" + response.status + ")");
        const body = await response.json();
        if (["ask", "auto", "custom"].includes(body.policy?.approvalMode)) setMode(body.policy.approvalMode);
        else throw Error("Execution policy unavailable.");
      })
      .catch(error => { if (!abort.signal.aborted) setError(error.message || "Execution policy unavailable."); });
    return () => abort.abort();
  }, [inline, open]);

  useEffect(() => {
    if (!inline || decidingId) return;
    const abort = new AbortController();
    setListReady(false);
    setSecurity(null);
    void loadPasskeys().then(value => {
      if (!abort.signal.aborted && Array.isArray(value.passkeys)) setSecurity(value);
    }).catch(() => {});
    let loading = false;
    let interval: ReturnType<typeof setInterval> | undefined;
    const load = async (initial = false) => {
      if (loading || actionInFlight.current || abort.signal.aborted || document.visibilityState === "hidden") return;
      loading = true;
      if (initial) setBusy(true);
      try {
        const response = await fetch(endpoint + (history ? "?status=all&limit=100" : "?status=pending&limit=100"), { credentials: "same-origin", signal: abort.signal });
        if (!response.ok) throw Error("Approval service unavailable (" + response.status + ")");
        const approvalBody = await response.json();
        if (!Array.isArray(approvalBody)) throw Error("Unexpected approval response");
        if (!abort.signal.aborted) {
          const visible = (approvalBody as Approval[]).filter(item => (!sessionId || item.conversationId === sessionId || item.sessionId === sessionId) && (!resourceFilter || presentApproval(item).resourceKind === resourceFilter));
          // Pending work stays first; previously decided items remain visible.
          setItems(visible.sort((a: Approval, b: Approval) => Number(b.status === "pending") - Number(a.status === "pending") || (b.createdAt || 0) - (a.createdAt || 0)));
          setListReady(true);
          setError("");
        }
      } catch (error) {
        if (!abort.signal.aborted) { setListReady(false); setError(error instanceof Error ? error.message : String(error)); }
      } finally {
        loading = false;
        if (!abort.signal.aborted) setBusy(false);
      }
    };
    const refreshOnFocus = () => {
      if (interval) clearInterval(interval);
      interval = undefined;
      if (document.visibilityState !== "hidden") {
        void load();
        // Only the visible approval surface polls. No application-wide timer.
        interval = setInterval(() => void load(), 8000);
      }
    };
    void load(true);
    refreshOnFocus();
    window.addEventListener("focus", refreshOnFocus);
    document.addEventListener("visibilitychange", refreshOnFocus);
    return () => {
      abort.abort();
      if (interval) clearInterval(interval);
      window.removeEventListener("focus", refreshOnFocus);
      document.removeEventListener("visibilitychange", refreshOnFocus);
    };
  }, [inline, sessionId, resourceFilter, revision, history, decidingId]);

  useEffect(() => {
    if (inline || !open) return;
    let active = true;
    void loadPasskeys().then(value => { if (active) setSecurity(value); }).catch(() => {});
    return () => { active = false; };
  }, [inline, open]);

  async function saveMode(next: ApprovalMode) {
    if (actionInFlight.current || next === mode) { if (next === mode) setOpen(false); return; }
    actionInFlight.current = true;
    setAction("policy");
    setBusy(true);
    setError("");
    try {
      const response = await fetchWithPasskey(policyEndpoint, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
      }, { approvalMode: next }, () => passkeyForChange("policy:" + next));
      if (!response.ok) throw await securityResponseError(response, "Could not save account policy (" + response.status + "). Try again.");
      const body = await response.json();
      if (body.policy?.approvalMode !== next) throw Error("Policy update could not be verified");
      setMode(next);
      setOpen(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      actionInFlight.current = false;
      setAction(null);
      setBusy(false);
    }
  }

  async function decide(id: string, decision: "approved" | "denied") {
    if (actionInFlight.current || busy || !listReady) return;
    actionInFlight.current = true;
    setAction(decision === "approved" ? "approve" : "deny");
    setDecidingId(id);
    setBusy(true);
    setDecisionError("");
    try {
      const response = await fetchWithPasskey(endpoint + "/" + encodeURIComponent(id) + "/decision", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
      }, { decision }, () => passkeyForApproval(id));
      if (!response.ok) throw await securityResponseError(response, "Could not record decision (" + response.status + "). Refresh and try again.");
      const result = await response.json();
      if (result.approval?.id !== id || result.approval?.status !== decision) throw Error("Decision could not be verified; refresh approvals.");
      // The recorded decision is not proof of command execution.
      setItems(items => items.map(item => item.id === id ? { ...item, ...result.approval } : item));
      setHistory(true);
      setListReady(false);
      setRevision(value => value + 1);
    } catch (error) {
      setDecisionError(error instanceof Error ? error.message : String(error));
    } finally {
      setDecidingId(null);
      setBusy(false);
      setAction(null);
      actionInFlight.current = false;
    }
  }

  const shown = mode ?? "unknown";
  const modeLabel = mode ? MODE_LABEL[mode] : "Execution policy";
  const changeOpen = setOpen;
  const openSecuritySettings = () => {
    changeOpen(false);
    window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/settings/general?view=security" } }));
  };
  const openBrowserApprovals = () => {
    void openSecurityInBrowser("/admin/agentsam").catch(error => {
      setError(error instanceof Error ? error.message : "Could not open AgentSam in your browser.");
    });
  };
  const trigger = (
    <button type="button" className="code-approval-trigger" data-mode={shown} aria-label={"Account execution policy: " + modeLabel}>
      <ShieldCheck size={15} aria-hidden="true" />
      <span className="code-approval-trigger__label">{modeLabel}</span>
    </button>
  );
  const panel = (
    <div className="code-approval-panel" data-inline={inline}>
      {!inline && <><header className="code-approval-header">
        <div>
          <h2 id="code-approval-title">How should AgentSam approve actions?</h2>
          <p id="code-approval-description">Account-wide · Existing tool grants, risk checks and runtime restrictions still apply. Protected changes require your approval key.</p>
        </div>
        <button type="button" className="code-approval-close" onClick={() => changeOpen(false)} aria-label="Close approval settings">
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="code-approval-options" role="group" aria-label="Account execution policy">

        <button type="button" className="code-approval-option" data-mode="auto" aria-pressed={mode === "auto"} disabled={busy || mode === null} onClick={() => void saveMode("auto")}>
          <ShieldCheck size={21} aria-hidden="true" />
          <span><strong>Run automatically</strong><small>Run eligible actions without repeated prompts. Critical actions still require review.</small></span>
          {mode === "auto" && <Check size={19} aria-hidden="true" />}
        </button>
        <button type="button" className="code-approval-option" data-mode="ask" aria-pressed={mode === "ask"} disabled={busy || mode === null} onClick={() => void saveMode("ask")}>
          <Hand size={21} aria-hidden="true" />
          <span><strong>Ask for approval</strong><small>Review actions when required by your policy.</small></span>
          {mode === "ask" && <Check size={19} aria-hidden="true" />}
        </button>
        <button type="button" className="code-approval-option" data-mode="custom" aria-pressed={mode === "custom"} disabled={busy || mode === null} onClick={() => void saveMode("custom")}>
          <Settings2 size={21} aria-hidden="true" />
          <span><strong>Custom</strong><small>Use your configured approval rules.</small></span>
          {mode === "custom" && <Check size={19} aria-hidden="true" />}
        </button>
      </div>{!mode && !error && <p role="status" className="code-approval-empty">Loading execution policy…</p>}</>}
      {inline && <>
      <div className="code-approval-section-header">
        <strong>{resourceFilter === "mail" ? "Mail approvals" : "Approvals history"}</strong>
        <IconAction type="button" variant="ghost" size="icon-sm" className="code-approval-refresh" label="Refresh approvals" disabled={busy} onClick={() => setRevision(value => value + 1)}>
          <RefreshCw size={16} />
        </IconAction>
      </div>
      <div className="code-approval-view" role="group" aria-label="Approval history filter">
        <button type="button" aria-pressed={!history} disabled={busy} onClick={() => setHistory(false)}>Pending</button>
        <button type="button" aria-pressed={history} disabled={busy} onClick={() => setHistory(true)}>History</button>
      </div>
      </>}
      {(decisionError || error) && <p role="alert" className="code-approval-error">{decisionError || error}</p>}
      {desktop && needsDeviceKeySetup(decisionError || error) && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="code-approval-setup" disabled={busy} onClick={openSecuritySettings}>Open AgentSam Security</button>
          {hasBrowserKey && <button type="button" className="code-approval-setup" disabled={busy} onClick={openBrowserApprovals}>Use browser passkey</button>}
        </div>
      )}
      {busy && <p role="status" className="code-approval-empty">{action === "approve" ? (desktop ? "Waiting for Touch ID or the approval receipt…" : "Waiting for your browser passkey or the approval receipt…") : action === "deny" ? "Recording denial…" : action === "policy" ? "Saving account policy…" : "Loading approvals…"}</p>}
      {inline && <>
      {items.some(item => !item.status || item.status === "pending") && listReady && (desktop ? !hasDeviceKey : !hasBrowserKey) && <div className="code-approval-empty">
        <p>{desktop ? (hasDeviceKey === false ? "This account has no enrolled desktop Touch ID key. Set up this Mac in Security settings and authorize it with your existing passkey." : "In AgentSam.app, protected approvals use this Mac’s enrolled Touch ID key.") : (hasBrowserKey === false ? "Your account has an AgentSam.app Touch ID key but no registered browser passkey. Protected approvals must be confirmed on the enrolled Mac." : "Protected approvals open your browser’s passkey chooser. Select the registered passkey from Apple Passwords, Google Password Manager, or your security key.")}</p>
        {!desktop && hasDeviceKey !== false && desktopLink && <p><a href={desktopLink}>Open AgentSam.app</a> — go to Companion → Approvals and review the same request.</p>}
        {desktop && hasBrowserKey && !needsDeviceKeySetup(decisionError || error) && <p>
          <button type="button" className="code-approval-setup" disabled={busy} onClick={openBrowserApprovals}>Use browser passkey</button>
          {" "}Sign in to the same account, then open Companion → Approvals.
        </p>}
        <button type="button" className="code-approval-setup" disabled={busy} onClick={openSecuritySettings}>Review registered keys</button>
      </div>}
      {!items.filter(item => history || !item.status || item.status === "pending").length && !busy && !error &&
        <p className="code-approval-empty">{history ? "No approval activity yet." : inline ? "No pending approvals." : "No pending approvals."}</p>}
      {items.filter(item => history || !item.status || item.status === "pending").map(item => {
        const view = presentApproval(item);
        const actionable = view.status === "pending" && (item.expiresAt == null || item.expiresAt > Date.now());
        const nextAction = approvalAction(desktop, security, item.riskLevel);
        const icons = { github: Github, cloudflare: Cloud, mail: Mail, stripe: CreditCard, browser: Globe, database: Database, files: Folder, terminal: Terminal, other: ShieldCheck };
        const Icon = icons[view.resourceKind as keyof typeof icons] || ShieldCheck;
        const plugin = approvalPlugin(item, catalog);
        return <article key={item.id} className="code-approval-request" data-status={view.status} aria-label={view.title}>
          <details className="code-approval-request-disclosure" open={expanded[item.id] ?? actionable} onToggle={event => { const next = event.currentTarget.open; setExpanded(previous => previous[item.id] === next ? previous : { ...previous, [item.id]: next }); }}>
          <summary className="code-approval-request-header">
            <span className="code-approval-request-icon" data-resource={view.resourceKind}><ApprovalIcon key={plugin?.id || view.resourceKind} url={plugin?.iconUrl} darkUrl={plugin?.iconDarkUrl} fallback={<Icon size={18} aria-hidden="true"/>}/></span>
            <div><small className="code-approval-resource">{plugin?.label || view.resourceLabel}</small><strong>{view.title}</strong><p>{view.summary}</p><small>{!actionable && view.status === "pending" ? "Expired" : view.statusLabel}{item.decidedAt || item.createdAt ? " · " + new Date(item.decidedAt || item.createdAt || 0).toLocaleDateString() : ""}</small></div><ChevronDown size={15} className="code-approval-chevron" aria-hidden="true" />
          </summary>
          <div className="code-approval-meta">
            <span className="code-approval-risk" data-risk={view.risk}>{view.riskLabel}</span>
            <span className="code-approval-status" data-status={view.status}>{!actionable && view.status === "pending" ? "Expired" : view.statusLabel}</span>
          </div>
          {view.primary.length > 0 && <dl className="code-approval-fields">{view.primary.map((row,i) =>
            <div key={i}><dt>{row.label}</dt><dd>{row.value}</dd></div>
          )}</dl>}
          {view.command && <div className="code-approval-command"><span>Command</span><pre>{view.command}</pre></div>}
          {view.commandUnavailable && <p className="code-approval-notice"><AlertCircle size={15} aria-hidden="true" />Full command text is not stored because it may contain secrets. Review the target and request fingerprint; approve only if you recognize the action.</p>}
          {(view.extras.length>0 || view.operation) && <details className="code-approval-details">
            <summary>Technical details <ChevronDown size={14} aria-hidden="true" /></summary>
            <dl className="code-approval-fields">{view.extras.map((row,i)=><div key={i}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
              {view.operation && !view.extras.some(row=>row.label === "Operation") && <div><dt>Operation</dt><dd>{view.operation}</dd></div>}
              <div><dt>Request</dt><dd>{item.id}</dd></div>
            </dl>
          </details>}
          {(item.expiresAt || item.decidedAt || item.createdAt) && <small className="code-approval-time"><Clock size={13} aria-hidden="true" />
            {item.decidedAt ? "Decided " + new Date(item.decidedAt).toLocaleString() :
             item.expiresAt && view.status === "pending" ? "Expires " + new Date(item.expiresAt).toLocaleString() :
             "Requested " + new Date(item.createdAt || item.expiresAt || 0).toLocaleString()}</small>}
          </details>
          {actionable && <div className="code-approval-actions">
            <button type="button" disabled={busy || !listReady || Boolean(decidingId)} onClick={() => void decide(item.id, "denied")}>Deny</button>
            {nextAction === "desktop" && desktopLink ? <button type="button" disabled={busy || !listReady} onClick={() => window.location.assign(desktopLink)}>Open AgentSam.app to approve</button>
              : nextAction === "setup" ? <button type="button" disabled={busy || !listReady} onClick={openSecuritySettings}>Register this Mac for approvals</button>
              : <button className="code-approval-allow" type="button" disabled={busy || !listReady || Boolean(decidingId)} onClick={() => void decide(item.id, "approved")}>{decidingId === item.id ? "Recording…" : nextAction === "touch-id" ? "Approve with Touch ID" : nextAction === "passkey" ? "Approve with passkey" : "Approve once"}</button>}
          </div>}
        </article>;
      })}
      </>}
    </div>
  );

  if (inline) return panel;
  return mobile ? (
    <>
      <button type="button" className="code-approval-trigger" onClick={() => setOpen(true)} data-mode={shown} aria-label={"Account execution policy: " + modeLabel}>
        <ShieldCheck size={15} aria-hidden="true" />
        <span className="code-approval-trigger__label">{modeLabel}</span>
      </button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent className="code-approval-sheet code-approval-sheet--mobile">
          <DialogTitle className="sr-only">Account execution policy</DialogTitle>
          <DialogDescription className="sr-only">Choose how AgentSam handles authorized actions.</DialogDescription>
          {panel}
        </DialogContent>
      </Dialog>
    </>
  ) : (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent className="code-approval-popover" side="top" align="start" sideOffset={10} aria-labelledby="code-approval-title" aria-describedby="code-approval-description">
        {panel}
      </PopoverContent>
    </Popover>
  );
}
