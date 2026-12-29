import { Hand, Settings2, ShieldCheck, Check, RefreshCw, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEffect, useRef, useState } from "react";
import { fetchWithPasskey, loadPasskeys, needsDeviceKeySetup, openSecurityInBrowser, passkeyForApproval, passkeyForChange, securityResponseError, usesDeviceKey } from "@/lib/security/passkeys";
import { approvalAction } from "@/lib/security/passkey-flow";
import { buildNavigateDeepLink } from "@/lib/desktop/open-deep-link";

type Approval = {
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
  const [mode, setMode] = useState<ApprovalMode | null>(null);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 640px)");
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (inline) return;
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
    if (!open && !inline) return;
    const abort = new AbortController();
    setBusy(true);
    setListReady(false);
    setError("");
    setSecurity(null);
    void loadPasskeys().then(value => {
      if (!abort.signal.aborted && Array.isArray(value.passkeys)) setSecurity(value);
    }).catch(() => {});
    Promise.all([
      inline ? Promise.resolve(null) : fetch(policyEndpoint, { credentials: "same-origin", signal: abort.signal }),
      fetch(endpoint + "?status=pending&limit=100", { credentials: "same-origin", signal: abort.signal }),
    ]).then(async ([policyResponse, approvalResponse]) => {
      if (!approvalResponse.ok) throw Error("Approval service unavailable (" + approvalResponse.status + ")");
      if (policyResponse) {
        if (!policyResponse.ok) throw Error("Account policy service unavailable");
        const policyBody = await policyResponse.json();
        if (!["ask", "auto", "custom"].includes(policyBody.policy?.approvalMode)) throw Error("Invalid account policy response");
        if (!abort.signal.aborted) setMode(policyBody.policy.approvalMode);
      }
      const approvalBody = await approvalResponse.json();
      if (!Array.isArray(approvalBody)) throw Error("Unexpected approval response");
      if (!abort.signal.aborted) {
        setItems(inline ? approvalBody : approvalBody.filter((item: Approval) => Boolean(sessionId) && (item.conversationId === sessionId || item.sessionId === sessionId)));
        setListReady(true);
      }
    }).catch(error => {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (!abort.signal.aborted) setBusy(false);
    });
    return () => abort.abort();
  }, [open, inline, sessionId, revision]);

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
    setBusy(true);
    setError("");
    try {
      const response = await fetchWithPasskey(endpoint + "/" + encodeURIComponent(id) + "/decision", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
      }, { decision }, () => passkeyForApproval(id));
      if (!response.ok) throw await securityResponseError(response, "Could not record decision (" + response.status + "). Refresh and try again.");
      setListReady(false);
      setRevision(value => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setBusy(false);
    } finally {
      setAction(null);
      actionInFlight.current = false;
    }
  }

  const shown: ApprovalMode = mode ?? "ask";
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
    <button type="button" className="code-approval-trigger" data-mode={shown} aria-label={"Account execution policy: " + MODE_LABEL[shown]}>
      <ShieldCheck size={15} aria-hidden="true" />
      <span className="code-approval-trigger__label">{MODE_LABEL[shown]}</span>
    </button>
  );
  const panel = (
    <div className="code-approval-panel">
      {!inline && <><header className="code-approval-header">
        <div>
          <h2 id="code-approval-title">How should AgentSam run authorized tools?</h2>
          <p id="code-approval-description">Plugin installation and accepted OAuth scopes authorize tool access. This is the single account-wide execution preference; individual tool definitions do not add approval prompts.</p>
        </div>
        <button type="button" className="code-approval-close" onClick={() => changeOpen(false)} aria-label="Close approval settings">
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="code-approval-options" role="group" aria-label="Account execution policy">
        <p className="code-approval-empty">Confirm protected policy changes with your registered approval key.</p>
        <button type="button" className="code-approval-option" data-mode="auto" aria-pressed={mode === "auto"} disabled={busy || mode === null} onClick={() => void saveMode("auto")}>
          <ShieldCheck size={21} aria-hidden="true" />
          <span><strong>Run automatically</strong><small>Run tools covered by granted plugin scopes without per-tool prompts. Account-wide restrictions still apply.</small></span>
          {mode === "auto" && <Check size={19} aria-hidden="true" />}
        </button>
        <button type="button" className="code-approval-option" data-mode="ask" aria-pressed={mode === "ask"} disabled={busy || mode === null} onClick={() => void saveMode("ask")}>
          <Hand size={21} aria-hidden="true" />
          <span><strong>Ask for approval</strong><small>Require one central approval before each action.</small></span>
          {mode === "ask" && <Check size={19} aria-hidden="true" />}
        </button>
        <button type="button" className="code-approval-option" data-mode="custom" aria-pressed={mode === "custom"} disabled={busy || mode === null} onClick={() => void saveMode("custom")}>
          <Settings2 size={21} aria-hidden="true" />
          <span><strong>Custom</strong><small>Apply configured account-wide policy rules.</small></span>
          {mode === "custom" && <Check size={19} aria-hidden="true" />}
        </button>
      </div></>}
      <div className="code-approval-section-header">
        <strong>{inline ? "Pending account approvals" : "Session approvals"}</strong>
        <button type="button" className="code-approval-refresh" aria-label="Refresh pending approvals" disabled={busy} onClick={() => setRevision(value => value + 1)}>
          <RefreshCw size={16} />
        </button>
      </div>
      {error && <p role="alert" className="code-approval-error">{error}</p>}
      {desktop && needsDeviceKeySetup(error) && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="code-approval-setup" disabled={busy} onClick={openSecuritySettings}>Open AgentSam Security</button>
          {hasBrowserKey && <button type="button" className="code-approval-setup" disabled={busy} onClick={openBrowserApprovals}>Use browser passkey</button>}
        </div>
      )}
      {busy && <p role="status" className="code-approval-empty">{action === "approve" ? (desktop ? "Waiting for Touch ID or the approval receipt…" : "Waiting for your browser passkey or the approval receipt…") : action === "deny" ? "Recording denial…" : action === "policy" ? "Saving account policy…" : "Loading approvals…"}</p>}
      {items.length > 0 && listReady && (!security || security.passkeys.length > 0) && <div className="code-approval-empty">
        <p>{desktop ? (hasDeviceKey === false ? "This account has no enrolled desktop Touch ID key. Set up this Mac in Security settings and authorize it with your existing passkey." : "In AgentSam.app, protected approvals use this Mac’s enrolled Touch ID key.") : (hasBrowserKey === false ? "Your account has an AgentSam.app Touch ID key but no registered browser passkey. Protected approvals must be confirmed on the enrolled Mac." : "Protected approvals open your browser’s passkey chooser. Select the registered passkey from Apple Passwords, Google Password Manager, or your security key.")}</p>
        {!desktop && hasDeviceKey !== false && desktopLink && <p><a href={desktopLink}>Open AgentSam.app</a> — go to Companion → Approvals and review the same request.</p>}
        {desktop && hasBrowserKey && !needsDeviceKeySetup(error) && <p>
          <button type="button" className="code-approval-setup" disabled={busy} onClick={openBrowserApprovals}>Use browser passkey</button>
          {" "}Sign in to the same account, then open Companion → Approvals.
        </p>}
        <button type="button" className="code-approval-setup" disabled={busy} onClick={openSecuritySettings}>Review registered keys</button>
      </div>}
      {!items.length && !busy && !error && <p className="code-approval-empty">{inline ? "No pending approvals for this account." : "No pending approvals for this session."}</p>}
      {items.map(item => {
        const nextAction = approvalAction(desktop, security, item.riskLevel);
        return <div key={item.id} className="code-approval-request">
          <strong>{item.actionSummary || item.toolName || item.toolKey || "Action approval"}</strong>
          <small>{item.riskLevel || "Review required"}{item.expiresAt ? " · Expires " + new Date(item.expiresAt).toLocaleString() : ""}</small>
          {item.sanitizedInput && <pre>{JSON.stringify(item.sanitizedInput, null, 2)}</pre>}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy || !listReady} onClick={() => void decide(item.id, "denied")}>Deny</button>
            {nextAction === "desktop" && desktopLink ? <button type="button" disabled={busy || !listReady} onClick={() => window.location.assign(desktopLink)}>Open AgentSam.app to approve</button>
              : nextAction === "setup" ? <button type="button" disabled={busy || !listReady} onClick={openSecuritySettings}>Register this Mac for approvals</button>
              : <button type="button" disabled={busy || !listReady} onClick={() => void decide(item.id, "approved")}>{nextAction === "touch-id" ? "Approve with Touch ID" : nextAction === "passkey" ? "Approve with passkey" : "Approve this action"}</button>}
          </div>
        </div>;
      })}
    </div>
  );

  if (inline) return panel;
  return mobile ? (
    <>
      <button type="button" className="code-approval-trigger" onClick={() => setOpen(true)} data-mode={shown} aria-label={"Account execution policy: " + MODE_LABEL[shown]}>
        <ShieldCheck size={15} aria-hidden="true" />
        <span className="code-approval-trigger__label">{MODE_LABEL[shown]}</span>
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
