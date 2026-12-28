/**
 * Browser singleton wiring for the offline engine: one engine per app,
 * flushed on reconnect, on tab refocus, on service-worker Background Sync,
 * and once at startup (queued work from a previous offline session).
 */
import { isOffline, subscribeConnectivity } from "@/lib/connectivity";
import { createOfflineEngine, nextBackoffMs, type OfflineStatus } from "./engine";
import { createIndexedDbStore } from "./store";

export type { OfflineStatus };

const engine = createOfflineEngine({
  store: createIndexedDbStore(),
  fetchImpl: (url, init) => fetch(url, { credentials: "same-origin", ...init }),
});

export const offlineFetch = engine.offlineFetch;
export const subscribeOfflineStatus = engine.subscribe;
export const getOfflineStatus = engine.getStatus;
export const flushOfflineOutbox = engine.flush;

let started = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRetry() {
  if (retryTimer) return;
  const { pending, lastError } = engine.getStatus();
  if (!pending || lastError === "sign_in_required") return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void engine.flush().then(scheduleRetry);
  }, nextBackoffMs(3));
}

export function startOfflineSync() {
  if (started || typeof window === "undefined") return;
  started = true;
  const flush = () => void engine.flush().then(scheduleRetry);
  window.addEventListener("online", flush);
  // If the browser still claims to be offline but the Studio probe recovers,
  // retry the persisted outbox without waiting for a browser online event.
  let wasOffline = isOffline();
  subscribeConnectivity(() => {
    const offline = isOffline();
    if (wasOffline && !offline) flush();
    wasOffline = offline;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !isOffline()) flush();
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "agentsam:flush-outbox") flush();
    });
  }
  void engine.refreshStatus().then(() => {
    if (!isOffline()) flush();
  });
}

/** Confirmed sign-out: this device must not keep the account's cached data. */
export async function clearOfflineAccountData() {
  await engine.clearAccountData().catch(() => undefined);
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    const registration = await navigator.serviceWorker.getRegistration("/").catch(() => undefined);
    registration?.active?.postMessage({ type: "agentsam:clear-account-data" });
  }
  if (typeof caches !== "undefined") {
    const keys = await caches.keys().catch(() => [] as string[]);
    await Promise.all(
      keys.filter((k) => k.startsWith("agentsam-api-")).map((k) => caches.delete(k)),
    ).catch(() => undefined);
  }
}
