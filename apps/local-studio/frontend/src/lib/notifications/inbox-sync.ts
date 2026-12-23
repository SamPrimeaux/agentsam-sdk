import { getTauriInvoke } from "@/lib/desktop/tauri";
import { offlineFetch } from "@/lib/offline/sync";
import { documentHidden, pollDelayMs, retryAfterMsFromHeader } from "@/lib/polling/backoff";

/**
 * Inbox -> device sync. The in-app inbox (`/api/notifications`) is the SSOT;
 * this poller is what turns new rows into desktop tray banners/badges and,
 * when the browser already granted permission, OS notifications on web/PWA.
 * Push (service worker) covers the closed-app case; this covers open-app
 * desktop, where Web Push does not exist.
 */
type InboxRow = {
  id: string;
  title: string;
  message: string;
  priority: string;
  readAt: number | null;
  createdAt: number;
  destination: string | null;
};

let started = false;

export function startNotificationInboxSync() {
  if (started || typeof window === "undefined") return;
  started = true;
  const seen = new Set<string>();
  let accountId = "account";
  let first = true;
  let failures = 0;
  let retryAfterMs: number | null = null;

  const poll = async (): Promise<boolean> => {
    try {
      const response = await offlineFetch("/api/notifications?limit=20", {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      if (!response.ok) {
        retryAfterMs = retryAfterMsFromHeader(response.headers.get("retry-after"));
        return false;
      }
      retryAfterMs = null;
      const payload = (await response.json()) as {
        ok?: boolean;
        unreadCount?: number;
        notifications?: InboxRow[];
      };
      if (!payload.ok || !Array.isArray(payload.notifications)) return false;
      const unread = payload.notifications.filter((row) => row.readAt == null);
      const invoke = getTauriInvoke();
      if (invoke) {
        if (accountId === "account") {
          const status = await offlineFetch("/api/notify/status", {
            credentials: "same-origin",
            headers: { accept: "application/json" },
          }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
          if (status?.account_id) accountId = String(status.account_id);
        }
        await invoke("sync_native_notifications", {
          accountId,
          unreadCount: Number(payload.unreadCount || 0),
          alerts: unread.slice(0, 50).map((row) => ({
            id: row.id,
            title: String(row.title || "AgentSam").slice(0, 200),
            message: String(row.message || "").slice(0, 600),
            createdAt: Number(row.createdAt || 0),
          })),
        }).catch(() => undefined);
      } else if (!first && "Notification" in window && Notification.permission === "granted") {
        for (const row of unread) {
          if (seen.has(row.id)) continue;
          if (row.priority === "high" || row.priority === "urgent") {
            try {
              new Notification(String(row.title || "AgentSam"), {
                body: String(row.message || "").slice(0, 400),
                tag: row.id,
              });
            } catch { /* OS notification is best-effort */ }
          }
        }
      }
      for (const row of unread) seen.add(row.id);
      first = false;
      return true;
    } catch {
      // Offline or signed out: next poll retries; never break the shell.
      return false;
    }
  };

  // 30s cadence, jittered; hidden tabs skip the fetch entirely and a
  // failing backend backs off exponentially (Retry-After honored) so
  // 10k open tabs cannot retry-storm a struggling Worker/D1.
  const schedule = () => {
    window.setTimeout(() => {
      if (documentHidden()) {
        schedule();
        return;
      }
      void poll().then((ok) => {
        failures = ok ? 0 : failures + 1;
        schedule();
      });
    }, pollDelayMs({ baseMs: 30_000, failures, retryAfterMs }));
  };
  void poll().then((ok) => {
    failures = ok ? 0 : 1;
    schedule();
  });
}
