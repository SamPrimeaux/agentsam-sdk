/**
 * Durable on-device store for the offline engine (IndexedDB).
 *
 * This is the desktop offline path too: the packaged Tauri app loads a
 * bundled frontend where service workers do not run, but IndexedDB does.
 * Falls back to memory when IndexedDB is unavailable (private mode, SSR)
 * so callers never need a second code path — durability is simply absent
 * and status still tells the truth about what is queued.
 */
import { createMemoryStore, type CachedRead, type OfflineStore, type OutboxEntry } from "./engine";

const DB_NAME = "agentsam-offline";
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("reads")) db.createObjectStore("reads", { keyPath: "url" });
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function tx<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = run(db.transaction(store, mode).objectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function createIndexedDbStore(): OfflineStore {
  if (typeof indexedDB === "undefined") return createMemoryStore();
  let dbPromise: Promise<IDBDatabase> | null = null;
  const db = () => (dbPromise ??= openDb());
  const fallback = createMemoryStore();
  const guard = async <T>(run: (database: IDBDatabase) => Promise<T>, memory: () => Promise<T>): Promise<T> => {
    try {
      return await run(await db());
    } catch {
      return memory();
    }
  };
  return {
    getRead: (url) => guard(
      async (d) => (await tx<CachedRead | undefined>(d, "reads", "readonly", (s) => s.get(url))) ?? null,
      () => fallback.getRead(url),
    ),
    putRead: (read) => guard(
      async (d) => { await tx(d, "reads", "readwrite", (s) => s.put(read)); },
      () => fallback.putRead(read),
    ),
    listOutbox: () => guard(
      async (d) => {
        const rows = await tx<OutboxEntry[]>(d, "outbox", "readonly", (s) => s.getAll());
        return rows.sort((a, b) => a.createdAt - b.createdAt);
      },
      () => fallback.listOutbox(),
    ),
    putOutbox: (entry) => guard(
      async (d) => { await tx(d, "outbox", "readwrite", (s) => s.put(entry)); },
      () => fallback.putOutbox(entry),
    ),
    deleteOutbox: (id) => guard(
      async (d) => { await tx(d, "outbox", "readwrite", (s) => s.delete(id)); },
      () => fallback.deleteOutbox(id),
    ),
    clearAll: () => guard(
      async (d) => {
        await tx(d, "reads", "readwrite", (s) => s.clear());
        await tx(d, "outbox", "readwrite", (s) => s.clear());
        await fallback.clearAll();
      },
      () => fallback.clearAll(),
    ),
  };
}
