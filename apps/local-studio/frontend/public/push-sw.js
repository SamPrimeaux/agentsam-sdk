/* AgentSam app worker: offline shell + push delivery + notification clicks.
 *
 * Offline contract (web/PWA; packaged desktop uses its bundled frontend and
 * the same IndexedDB outbox, since service workers do not run there):
 * - Navigations: network-first, falling back to the last cached shell for
 *   that URL (then "/"), so a reload offline opens the real app — chats,
 *   queued sends and cached account data included — not a dead-end page.
 * - Same-origin static assets (hashed JS/CSS/fonts/images): stale-while-
 *   revalidate. Hashed names make staleness safe; a new deployment's shell
 *   references new names, which are fetched and cached on first online load.
 * - Allowlisted account reads: network-first, cached copy served offline
 *   with an x-agentsam-offline-cache header so the UI can tell the truth.
 * - Auth, push subscription, vault/secrets and billing traffic is never
 *   cached and never intercepted. Non-GET requests pass through untouched;
 *   offline mutation queueing lives in the page (IndexedDB outbox), and
 *   Background Sync asks open clients to replay it.
 * - Caches are versioned; activation deletes every older agentsam-* cache.
 *   Sign-out posts agentsam:clear-account-data, which drops the API cache.
 */
const VERSION = "v2";
const SHELL_CACHE = `agentsam-shell-${VERSION}`;
const ASSET_CACHE = `agentsam-assets-${VERSION}`;
const API_CACHE = `agentsam-api-${VERSION}`;
const CURRENT_CACHES = [SHELL_CACHE, ASSET_CACHE, API_CACHE];

const CACHEABLE_API = [
  /^\/api\/studio\/chats(\?|$)/,
  /^\/api\/studio\/chats\/[^/]+\/messages(\?|$)/,
  /^\/api\/notifications(\?|$)/,
  /^\/api\/settings\/notifications(\?|$)/,
  /^\/api\/settings\/preferences(\?|$)/,
  /^\/api\/notify\/status(\?|$)/,
];
const NEVER_CACHE = /^\/api\/(auth|push|vault|secrets|billing|credentials)(\/|$|\?)/;
const ASSET_DESTINATIONS = new Set(["script", "style", "font", "image", "worker"]);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(ASSET_CACHE);
    // PWA chrome must exist offline for install + launch.
    await cache.addAll([
      "/__agentsam/pwa/manifest.webmanifest",
      "/__agentsam/pwa/icon-192.png",
      "/__agentsam/pwa/icon-512.png",
    ]).catch(() => undefined);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith("agentsam-") && !CURRENT_CACHES.includes(key))
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function cacheableResponse(response) {
  return response && response.status === 200 && !response.headers.get("set-cookie");
}

async function networkFirst(request, cacheName, fallbackUrls = []) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (cacheableResponse(response)) {
      await cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: false });
    if (cached) return withOfflineHeader(cached);
    for (const url of fallbackUrls) {
      const fallback = await cache.match(url);
      if (fallback) return withOfflineHeader(fallback);
    }
    throw error;
  }
}

async function withOfflineHeader(response) {
  const headers = new Headers(response.headers);
  headers.set("x-agentsam-offline-cache", "1");
  return new Response(await response.clone().arrayBuffer(), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request).then(async (response) => {
    if (cacheableResponse(response)) {
      await cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  });
  if (cached) {
    event.waitUntil(network.catch(() => undefined));
    return cached;
  }
  return network;
}

function offlineRecoveryResponse() {
  const html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<meta name=\"theme-color\" content=\"#15171e\">" +
    "<title>AgentSam is offline</title></head><body style=\"margin:0;min-height:100vh;display:grid;" +
    "place-items:center;background:#15171e;color:#e8eaf0;font-family:system-ui,sans-serif\">" +
    "<main style=\"text-align:center;padding:24px;max-width:26rem\">" +
    "<h1 style=\"font-size:1.25rem;margin:0 0 8px\">You are offline</h1>" +
    "<p style=\"opacity:.75;margin:0 0 16px\">AgentSam has not been loaded on this device yet, " +
    "so there is no local copy to open. Connect once and it will work offline after that.</p>" +
    "<button type=\"button\" onclick=\"location.reload()\" style=\"padding:10px 20px;border-radius:8px;" +
    "border:0;background:#8B5CF6;color:#fff;font-size:1rem\">Retry</button>" +
    "</main></body></html>";
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE.test(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      networkFirst(request, SHELL_CACHE, ["/"]).catch(() => offlineRecoveryResponse()),
    );
    return;
  }
  if (CACHEABLE_API.some((re) => re.test(url.pathname + url.search))) {
    event.respondWith(networkFirst(request, API_CACHE));
    return;
  }
  if (ASSET_DESTINATIONS.has(request.destination) || url.pathname.startsWith("/__agentsam/pwa/")) {
    event.respondWith(staleWhileRevalidate(request, event));
  }
  // Everything else: untouched, network-authoritative.
});

