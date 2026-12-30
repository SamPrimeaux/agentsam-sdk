import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Fingerprint, LoaderCircle, ShieldCheck, Trash2 } from "lucide-react";
import "./passkeys-settings.css";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import {
  addPasskey, authorizeDevice, enableDeviceApproval, loadPasskeys, removePasskey, setStepUpLevel,
  thisDeviceKey, usesDeviceKey, openPasskeySettingsInBrowser, testPasskey,
  type DeviceRequest, type PasskeyRecord, type StepUpLevel,
} from "@/lib/security/passkeys";

const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString();

/** Account passkeys, and which approvals must be confirmed with one. */
export function PasskeysSettings() {
  const [passkeys, setPasskeys] = useState<PasskeyRecord[]>([]);
  const [level, setLevel] = useState<StepUpLevel>("high");
  const [label, setLabel] = useState("");
  const [request, setRequest] = useState<DeviceRequest | null>(null);
  const [deviceKey, setDeviceKey] = useState<string | null>(null);
  const inApp = usesDeviceKey();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [verified, setVerified] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await loadPasskeys();
      setPasskeys(next.passkeys); setLevel(next.level); setRequest(next.deviceRequest); setError("");
      try { setDeviceKey(await thisDeviceKey()); } catch { setDeviceKey(null); }
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const thisMacEnrolled = deviceKey !== null && passkeys.some((key) => key.thumbprint === deviceKey);
  const waiting = inApp && !thisMacEnrolled && request?.thumbprint === deviceKey;
  // While the browser authorizes this Mac, pick up the result without a reload.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh(), 4000);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  const change = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); await refresh(); }
    catch (caught) {
      // Closing the system passkey sheet is not an error worth alarming about.
      setError(caught instanceof Error && caught.name === "NotAllowedError"
        ? "Passkey confirmation was cancelled."
        : caught instanceof Error ? caught.message : String(caught));
    } finally { setBusy(false); }
  };

  return (
    <section className="as-security-settings mx-auto max-w-2xl space-y-6 pb-8">
      <div className="flex items-start gap-3 rounded-2xl border border-border bg-card p-5">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-muted text-foreground"><ShieldCheck className="size-5" /></span>
        <div className="min-w-0"><h2 className="text-lg font-semibold text-foreground">Security &amp; passkeys</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Use Apple Passwords, Google Password Manager, or another compatible passkey provider. Your device chooses how to verify you. Passkeys protect account changes without interrupting routine work.
        </p></div>
      </div>
      {error ? <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p> : null}

      {inApp ? (
        <div className="max-w-2xl space-y-2">
          {thisMacEnrolled ? <p className="text-sm text-foreground">This Mac is authorized for device approvals.</p> : (
            <Button disabled={busy || loading} onClick={() => void change(async () => { await enableDeviceApproval(); })}>
              {busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <Fingerprint className="mr-2 h-4 w-4" />}
              Authorize this Mac
            </Button>
          )}
          <Button variant="outline" disabled={busy || loading} onClick={() => void change(openPasskeySettingsInBrowser)}>
            Manage synced passkeys in browser
          </Button>
          <p className="text-xs text-muted-foreground">Use Safari for Apple Passwords or Chrome for Google Password Manager. Sign in to the same AgentSam account. Existing credentials must authorize new credentials.</p>
          {waiting && request ? (
            <p role="status" className="text-sm text-muted-foreground">
              One more step: in your browser, open this same Settings page and authorize code{" "}
              <span className="font-mono text-foreground">{request.thumbprint.slice(0, 6)}</span>.
            </p>
          ) : null}
        </div>
      ) : (
        <>
          <form className="as-security-add flex max-w-2xl flex-wrap items-end gap-2"
            onSubmit={(event) => { event.preventDefault(); void change(async () => { await addPasskey(label); setLabel(""); }); }}>
            <label className="min-w-0 flex-1 text-xs text-muted-foreground">
              Name
              <input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="e.g. My iPhone"
                className="mt-1 h-9 w-full rounded-md border border-border bg-transparent px-3 text-sm text-foreground outline-none focus-visible:border-accent/60" />
            </label>
            <Button type="submit" disabled={busy || loading}>
              {busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <Fingerprint className="mr-2 h-4 w-4" />}
              Create passkey
            </Button>
          </form>
          {request ? (
            <div className="flex max-w-2xl flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
              <p className="text-sm text-foreground">
                AgentSam.app wants to approve actions using its device key. Code{" "}
                <span className="font-mono">{request.thumbprint.slice(0, 6)}</span>
              </p>
              <Button disabled={busy} onClick={() => void change(() => authorizeDevice(request.thumbprint))}>Authorize</Button>
            </div>
          ) : null}
        </>
      )}

      <div className="max-w-2xl space-y-2"><h3 className="text-sm font-semibold">Saved credentials</h3><ul className="divide-y divide-border rounded-xl border border-border">
        {loading ? <li className="p-3 text-sm text-muted-foreground">Loading…</li>
          : passkeys.length === 0 ? <li className="p-3 text-sm text-muted-foreground">No passkeys yet. Approvals work as before until you add one.</li>
          : passkeys.map((key) => (
            <li key={key.id} className="as-security-key flex items-center justify-between gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm text-foreground">{key.label}</p>
                <p className="text-xs text-muted-foreground">
                  Added {day(key.createdAt)}{key.lastUsedAt ? ` · last used ${day(key.lastUsedAt)}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">{!inApp && key.kind === "webauthn" ? <Button variant="outline" size="sm" disabled={busy} onClick={() => void change(async () => { setVerified(null); await testPasskey(key.id); setVerified(key.id); })}>{verified === key.id ? <><CheckCircle2 className="mr-1.5 h-4 w-4" />Verified</> : "Test passkey"}</Button> : null}
              {removing === key.id ? <><Button variant="outline" size="sm" onClick={() => setRemoving(null)}>Cancel</Button><Button variant="destructive" size="sm" disabled={busy} onClick={() => void change(async () => { await removePasskey(key.id); setRemoving(null); })}>Remove</Button></> : <IconAction label={`Remove ${key.label}`} disabled={busy} onClick={() => setRemoving(key.id)}><Trash2 className="h-4 w-4" /></IconAction>}</div>
            </li>
          ))}
      </ul>{verified ? <p role="status" className="text-xs text-muted-foreground">AgentSam verified the selected passkey. No action was executed.</p> : null}</div>

      <label className="block max-w-2xl rounded-xl border border-border p-4 text-sm font-medium text-foreground">
        Identity verification for action approvals
        <select value={level} disabled={busy || passkeys.length === 0}
          onChange={(event) => void change(() => setStepUpLevel(event.target.value as StepUpLevel))}
          className="mt-3 block min-h-10 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground">
          <option value="security">Account security changes only</option>
          <option value="high">High-risk actions</option>
          <option value="all">Every action</option>
        </select>
        <span className="mt-2 block text-xs font-normal leading-5 text-muted-foreground">This is separate from execution permissions. Changes to credentials and account security still require verification. Your selected approval mode continues to apply.</span>
      </label>
    </section>
  );
}
