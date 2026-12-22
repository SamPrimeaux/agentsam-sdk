/**
 * The hosted and bundled Studio require an online, authoritative identity/CMS
 * API. Documents are never cached: a stale HTML shell can request JS chunks
 * removed by a newer deployment and strand editors on a blank page. The app
 * worker (/push-sw.js) is therefore network-only by design — it delivers push,
 * routes notification clicks, and recovers failed navigations with a static
 * offline page — and registering it keeps the installed PWA backed by a live
 * worker with a fetch handler.
 */
const LEGACY_CACHE_PREFIX = "agentsam-work-shell-";

/** App worker: push + click routing + network-only navigation recovery. No caches. */
export const APP_WORKER_URL = "/push-sw.js";

export function registerOfflineShell() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

  // Retire the legacy offline shell and its caches exactly once per load; the
  // app worker below is cache-free, so nothing it serves can go stale.
  void (async () => {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.filter((registration) => {
        const workerUrl = registration.active?.scriptURL || registration.waiting?.scriptURL || registration.installing?.scriptURL;
        if (!workerUrl) return false;
        const path = new URL(workerUrl).pathname;
        return new URL(workerUrl).origin === window.location.origin && path === "/sw.js";
      }).map((registration) => registration.unregister()));
      if ("caches" in window) {
        const keys = await window.caches.keys();
        await Promise.all(keys.filter((key) => key.startsWith(LEGACY_CACHE_PREFIX)).map((key) => window.caches.delete(key)));
      }
    } catch {
      // An unavailable service-worker API must never block authenticated Studio.
    }
  })();

  const register = () => {
    void navigator.serviceWorker.register(APP_WORKER_URL, { scope: "/", updateViaCache: "none" }).catch(() => {
      // The app worker may be unavailable on some preview hosts; Studio works without it.
    });
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