self.addEventListener("message", (event) => {
  const type = event.data?.type;
  if (type === "agentsam:skip-waiting") {
    void self.skipWaiting();
  } else if (type === "agentsam:clear-account-data") {
    event.waitUntil(caches.delete(API_CACHE));
  } else if (type === "agentsam:cache-shell") {
    // The page knows exactly which hashed assets this shell loaded; cache
    // them (plus the document) so the next offline launch is complete.
    const urls = Array.isArray(event.data.urls) ? event.data.urls.slice(0, 200) : [];
    event.waitUntil((async () => {
      const assets = await caches.open(ASSET_CACHE);
      const shell = await caches.open(SHELL_CACHE);
      await Promise.all(urls.map(async (raw) => {
        try {
          const url = new URL(raw, self.location.origin);
          if (url.origin !== self.location.origin || NEVER_CACHE.test(url.pathname)) return;
          const response = await fetch(url.href, { credentials: "same-origin" });
          if (!cacheableResponse(response)) return;
          const target = url.pathname.startsWith("/api/") ? null
            : /\.[a-z0-9]+$/i.test(url.pathname) ? assets : shell;
          if (target) await target.put(url.href, response.clone());
        } catch { /* one missing asset must not fail the rest */ }
      }));
    })());
  }
});

// Background Sync: the outbox lives in page IndexedDB, so ask open clients
// to replay it. With no client open, the queue replays on next launch.
self.addEventListener("sync", (event) => {
  if (event.tag !== "agentsam-outbox") return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) client.postMessage({ type: "agentsam:flush-outbox" });
  })());
});

const NOTIFICATION_ICON = "/__agentsam/pwa/icon-192.png";

// The app-icon badge mirrors what is actually waiting: the number of
// notifications still on screen. Counting them here (not trusting a server
// number) means dismissing one anywhere can never leave a stale badge.
async function syncAppBadge() {
  try {
    const open = await self.registration.getNotifications();
    if (open.length > 0) await self.navigator?.setAppBadge?.(open.length);
    else await self.navigator?.clearAppBadge?.();
  } catch { /* badges are best effort */ }
}

self.addEventListener("push", (event) => {
  let message = {};
  try { message = event.data ? event.data.json() : {}; } catch { message = { body: event.data ? event.data.text() : "" }; }
  const title = String(message.title || "Agent Sam").slice(0, 120);
  const tag = typeof message.tag === "string" && message.tag ? message.tag.slice(0, 100) : undefined;
  const resolved = message.resolved === true;
  event.waitUntil((async () => {
    // Every push must show a notification (browsers revoke subscriptions that
    // push silently), so "resolved" replaces the pending one in place, quietly,
    // then lets it go instead of using an invisible push.
    await self.registration.showNotification(title, {
      body: String(message.body || "").slice(0, 400),
      data: { url: typeof message.url === "string" ? message.url : "/", tag },
      tag,
      renotify: Boolean(tag) && !resolved,
      silent: resolved,
      requireInteraction: message.sticky === true && !resolved,
      icon: NOTIFICATION_ICON,
      badge: NOTIFICATION_ICON,
    });
    if (resolved && tag) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      for (const n of await self.registration.getNotifications({ tag })) n.close();
    }
    await syncAppBadge();
  })());
});

self.addEventListener("notificationclose", (event) => {
  event.waitUntil(syncAppBadge());
});

// Subscription rotated/expired by the push service: tell open clients to
// re-subscribe through the normal Settings path instead of silently dying.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) client.postMessage({ type: "agentsam:push-subscription-changed" });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(syncAppBadge());
  // Same-origin only: a push payload can never send the user to another site.
  let target = new URL("/", self.location.origin);
  try {
    const candidate = new URL(event.notification.data?.url || "/", self.location.origin);
    if (candidate.origin === self.location.origin) target = candidate;
  } catch { /* keep default */ }
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin && "focus" in client) {
        await client.focus();
        if ("navigate" in client) await client.navigate(target.href).catch(() => {});
        return;
      }
    }
    await self.clients.openWindow(target.href);
  })());
});
