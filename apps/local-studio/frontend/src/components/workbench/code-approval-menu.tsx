import { Hand, Settings2, ShieldCheck, Check, RefreshCw, X, ChevronDown } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useEffect, useState } from "react";
import { fetchWithPasskey, needsDeviceKeySetup, passkeyForApproval, passkeyForChange } from "@/lib/security/passkeys";

type Approval = {
  id: string;
  conversationId?: string;
  sessionId?: string;
  actionSummary?: string;
  toolName?: string;
  toolKey?: string;
  riskLevel?: string;
  sanitizedInput?: Record<string, unknown>;
};
const endpoint = "/api/agent-control/v1/approvals";
const policyEndpoint = "/api/settings/agents/policy";
type ApprovalMode = "ask" | "auto" | "custom";
const MODE_LABEL: Record<ApprovalMode, string> = {
  ask: "Ask for approval",
  auto: "Automatic",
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
    setError("");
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
      if (!abort.signal.aborted) setItems(inline ? approvalBody : approvalBody.filter((item: Approval) => Boolean(sessionId) && (item.conversationId === sessionId || item.sessionId === sessionId)));
    }).catch(error => {
      if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (!abort.signal.aborted) setBusy(false);
    });
    return () => abort.abort();
  }, [open, inline, sessionId, revision]);

  async function saveMode(next: ApprovalMode) {
    setBusy(true);
    setError("");
    try {
      const response = await fetchWithPasskey(policyEndpoint, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
      }, { approvalMode: next }, () => passkeyForChange("policy:" + next));
      if (!response.ok) throw Error("Could not save account policy");
      const body = await response.json();
      if (body.policy?.approvalMode !== next) throw Error("Policy update could not be verified");
      setMode(next);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function decide(id: string, decision: "approved" | "denied") {
    setBusy(true);
    setError("");
    try {
      const response = await fetchWithPasskey(endpoint + "/" + encodeURIComponent(id) + "/decision", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
      }, { decision }, () => passkeyForApproval(id));
      if (!response.ok) throw Error("Could not record decision (" + response.status + ")");
      setRevision(value => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }

  const shown = mode ?? "unknown";
  const shownLabel = mode ? MODE_LABEL[mode] : "Approval settings";
  const changeOpen = (next: boolean) => setOpen(next);
  const trigger = (
    <button type="button" className="code-approval-trigger" data-mode={shown} aria-label={"Account execution policy: " + shownLabel}>
      <ShieldCheck size={15} aria-hidden="true" />
      <span className="code-approval-trigger__label">{shownLabel}</span>
    </button>
  );
  const panel = (
    <div className="code-approval-panel">
      {!inline && <><header className="code-approval-header">
        <div>
          <h2 id="code-approval-title">Execution permissions</h2>
          <p id="code-approval-description">Choose when AgentSam asks before acting. Your granted access and account restrictions still apply.</p>
        </div>
        <button type="button" className="code-approval-close" onClick={() => changeOpen(false)} aria-label="Close approval settings">
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="code-approval-options" role="group" aria-label="Account execution policy">
        <button type="button" className="code-approval-option" data-mode="auto" aria-pressed={mode === "auto"} disabled={busy || mode === null} onClick={() => void saveMode("auto")}>
          <ShieldCheck size={21} aria-hidden="true" />
          <span><strong>Automatic</strong><small>Run routine permitted actions. Ask when policy requires confirmation.</small></span>
          {mode === "auto" && <Check size={19} aria-hidden="true" />}
        </button>
        <button type="button" className="code-approval-option" data-mode="ask" aria-pressed={mode === "ask"} disabled={busy || mode === null} onClick={() => void saveMode("ask")}>
          <Hand size={21} aria-hidden="true" />
          <span><strong>Ask for approval</strong><small>Review actions that need approval. Routine reads can still run.</small></span>
          {mode === "ask" && <Check size={19} aria-hidden="true" />}
        </button>
        <button type="button" className="code-approval-option" data-mode="custom" aria-pressed={mode === "custom"} disabled={busy || mode === null} onClick={() => void saveMode("custom")}>
          <Settings2 size={21} aria-hidden="true" />
          <span><strong>Custom rules</strong><small>Follow the execution restrictions configured for your account.</small></span>
          {mode === "custom" && <Check size={19} aria-hidden="true" />}
        </button>
      </div></>}
      {!inline && <button type="button" className="code-approval-setup" onClick={() => { changeOpen(false); window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/settings/general?view=security" } })); }}>Passkeys &amp; identity verification</button>}
      <div className="code-approval-section-header">
        <strong>{inline ? "Pending account approvals" : "Session approvals"}</strong>
        <button type="button" className="code-approval-refresh" aria-label="Refresh pending approvals" disabled={busy} onClick={() => setRevision(value => value + 1)}>
          <RefreshCw size={16} />
        </button>
      </div>
      {error && <p role="alert" className="code-approval-error">{error}</p>}
      {needsDeviceKeySetup(error) && (
        <button type="button" className="code-approval-setup" onClick={() => {
          changeOpen(false);
          window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/settings/general?view=security" } }));
        }}>Open Security settings</button>
      )}
      {busy && <p role="status" className="code-approval-empty">Loading approvals…</p>}
      {!items.length && !busy && !error && <p className="code-approval-empty">{inline ? "No pending approvals for this account." : "No pending approvals for this session."}</p>}
      {items.map(item => (
        <div key={item.id} className="code-approval-request">
          <strong>{item.actionSummary || item.toolName || item.toolKey || "Action approval"}</strong>
          <small>{item.riskLevel || "Review required"}</small>
          {item.sanitizedInput && <details className="code-approval-details"><summary>Action details <ChevronDown size={14} aria-hidden="true" /></summary><pre>{JSON.stringify(item.sanitizedInput, null, 2)}</pre></details>}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={() => void decide(item.id, "denied")}>Deny</button>
            <button type="button" disabled={busy} onClick={() => void decide(item.id, "approved")}>Approve this action</button>
          </div>
        </div>
      ))}
    </div>
  );

  if (inline) return panel;
  return mobile ? (
    <>
      <button type="button" className="code-approval-trigger" onClick={() => setOpen(true)} data-mode={shown} aria-label={"Account execution policy: " + shownLabel}>
        <ShieldCheck size={15} aria-hidden="true" />
        <span className="code-approval-trigger__label">{shownLabel}</span>
      </button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent portalToBody className="code-approval-sheet code-approval-sheet--mobile">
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
