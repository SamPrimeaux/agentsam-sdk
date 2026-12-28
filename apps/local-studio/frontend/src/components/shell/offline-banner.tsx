import { useEffect, useState } from "react";
import { Download, WifiOff } from "lucide-react";
import { useOnline } from "@/hooks/use-online";
import { isPackagedDesktop } from "@/lib/desktop/tauri";
import { useWorkStore } from "@/lib/work/store";
import {
  flushOfflineOutbox,
  subscribeOfflineStatus,
  type OfflineStatus,
} from "@/lib/offline/sync";
import {
  MAC_DOWNLOAD_PATH,
  offersMacDownload,
  promptInstall,
  subscribeCanInstall,
} from "@/lib/offline/install";

const MAC_DISMISSED_KEY = "agentsam.mac-download.dismissed";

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

  const [macDownload, setMacDownload] = useState(false);

  useEffect(() => {
    setMounted(true);
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(MAC_DISMISSED_KEY) === "1";
    } catch {
      // Storage can be blocked; showing the offer again is harmless.
    }
    setMacDownload(!dismissed && offersMacDownload());
    const offStatus = subscribeOfflineStatus(setStatus);
    const offInstall = subscribeCanInstall(setCanInstall);
    return () => {
      offStatus();
      offInstall();
    };
  }, []);

  if (!mounted) return null;
  const pending = status.pending + queuedSends;
  const nativeDesktop = isPackagedDesktop();
  const showInstall = canInstall && !nativeDesktop;
  const showDownload = macDownload && !nativeDesktop;
  if (online && pending === 0 && status.conflicts === 0 && !showInstall && !showDownload) return null;
  const idle = online && pending === 0 && status.conflicts === 0;
  const showMac = idle && showDownload;
  const Icon = showMac ? Download : WifiOff;

  const dismissMac = () => {
    setMacDownload(false);
    try {
      localStorage.setItem(MAC_DISMISSED_KEY, "1");
    } catch {
      // Dismissed for this visit only.
    }
  };

  const message = !online
    ? `Offline — your chats and settings on this device keep working. CLI still works.${
        pending > 0 ? ` ${pending} change${pending === 1 ? "" : "s"} queued to sync.` : ""
      }`
    : status.conflicts > 0
      ? `${status.conflicts} offline change${status.conflicts === 1 ? "" : "s"} conflicted with the server and ${status.conflicts === 1 ? "was" : "were"} not applied. Server version kept.`
      : pending > 0
        ? `Back online — syncing ${pending} queued change${pending === 1 ? "" : "s"}…`
        : showMac
          ? "Get native AgentSam for Mac: local terminal, files and tray."
          : "Install AgentSam for offline access and notifications.";

  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2 text-xs text-foreground"
    >
      <Icon className="size-3.5 shrink-0 text-stone" aria-hidden />
      <p className="min-w-0 flex-1 leading-snug">{message}</p>
      {showMac ? (
        <>
          <a
            href={MAC_DOWNLOAD_PATH}
            target="_blank"
            rel="noreferrer"
            className="shrink-0 rounded-md px-2 py-1.5 font-medium text-accent underline-offset-2 hover:underline"
          >
            Download for Mac
          </a>
          <button
            type="button"
            onClick={dismissMac}
            className="shrink-0 rounded-md px-2 py-1.5 text-stone underline-offset-2 hover:underline"
          >
            Dismiss
          </button>
        </>
      ) : null}
      {showInstall && !showMac ? (
        <button
          type="button"
          onClick={() => void promptInstall()}
          className="shrink-0 rounded-md px-2 py-1.5 font-medium text-accent underline-offset-2 hover:underline"
        >
          Install app
        </button>
      ) : null}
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
