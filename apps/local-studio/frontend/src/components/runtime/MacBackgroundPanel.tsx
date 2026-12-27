import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { getTauriInvoke } from "@/lib/desktop/tauri";
import {
  applePlatformRows,
  helperServiceView,
  permissionStateLabel,
  type HelperAction,
  type MacPermission,
  type RcHelperStatus,
} from "./mac-background-view";

/**
 * macOS permissions and background services, on the user's own Mac.
 *
 * System Settings is the authority: every state shown here is what the native
 * shell probed, and every repair opens the real System Settings pane. This
 * panel never invents a permission the OS could disagree with. It renders
 * nothing outside the desktop app or off macOS.
 */

const buttonClass = "inline-flex min-h-9 items-center gap-1 rounded-md border border-border px-3 text-xs hover:bg-muted disabled:opacity-50";

export function MacBackgroundPanel() {
  const [permissions, setPermissions] = useState<MacPermission[] | null>(null);
  const [helper, setHelper] = useState<RcHelperStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const invoke = getTauriInvoke();
    if (!invoke) return;
    setBusy(true);
    setError("");
    try {
      // The helper answers first so the Login Items verdict below reflects it.
      setHelper(await invoke("rc_helper_status", {}) as RcHelperStatus);
      setPermissions(await invoke("macos_permissions_status", {}) as MacPermission[]);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function openPane(id: string) {
    const invoke = getTauriInvoke();
    if (!invoke) return;
    try {
      await invoke("macos_permissions_open", { id });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  async function runHelperAction(action: HelperAction) {
    if (action === "open_login_items") return openPane("login_items");
    const invoke = getTauriInvoke();
    if (!invoke) return;
    setBusy(true);
    setError("");
    try {
      const command = action === "register" ? "rc_helper_service_register" : "rc_helper_service_unregister";
      setHelper(await invoke(command, {}) as RcHelperStatus);
      setPermissions(await invoke("macos_permissions_status", {}) as MacPermission[]);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  if (!getTauriInvoke()) return null;
  if (permissions && permissions.every((permission) => permission.state === "unsupported")) return null;

  const helperView = helperServiceView(helper);
  const platformRows = applePlatformRows(helper);

  return (
    <section className="grid gap-3 rounded-md border border-border p-3 text-xs" aria-label="macOS permissions and background services">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">macOS permissions &amp; background services</p>
          <p className="text-muted-foreground">What macOS currently allows. Fixes open the real System Settings pane.</p>
        </div>
        <button type="button" disabled={busy} className={buttonClass} onClick={() => void refresh()}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          Refresh
        </button>
      </div>

      <ul className="grid gap-2">
        {(permissions ?? []).map((permission) => (
          <li key={permission.id} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 font-medium">{permission.title}</span>
            <span className={permission.state === "not_granted" ? "text-foreground" : "text-muted-foreground"}>
              {permission.state === "granted" ? "✓ " : ""}{permissionStateLabel(permission.state)}
            </span>
            <button type="button" className={buttonClass} onClick={() => void openPane(permission.id)}>
              Open in System Settings
            </button>
          </li>
        ))}
      </ul>

      <div className="grid gap-1 border-t border-border pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 font-medium">Remote-control helper</span>
          {helperView.action ? (
            <button type="button" disabled={busy} className={buttonClass} onClick={() => void runHelperAction(helperView.action as HelperAction)}>
              {busy ? "Working…" : helperView.actionLabel}
            </button>
          ) : null}
        </div>
        <p className="text-muted-foreground">{helperView.summary}</p>
        {helperView.note ? <p className="text-muted-foreground">{helperView.note}</p> : null}
      </div>

      {platformRows.length > 0 ? (
        <details className="grid gap-2 border-t border-border pt-3">
          <summary className="cursor-pointer font-medium">Apple platform diagnostics</summary>
          <p className="my-2 text-muted-foreground">Hardware and helper-process checks only. These do not enable features or grant the workspace permission.</p>
          <dl className="grid gap-2">
            {platformRows.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                <dt>{item.title}</dt><dd className="text-muted-foreground">{item.label}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}

      {error ? <p className="text-destructive" role="alert">{error}</p> : null}
    </section>
  );
}
