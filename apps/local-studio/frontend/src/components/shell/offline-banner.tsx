import { useEffect, useState } from "react";
import { Download, RefreshCw, WifiOff, X } from "lucide-react";
import { useOnline } from "@/hooks/use-online";
import { useWorkStore } from "@/lib/work/store";
import {
  flushOfflineOutbox,
  subscribeOfflineStatus,
  type OfflineStatus,
} from "@/lib/offline/sync";
import { promptInstall, subscribeCanInstall } from "@/lib/offline/install";

/**
 * Offline/sync status strip. Truthful in both directions: offline it says
 * what keeps working and what is queued; back online with queued work it
 * stays until the outbox actually drains, and conflicts are surfaced
 * instead of silently dropped.
 */
export function OfflineBanner() {
  const [mounted, setMounted] = useState(false);
  const online = useOnline();
  const queuedSends = useWorkStore((s) => s.offlineQueue.length);
  const toggleTerminal = useWorkStore((s) => s.toggleTerminal);
  const [status, setStatus] = useState<OfflineStatus>({
    pending: 0,
    conflicts: 0,
    lastSyncAt: null,
    lastError: null,
  });
  const [canInstall, setCanInstall] = useState(false);
  const [installDismissed, setInstallDismissed] = useState(false);

  useEffect(() => {
    setMounted(true);
    const offStatus = subscribeOfflineStatus(setStatus);
    const offInstall = subscribeCanInstall(setCanInstall);
    return () => {
      offStatus();
      offInstall();
    };
  }, []);

  if (!mounted) return null;
  const pending = status.pending + queuedSends;
  const onlyInstall = online && pending === 0 && status.conflicts === 0;
  if (onlyInstall && (!canInstall || installDismissed)) return null;
  const StatusIcon = !online ? WifiOff : onlyInstall ? Download : RefreshCw;

  const message = !online
    ? `Studio cannot be reached. Local drafts are retained; remote services may be unavailable.${
        pending > 0 ? ` ${pending} change${pending === 1 ? "" : "s"} queued to sync.` : ""
      }`
    : status.conflicts > 0
      ? `${status.conflicts} offline change${status.conflicts === 1 ? "" : "s"} conflicted with the server and ${status.conflicts === 1 ? "was" : "were"} not applied. Server version kept.`
      : pending > 0
        ? `Back online — syncing ${pending} queued change${pending === 1 ? "" : "s"}…`
        : "Install AgentSam for offline access and notifications.";

  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-1.5 text-xs text-foreground"
    >
      <StatusIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 leading-snug">{message}</p>
      {canInstall && !installDismissed ? (
        <button
          type="button"
          onClick={() => void promptInstall()}
          className="shrink-0 rounded-md px-2 py-1.5 font-medium text-accent underline-offset-2 hover:underline"
        >
          Install app
        </button>
      ) : null}
      {onlyInstall ? <button type="button" onClick={() => setInstallDismissed(true)} aria-label="Dismiss install suggestion" className="rounded p-1 hover:bg-muted"><X className="size-3.5" aria-hidden /></button> : null}
      {online && pending > 0 ? (
        <button
          type="button"
          onClick={() => void flushOfflineOutbox()}
          className="shrink-0 rounded-md px-2 py-1.5 font-medium text-accent underline-offset-2 hover:underline"
        >
          Sync now
        </button>
      ) : null}
      {!online ? (
        <button
          type="button"
          onClick={() => toggleTerminal()}
          className="shrink-0 rounded-md px-2 py-1.5 font-medium text-accent underline-offset-2 hover:underline"
        >
          Open CLI
        </button>
      ) : null}
    </div>
  );
}
