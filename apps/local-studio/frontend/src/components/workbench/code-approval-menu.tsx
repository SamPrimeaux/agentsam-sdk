import { Hand, Settings2, ShieldCheck, Check, RefreshCw, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEffect, useRef, useState } from "react";
import { fetchWithPasskey, passkeyForApproval, passkeyForChange } from "@/lib/security/passkeys";
import { needsCredentialRecovery, securityErrorCode, SecurityConfirmationError } from "@/lib/security/passkey-feedback";

type Approval = {
  id: string;
  conversationId?: string;
  sessionId?: string;
  actionSummary?: string;
  toolName?: string;
  toolKey?: string;
  riskLevel?: string;
  sanitizedInput?: Record<string, unknown>;
  expiresAt?: number;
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
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState<ApprovalMode | null>(null);
  const [notice, setNotice] = useState("");
  const [confirmationError, setConfirmationError] = useState<{ message: string; recover: boolean } | null>(null);
  const [now, setNow] = useState(Date.now);
  const decisionInFlight = useRef(false);
  const decisionEpoch = useRef(0);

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
  }, [inline, open]);

  useEffect(() => {
    if (!open && !inline) return;
    const abort = new AbortController();
    let loading = false;
    const refresh = async (initial = false) => {
      if (loading || decisionInFlight.current) return;
      loading = true;
      const epoch = decisionEpoch.current;
      if (initial) { setBusy(true); setError(""); }
      try {
        const approvalResponse = await fetch(endpoint + "?status=pending&limit=100", { credentials: "same-origin", signal: abort.signal });
        if (!approvalResponse.ok) throw Error("Approval service unavailable (" + approvalResponse.status + ")");
        const approvalBody = await approvalResponse.json();
        if (!Array.isArray(approvalBody)) throw Error("Unexpected approval response");
        if (!abort.signal.aborted && epoch === decisionEpoch.current && !decisionInFlight.current) {
          setItems(inline ? approvalBody : approvalBody.filter((item: Approval) => Boolean(sessionId) && (item.conversationId === sessionId || item.sessionId === sessionId)));
          setError("");
        }
      } catch (error) {
        if (!abort.signal.aborted && epoch === decisionEpoch.current) setError(error instanceof Error ? error.message : String(error));
      } finally {
        loading = false;
        if (initial && !abort.signal.aborted && !decisionInFlight.current) setBusy(false);
      }
    };
    void refresh(true);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 3000);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    const focus = () => { void refresh(); };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    return () => { abort.abort(); window.clearInterval(timer); window.clearInterval(clock); window.removeEventListener("focus",focus); document.removeEventListener("visibilitychange",focus); };
  }, [open, inline, sessionId, revision]);

  async function saveMode(next: ApprovalMode) {
    setBusy(true);
    setError("");
    setConfirmationError(null);
    try {
      const response = await fetchWithPasskey(policyEndpoint, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
      }, { approvalMode: next }, () => passkeyForChange("policy:" + next));
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new SecurityConfirmationError(securityErrorCode(body), "Could not save account policy");
      if (body?.policy?.approvalMode !== next) throw Error("Policy update could not be verified");
      setMode(next);
    } catch (error) {
      setConfirmationError({ message: error instanceof Error ? error.message : String(error), recover: needsCredentialRecovery(error) });
    } finally {
      setBusy(false);
    }
  }

  async function decide(id: string, decision: "approved" | "denied") {
    if (decisionInFlight.current) return;
    decisionInFlight.current = true;
    decisionEpoch.current++;
    setBusy(true);
    setError("");
    setNotice("");
    setConfirmationError(null);
    try {
      const response = await fetchWithPasskey(endpoint + "/" + encodeURIComponent(id) + "/decision", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
      }, { decision }, () => passkeyForApproval(id));
      const body = await response.json().catch(() => null);
      if (!response.ok || body?.approval?.id !== id || body?.approval?.status !== decision) {
        throw new SecurityConfirmationError(securityErrorCode(body), response.status === 409 ? "This approval expired, changed, or was already decided. Refreshing its status." : "Could not confirm decision (" + response.status + ")");
      }
      setItems(previous => previous.filter(item => item.id !== id));
      setNotice(decision === "approved" ? "Approval recorded. Return to the requesting action to resume it before expiry." : "Action denied.");
    } catch (error) {
      setConfirmationError({ message: error instanceof Error ? error.message : String(error), recover: needsCredentialRecovery(error) });
    } finally {
      decisionInFlight.current = false;
      setBusy(false);
      setRevision(value => value + 1);
    }
  }

  const shown: ApprovalMode = mode ?? "ask";
  const changeOpen = (next: boolean) => setOpen(next);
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
      {notice && <p role="status" className="code-approval-empty">{notice}</p>}
      {confirmationError && <div role="alert" className="code-approval-error">
        <p>{confirmationError.message}</p>
        {confirmationError.recover && <button type="button" className="mt-2 underline" onClick={() => {
          setOpen(false);
          window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/settings/general?view=security" } }));
        }}>Open Security settings</button>}
      </div>}
      {error && <p role="alert" className="code-approval-error">{error}</p>}
      {busy && <p role="status" className="code-approval-empty">Loading approvals…</p>}
      {!items.length && !busy && !error && <p className="code-approval-empty">{inline ? "No pending approvals for this account." : "No pending approvals for this session."}</p>}
      {items.map(item => (
        <div key={item.id} className="code-approval-request">
          <strong>{item.actionSummary || item.toolName || item.toolKey || "Action approval"}</strong>
          <small>{item.riskLevel || "Review required"}{item.expiresAt ? (item.expiresAt <= now ? " · Expired" : " · " + Math.ceil((item.expiresAt-now)/1000) + "s remaining") : ""}</small>
          {item.sanitizedInput && <pre>{JSON.stringify(item.sanitizedInput, null, 2)}</pre>}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy || Boolean(error) || Boolean(item.expiresAt && item.expiresAt <= now)} onClick={() => void decide(item.id, "denied")}>Deny</button>
            <button type="button" disabled={busy || Boolean(error) || Boolean(item.expiresAt && item.expiresAt <= now)} onClick={() => void decide(item.id, "approved")}>Approve this action</button>
          </div>
        </div>
      ))}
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
