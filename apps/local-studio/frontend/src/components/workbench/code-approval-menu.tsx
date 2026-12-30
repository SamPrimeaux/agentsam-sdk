import { Hand, Settings2, ShieldCheck, Check, RefreshCw, X, Terminal, AlertCircle, ChevronDown, Clock } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEffect, useRef, useState } from "react";
import { fetchWithPasskey, loadPasskeys, needsDeviceKeySetup, openSecurityInBrowser, passkeyForApproval, passkeyForChange, securityResponseError, usesDeviceKey } from "@/lib/security/passkeys";
import { approvalAction } from "@/lib/security/passkey-flow";
import { buildNavigateDeepLink } from "@/lib/desktop/open-deep-link";

import { presentApproval, type ApprovalPresentationInput } from "./approval-presentation";
import "./code-approval-menu.css";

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

export function CodeApprovalMenu({ sessionId, inline = false }: { sessionId?: string; inline?: boolean }) {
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
  const [history, setHistory] = useState(true);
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
    const abort = new AbortController();
    fetch(policyEndpoint, { credentials: "same-origin", signal: abort.signal })
      .then(async response => {
        if (!response.ok) return;
        const body = await response.json();
        if (["ask", "auto", "custom"].includes(body.policy?.approvalMode)) setMode(body.policy.approvalMode);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [inline]);

  useEffect(() => {
    if ((!open && !inline) || decidingId) return;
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
          const visible = inline ? approvalBody : approvalBody.filter((item: Approval) => Boolean(sessionId) && (item.conversationId === sessionId || item.sessionId === sessionId));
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
  }, [open, inline, sessionId, revision, history, decidingId]);

  async function saveMode(next: ApprovalMode) {
    if (actionInFlight.current) return;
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
  const changeOpen = (next: boolean) => setOpen(next);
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
          <h2 id="code-approval-title">How should AgentSam run authorized tools?</h2>
          <p id="code-approval-description">Plugin installation and accepted OAuth scopes authorize tool access. Your single account-wide execution preference controls routine actions; risk checks and execution restrictions still apply.</p>
        </div>
        <button type="button" className="code-approval-close" onClick={() => changeOpen(false)} aria-label="Close approval settings">
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="code-approval-options" role="group" aria-label="Account execution policy">
        <p className="code-approval-empty">Confirm protected policy changes with your registered approval key.</p>
        <button type="button" className="code-approval-option" data-mode="auto" aria-pressed={mode === "auto"} disabled={busy || mode === null} onClick={() => void saveMode("auto")}>
          <ShieldCheck size={21} aria-hidden="true" />
          <span><strong>Run automatically</strong><small>Run eligible authorized actions without repeated prompts. Critical or explicitly confirmation-required actions still need review.</small></span>
          {mode === "auto" && <Check size={19} aria-hidden="true" />}
        </button>
        <button type="button" className="code-approval-option" data-mode="ask" aria-pressed={mode === "ask"} disabled={busy || mode === null} onClick={() => void saveMode("ask")}>
          <Hand size={21} aria-hidden="true" />
          <span><strong>Ask for approval</strong><small>Request approval for actions that require review under account policy.</small></span>
          {mode === "ask" && <Check size={19} aria-hidden="true" />}
        </button>
        <button type="button" className="code-approval-option" data-mode="custom" aria-pressed={mode === "custom"} disabled={busy || mode === null} onClick={() => void saveMode("custom")}>
          <Settings2 size={21} aria-hidden="true" />
          <span><strong>Custom</strong><small>Apply configured account-wide policy rules.</small></span>
          {mode === "custom" && <Check size={19} aria-hidden="true" />}
        </button>
      </div></>}
      {inline && <label className="code-approval-inline-policy">
        Account execution policy
        <select aria-label="Account execution policy" value={mode ?? ""} disabled={busy || mode === null} onChange={event => void saveMode(event.target.value as ApprovalMode)}>
          {mode === null && <option value="">Loading…</option>}
          {Object.entries(MODE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>}
      <div className="code-approval-section-header">
        <strong>{inline ? "Account approvals" : "Session approvals"}</strong>
        <button type="button" className="code-approval-refresh" aria-label="Refresh pending approvals" disabled={busy} onClick={() => setRevision(value => value + 1)}>
          <RefreshCw size={16} />
        </button>
      </div>
      <div className="code-approval-view" role="group" aria-label="Approval history filter">
        <button type="button" aria-pressed={!history} disabled={busy} onClick={() => setHistory(false)}>Pending</button>
        <button type="button" aria-pressed={history} disabled={busy} onClick={() => setHistory(true)}>All activity</button>
      </div>
      {(decisionError || error) && <p role="alert" className="code-approval-error">{decisionError || error}</p>}
      {desktop && needsDeviceKeySetup(decisionError || error) && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="code-approval-setup" disabled={busy} onClick={openSecuritySettings}>Open AgentSam Security</button>
          {hasBrowserKey && <button type="button" className="code-approval-setup" disabled={busy} onClick={openBrowserApprovals}>Use browser passkey</button>}
        </div>
      )}
      {busy && <p role="status" className="code-approval-empty">{action === "approve" ? (desktop ? "Waiting for Touch ID or the approval receipt…" : "Waiting for your browser passkey or the approval receipt…") : action === "deny" ? "Recording denial…" : action === "policy" ? "Saving account policy…" : "Loading approvals…"}</p>}
      {items.some(item => !item.status || item.status === "pending") && listReady && (!security || security.passkeys.length > 0) && <div className="code-approval-empty">
        <p>{desktop ? (hasDeviceKey === false ? "This account has no enrolled desktop Touch ID key. Set up this Mac in Security settings and authorize it with your existing passkey." : "In AgentSam.app, protected approvals use this Mac’s enrolled Touch ID key.") : (hasBrowserKey === false ? "Your account has an AgentSam.app Touch ID key but no registered browser passkey. Protected approvals must be confirmed on the enrolled Mac." : "Protected approvals open your browser’s passkey chooser. Select the registered passkey from Apple Passwords, Google Password Manager, or your security key.")}</p>
        {!desktop && hasDeviceKey !== false && desktopLink && <p><a href={desktopLink}>Open AgentSam.app</a> — go to Companion → Approvals and review the same request.</p>}
        {desktop && hasBrowserKey && !needsDeviceKeySetup(decisionError || error) && <p>
          <button type="button" className="code-approval-setup" disabled={busy} onClick={openBrowserApprovals}>Use browser passkey</button>
          {" "}Sign in to the same account, then open Companion → Approvals.
        </p>}
        <button type="button" className="code-approval-setup" disabled={busy} onClick={openSecuritySettings}>Review registered keys</button>
      </div>}
      {!items.filter(item => history || !item.status || item.status === "pending").length && !busy && !error &&
        <p className="code-approval-empty">{history ? "No approval activity yet." : inline ? "No pending approvals for this account." : "No pending approvals for this session."}</p>}
      {items.filter(item => history || !item.status || item.status === "pending").map(item => {
        const view = presentApproval(item);
        const actionable = view.status === "pending" && (item.expiresAt == null || item.expiresAt > Date.now());
        const nextAction = approvalAction(desktop, security, item.riskLevel);
        const Icon = view.terminal ? Terminal : ShieldCheck;
        return <article key={item.id} className="code-approval-request" data-status={view.status} aria-label={view.title}>
          <header className="code-approval-request-header">
            <span className="code-approval-request-icon"><Icon size={18} aria-hidden="true" /></span>
            <div><strong>{view.title}</strong><p>{view.summary}</p></div>
          </header>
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
          {actionable && <div className="code-approval-actions">
            <button type="button" disabled={busy || !listReady || Boolean(decidingId)} onClick={() => void decide(item.id, "denied")}>Deny</button>
            {nextAction === "desktop" && desktopLink ? <button type="button" disabled={busy || !listReady} onClick={() => window.location.assign(desktopLink)}>Open AgentSam.app to approve</button>
              : nextAction === "setup" ? <button type="button" disabled={busy || !listReady} onClick={openSecuritySettings}>Register this Mac for approvals</button>
              : <button className="code-approval-allow" type="button" disabled={busy || !listReady || Boolean(decidingId)} onClick={() => void decide(item.id, "approved")}>{decidingId === item.id ? "Recording…" : nextAction === "touch-id" ? "Approve with Touch ID" : nextAction === "passkey" ? "Approve with passkey" : "Approve once"}</button>}
          </div>}
        </article>;
      })}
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
          <DialogTitle className="sr-only">Account execution policy and session approvals</DialogTitle>
          <DialogDescription className="sr-only">Choose the account-wide execution policy and review pending approvals.</DialogDescription>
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
