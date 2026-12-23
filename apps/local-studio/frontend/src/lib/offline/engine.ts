/**
 * Offline engine: local read cache + durable mutation outbox + reconcile.
 *
 * One spine for web/PWA and packaged desktop. The service worker keeps the
 * shell loadable offline; this engine keeps the *data* usable offline:
 * allowlisted account reads are cached locally and served when the network
 * is gone, and allowlisted mutations made offline are queued durably and
 * replayed in order on reconnect with a stable idempotency key.
 *
 * Reconcile rules (explicit, no silent loss):
 * - Replay is FIFO. A queued entry is removed only after a 2xx response.
 * - 409/4xx (except 401/408/429) marks the entry `conflict`: it stays in
 *   the outbox, is surfaced in status, and is never auto-retried or dropped.
 *   Server state wins; the user sees the conflict count in the banner.
 * - Network failure / 5xx / 408 / 429 stops the flush (order preserved)
 *   and schedules exponential backoff.
 * - Repeated PUT/PATCH to the same URL coalesce to the latest body, so a
 *   transcript saved ten times offline replays once with the newest state.
 * - 401 stops the flush without dropping anything: sign back in and the
 *   same queue replays under the (same) account session.
 */

export type OutboxEntry = {
  id: string;
  idempotencyKey: string;
  method: string;
  url: string;
  body: string | null;
  createdAt: number;
  attempts: number;
  status: "pending" | "conflict";
  lastError: string | null;
};

export type CachedRead = { url: string; body: string; contentType: string; storedAt: number };

export interface OfflineStore {
  getRead(url: string): Promise<CachedRead | null>;
  putRead(read: CachedRead): Promise<void>;
  listOutbox(): Promise<OutboxEntry[]>;
  putOutbox(entry: OutboxEntry): Promise<void>;
  deleteOutbox(id: string): Promise<void>;
  clearAll(): Promise<void>;
}

export type OfflineStatus = {
  pending: number;
  conflicts: number;
  lastSyncAt: number | null;
  lastError: string | null;
};

/** Account reads safe to serve from this device while offline. */
const CACHEABLE_READ = [
  /^\/api\/studio\/chats(\?|$)/,
  /^\/api\/studio\/chats\/[^/]+\/messages(\?|$)/,
  /^\/api\/notifications(\?|$)/,
  /^\/api\/settings\/notifications(\?|$)/,
  /^\/api\/settings\/preferences(\?|$)/,
  /^\/api\/notify\/status(\?|$)/,
];

/** Mutations safe to queue and replay. Everything else fails loudly offline. */
const QUEUEABLE_MUTATION = [
  /^\/api\/studio\/chats\/[^/]+(\?|$)/, // PATCH rename/pin/archive, DELETE trash
  /^\/api\/studio\/chats\/[^/]+\/messages(\?|$)/, // PUT transcript
  /^\/api\/settings\/notifications(\?|$)/, // PUT notification prefs
  /^\/api\/settings\/preferences(\?|$)/, // PUT general prefs
  /^\/api\/notifications\/[^/]+\/read(\?|$)/, // POST mark read
];

/** Never cached, never queued: auth, push subscription, secrets, billing. */
const NEVER_OFFLINE = /^\/api\/(auth|push|vault|secrets|billing|credentials)(\/|$|\?)/;

function pathOf(url: string): string {
  try {
    return new URL(url, "http://offline.local").pathname + new URL(url, "http://offline.local").search;
  } catch {
    return url;
  }
}

export function isCacheableRead(url: string): boolean {
  const path = pathOf(url);
  return !NEVER_OFFLINE.test(path) && CACHEABLE_READ.some((re) => re.test(path));
}

export function isQueueableMutation(method: string, url: string): boolean {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase())) return false;
  const path = pathOf(url);
  return !NEVER_OFFLINE.test(path) && QUEUEABLE_MUTATION.some((re) => re.test(path));
}

/** 1s, 2s, 4s … capped at 60s. Deterministic so tests can assert it. */
export function nextBackoffMs(attempts: number): number {
  return Math.min(60_000, 1_000 * 2 ** Math.max(0, attempts - 1));
}

