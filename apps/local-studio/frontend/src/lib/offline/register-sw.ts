/**
 * Offline shell registration.
 *
 * The app worker (/push-sw.js) makes Studio loadable and usable offline:
 * network-first navigations with cached-shell fallback, stale-while-
 * revalidate hashed assets, network-first allowlisted account reads, push
 * delivery and click routing. After registration we hand the worker the
 * exact asset URLs this shell loaded so the first offline launch is
 * complete, and register Background Sync so queued offline mutations get
 * a replay attempt on reconnect even if the tab was backgrounded.
 *
 * Packaged desktop loads a bundled frontend where service workers do not
 * run; there the IndexedDB outbox/read cache (lib/offline/sync) is the
 * offline path and this registration simply no-ops.
 */
const LEGACY_CACHE_PREFIX = "agentsam-work-shell-";

/** App worker: offline shell + push + click routing + background sync. */
export const APP_WORKER_URL = "/push-sw.js";

function shellAssetUrls(): string[] {
  const urls = new Set<string>([window.location.href, "/"]);
  try {
    for (const entry of performance.getEntriesByType("resource")) {
      const url = new URL(entry.name);
      if (url.origin !== window.location.origin) continue;
      if (/\.(?:js|mjs|css|woff2?|png|jpe?g|svg|webp|ico)$/i.test(url.pathname)) {
        urls.add(url.href);
      }
    }
  } catch {
    // Performance entries are best-effort; runtime caching covers the rest.
  }
  return [...urls].slice(0, 200);
}

export function registerOfflineShell() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

  // Retire the pre-release legacy shell (/sw.js) and its caches once.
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
    void (async () => {
      try {
        const registration = await navigator.serviceWorker.register(APP_WORKER_URL, {
          scope: "/",
          updateViaCache: "none",
        });
        const ready = await navigator.serviceWorker.ready;
        (ready.active ?? registration.active)?.postMessage({
          type: "agentsam:cache-shell",
          urls: shellAssetUrls(),
        });
        const syncManager = (registration as { sync?: { register(tag: string): Promise<void> } }).sync;
        await syncManager?.register("agentsam-outbox").catch(() => undefined);
      } catch {
        // The app worker may be unavailable on some preview hosts; Studio
        // still works online and via the IndexedDB outbox.
      }
    })();
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
