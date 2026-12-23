import { getTauriInvoke } from "@/lib/desktop/tauri";
import { offlineFetch } from "@/lib/offline/sync";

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

  const poll = async () => {
    try {
      const response = await offlineFetch("/api/notifications?limit=20", {
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      if (!response.ok) return;
      const payload = (await response.json()) as {
        ok?: boolean;
        unreadCount?: number;
        notifications?: InboxRow[];
      };
      if (!payload.ok || !Array.isArray(payload.notifications)) return;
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
    } catch {
      // Offline or signed out: next poll retries; never break the shell.
    }
  };

  void poll();
  window.setInterval(() => void poll(), 30_000);
}
