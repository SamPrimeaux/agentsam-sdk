/* AgentSam app worker: push delivery, notification clicks, and a network-only
 * navigation handler. There is deliberately no cache storage here: documents
 * and authenticated APIs stay network-authoritative so a deployment can never
 * strand users on a stale shell, and no authenticated bytes are ever stored.
 * The fetch listener exists so the installed PWA keeps a live worker with a
 * fetch handler (an installability requirement) and so failed navigations get
 * a static offline recovery page instead of a blank browser error. It is
 * separate from /sw.js, which Studio keeps retiring. */
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function offlineRecoveryResponse() {
  const html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<meta name=\"theme-color\" content=\"#15171e\">" +
    "<title>AgentSam is offline</title></head><body style=\"margin:0;min-height:100vh;display:grid;" +
    "place-items:center;background:#15171e;color:#e8eaf0;font-family:system-ui,sans-serif\">" +
    "<main style=\"text-align:center;padding:24px;max-width:26rem\">" +
    "<h1 style=\"font-size:1.25rem;margin:0 0 8px\">You are offline</h1>" +
    "<p style=\"opacity:.75;margin:0 0 16px\">AgentSam needs a connection to load your workspace. " +
    "Nothing was cached, so just retry when you are back online.</p>" +
    "<button type=\"button\" onclick=\"location.reload()\" style=\"padding:10px 20px;border-radius:8px;" +
    "border:0;background:#8B5CF6;color:#fff;font-size:1rem\">Retry</button>" +
    "</main></body></html>";
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

self.addEventListener("fetch", (event) => {
  // Navigations only, network only: subresource and API traffic passes through
  // untouched, and no request is ever served from (or written to) a cache.
  if (event.request.method !== "GET" || event.request.mode !== "navigate") return;
  event.respondWith((async () => {
    try {
      return await fetch(event.request);
    } catch {
      return offlineRecoveryResponse();
    }
  })());
});

self.addEventListener("push", (event) => {
  let message = {};
  try { message = event.data ? event.data.json() : {}; } catch { message = { body: event.data ? event.data.text() : "" }; }
  const title = String(message.title || "Agent Sam").slice(0, 120);
  event.waitUntil(self.registration.showNotification(title, {
    body: String(message.body || "").slice(0, 400),
    data: { url: typeof message.url === "string" ? message.url : "/" },
    tag: message.tag || undefined,
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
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