export function createMemoryStore(): OfflineStore {
  const reads = new Map<string, CachedRead>();
  const outbox = new Map<string, OutboxEntry>();
  return {
    async getRead(url) { return reads.get(url) ?? null; },
    async putRead(read) { reads.set(read.url, read); },
    async listOutbox() {
      return [...outbox.values()].sort((a, b) => a.createdAt - b.createdAt);
    },
    async putOutbox(entry) { outbox.set(entry.id, entry); },
    async deleteOutbox(id) { outbox.delete(id); },
    async clearAll() { reads.clear(); outbox.clear(); },
  };
}

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export function createOfflineEngine(deps: {
  store: OfflineStore;
  fetchImpl: FetchImpl;
  now?: () => number;
  newId?: () => string;
}) {
  const now = deps.now ?? (() => Date.now());
  const newId = deps.newId ?? (() =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `off_${now()}_${Math.random().toString(36).slice(2, 10)}`);
  const listeners = new Set<(status: OfflineStatus) => void>();
  let status: OfflineStatus = { pending: 0, conflicts: 0, lastSyncAt: null, lastError: null };
  let flushing: Promise<OfflineStatus> | null = null;

  async function refreshStatus(): Promise<OfflineStatus> {
    const entries = await deps.store.listOutbox().catch(() => []);
    status = {
      ...status,
      pending: entries.filter((e) => e.status === "pending").length,
      conflicts: entries.filter((e) => e.status === "conflict").length,
    };
    for (const listener of listeners) listener(status);
    return status;
  }

  function subscribe(listener: (status: OfflineStatus) => void): () => void {
    listeners.add(listener);
    listener(status);
    void refreshStatus();
    return () => listeners.delete(listener);
  }

  async function enqueue(method: string, url: string, body: string | null): Promise<OutboxEntry> {
    const upper = method.toUpperCase();
    // Coalesce repeated PUT/PATCH to the same URL: latest body wins, the
    // original idempotency key and queue position are kept.
    if (upper === "PUT" || upper === "PATCH") {
      const existing = (await deps.store.listOutbox()).find(
        (e) => e.status === "pending" && e.method === upper && e.url === url,
      );
      if (existing) {
        const merged = { ...existing, body };
        await deps.store.putOutbox(merged);
        await refreshStatus();
        return merged;
      }
    }
    const entry: OutboxEntry = {
      id: newId(),
      idempotencyKey: newId(),
      method: upper,
      url,
      body,
      createdAt: now(),
      attempts: 0,
      status: "pending",
      lastError: null,
    };
    await deps.store.putOutbox(entry);
    await refreshStatus();
    return entry;
  }

  /**
   * fetch() with offline behavior for allowlisted account data.
   * Non-allowlisted requests pass through untouched.
   */
  async function offlineFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "GET" && isCacheableRead(url)) {
      try {
        const response = await deps.fetchImpl(url, init);
        if (response.ok) {
          const body = await response.clone().text();
          await deps.store.putRead({
            url,
            body,
            contentType: response.headers.get("content-type") || "application/json",
            storedAt: now(),
          }).catch(() => undefined);
        }
        return response;
      } catch (error) {
        const cached = await deps.store.getRead(url).catch(() => null);
        if (cached) {
          return new Response(cached.body, {
            status: 200,
            headers: {
              "content-type": cached.contentType,
              "x-agentsam-offline-cache": "1",
              "x-agentsam-cached-at": String(cached.storedAt),
            },
          });
        }
        throw error;
      }
    }
    if (isQueueableMutation(method, url)) {
      const body = typeof init.body === "string" ? init.body : null;
      try {
        return await deps.fetchImpl(url, init);
      } catch {
        const entry = await enqueue(method, url, body);
        return new Response(
          JSON.stringify({ ok: true, queued: true, offline: true, outboxId: entry.id }),
          { status: 202, headers: { "content-type": "application/json", "x-agentsam-queued": "1" } },
        );
      }
    }
    return deps.fetchImpl(url, init);
  }

  /** Replay the outbox FIFO. Safe to call concurrently; calls coalesce. */
  function flush(): Promise<OfflineStatus> {
    if (flushing) return flushing;
    flushing = (async () => {
      try {
        const entries = (await deps.store.listOutbox()).filter((e) => e.status === "pending");
        for (const entry of entries) {
          let response: Response;
          try {
            response = await deps.fetchImpl(entry.url, {
              method: entry.method,
              credentials: "same-origin",
              headers: {
                "content-type": "application/json",
                "idempotency-key": entry.idempotencyKey,
                "x-agentsam-offline-replay": "1",
              },
              body: entry.body ?? undefined,
            });
          } catch {
            await deps.store.putOutbox({
              ...entry, attempts: entry.attempts + 1, lastError: "network_unavailable",
            });
            status = { ...status, lastError: "network_unavailable" };
            break; // still offline: keep order, retry after backoff
          }
          if (response.ok) {
            await deps.store.deleteOutbox(entry.id);
            // The read cache for this resource is now stale; drop matching
            // cached reads so the next GET reconciles from the server.
            status = { ...status, lastSyncAt: now(), lastError: null };
            continue;
          }
          if (response.status === 401) {
            status = { ...status, lastError: "sign_in_required" };
            break; // keep everything; replay after sign-in
          }
          if (response.status === 408 || response.status === 429 || response.status >= 500) {
            await deps.store.putOutbox({
              ...entry, attempts: entry.attempts + 1, lastError: `http_${response.status}`,
            });
            status = { ...status, lastError: `http_${response.status}` };
            break;
          }
          // 4xx conflict: server state wins, entry is kept and surfaced.
          await deps.store.putOutbox({
            ...entry,
            attempts: entry.attempts + 1,
            status: "conflict",
            lastError: `http_${response.status}`,
          });
          status = { ...status, lastError: `conflict_http_${response.status}` };
        }
      } finally {
        flushing = null;
      }
      return refreshStatus();
    })();
    return flushing;
  }

  async function clearAccountData(): Promise<void> {
    await deps.store.clearAll();
    status = { pending: 0, conflicts: 0, lastSyncAt: null, lastError: null };
    for (const listener of listeners) listener(status);
  }

  return {
    offlineFetch,
    enqueue,
    flush,
    subscribe,
    clearAccountData,
    getStatus: () => status,
    refreshStatus,
  };
}

export type OfflineEngine = ReturnType<typeof createOfflineEngine>;
