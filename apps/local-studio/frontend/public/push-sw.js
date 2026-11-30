/* AgentSam push worker. Push and notification clicks only: no caching and no
 * fetch interception, so it can never serve a stale shell. It is separate from
 * /sw.js, which Studio keeps retiring. */
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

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
