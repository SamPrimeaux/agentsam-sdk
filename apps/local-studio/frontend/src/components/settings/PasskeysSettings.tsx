import { useCallback, useEffect, useState } from "react";
import { Fingerprint, LoaderCircle, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { canConfirmOnSurface } from "@/lib/security/passkey-feedback";
import {
  addPasskey, authorizeDevice, enableDeviceApproval, loadPasskeys, removePasskey, setStepUpLevel,
  thisDeviceKey, usesDeviceKey,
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
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const next = await loadPasskeys();
      setPasskeys(next.passkeys); setLevel(next.level); setRequest(next.deviceRequest); setError("");
      setVerified(true);
      try { setDeviceKey(await thisDeviceKey()); }
      catch (caught) { setDeviceKey(null); setError(caught instanceof Error ? caught.message : String(caught)); }
    } catch (caught) { setVerified(false); setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const thisMacEnrolled = deviceKey !== null && passkeys.some((key) => key.thumbprint === deviceKey);
  const waiting = inApp && !thisMacEnrolled && deviceKey !== null && request?.thumbprint === deviceKey;
  const canConfirm = verified && canConfirmOnSurface(passkeys, inApp, deviceKey);
  const canAuthorize = canConfirm && request && (!inApp || thisMacEnrolled) && request.thumbprint !== deviceKey;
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
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally { setBusy(false); }
  };

  return (
    <section className="space-y-6 pb-8">
      <div>
        <h2 className="text-lg font-semibold text-foreground">Passkeys</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Confirm sensitive actions with Face ID, Touch ID or your device PIN. Each confirmation approves one action only.
          Add a passkey on a second device, or one that syncs, so you are not locked out.
        </p>
      </div>
      {error ? <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p> : null}
      {!loading && !verified ? <Button variant="outline" onClick={() => void refresh()}>Retry security check</Button> : null}
      {!loading && verified && passkeys.length > 0 && !canConfirm ? (
        <p className="max-w-2xl rounded-md border border-border p-3 text-sm text-muted-foreground">
          {inApp
            ? "This Mac cannot yet confirm account actions. Enroll it below, then authorize it using an already registered browser passkey or AgentSam.app device."
            : "This account has approval credentials, but none registered for browser WebAuthn. Use the AgentSam.app device that is already enrolled. A browser sign-in alone cannot add another credential or approve a protected action."}
        </p>
      ) : null}

      {inApp ? (
        <div className="max-w-2xl space-y-2">
          {thisMacEnrolled ? <p className="text-sm text-foreground">Touch ID on this Mac is on.</p> : (
            <Button disabled={busy || loading || !verified || waiting} onClick={() => void change(async () => { await enableDeviceApproval(); })}>
              {busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <Fingerprint className="mr-2 h-4 w-4" />}
              Turn on Touch ID for this Mac
            </Button>
          )}
          {waiting && request ? (
            <p role="status" className="text-sm text-muted-foreground">
              One more step: open this Settings page on a device with an already registered credential and authorize code{" "}
              <span className="font-mono text-foreground">{request.thumbprint.slice(0, 6)}</span>.
            </p>
          ) : null}
        </div>
      ) : (
        <>
          <form className="flex max-w-2xl flex-wrap items-end gap-2"
            onSubmit={(event) => { event.preventDefault(); void change(async () => { await addPasskey(label); setLabel(""); }); }}>
            <label className="min-w-56 flex-1 text-xs text-muted-foreground">
              Name
              <input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="My iPhone"
                className="mt-1 h-9 w-full rounded-md border border-border bg-transparent px-3 text-sm text-foreground outline-none focus-visible:border-accent/60" />
            </label>
            <Button type="submit" disabled={busy || loading || !canConfirm}>
              {busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <Fingerprint className="mr-2 h-4 w-4" />}
              Add passkey
            </Button>
          </form>
        </>
      )}

      {request && !waiting ? (
        <div className="flex max-w-2xl flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
          <p className="min-w-0 text-sm text-foreground">
            AgentSam.app wants to approve actions with Touch ID. Verify this request on the device you initiated it from. Code{" "}
            <span className="font-mono">{request.thumbprint.slice(0, 6)}</span>
          </p>
          <Button disabled={busy || !canAuthorize} onClick={() => void change(() => authorizeDevice(request.thumbprint))}>Authorize</Button>
        </div>
      ) : null}

      <ul className="max-w-2xl divide-y divide-border rounded-md border border-border">
        {loading ? <li className="p-3 text-sm text-muted-foreground">Loading…</li>
          : !verified ? <li className="p-3 text-sm text-muted-foreground">Credential inventory unavailable.</li>
          : passkeys.length === 0 ? <li className="p-3 text-sm text-muted-foreground">No passkeys yet. Approvals work as before until you add one.</li>
          : passkeys.map((key) => (
            <li key={key.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="truncate text-sm text-foreground">{key.label}</p>
                <p className="text-xs text-muted-foreground">
                  Added {day(key.createdAt)}{key.lastUsedAt ? ` · last used ${day(key.lastUsedAt)}` : ""}
                </p>
              </div>
              <IconAction label={`Remove ${key.label}`} disabled={busy || !canConfirm} onClick={() => void change(() => removePasskey(key.id))}>
                <Trash2 className="h-4 w-4" />
              </IconAction>
            </li>
          ))}
      </ul>

      <label className="block max-w-2xl text-xs text-muted-foreground">
        Require a passkey to approve
        <select value={level} disabled={busy || !canConfirm || passkeys.length === 0}
          onChange={(event) => void change(() => setStepUpLevel(event.target.value as StepUpLevel))}
          className="mt-1 block h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground">
          <option value="high">High-risk actions</option>
          <option value="all">Every action</option>
        </select>
      </label>
    </section>
  );
}
