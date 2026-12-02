import { parseCoProProject, serializeCoProProject } from "@inneranimalmedia/copro-project";

function clone(value) {
  return structuredClone(value);
}

export class MemoryProjectStore {
  #projects = new Map();
  #recentId = null;

  async save(project) {
    const parsed = parseCoProProject(project);
    this.#projects.set(parsed.id, clone(parsed));
    this.#recentId = parsed.id;
    return clone(parsed);
  }

  async load(id) {
    const project = this.#projects.get(id);
    return project ? clone(project) : null;
  }

  async loadRecent() {
    return this.#recentId ? this.load(this.#recentId) : null;
  }

  async list() {
    return [...this.#projects.values()].map(clone);
  }

  async remove(id) {
    const removed = this.#projects.delete(id);
    if (this.#recentId === id) this.#recentId = null;
    return removed;
  }
}

export class BrowserLocalStorageProjectStore {
  constructor({ storage, prefix = "copro.project.v1:" } = {}) {
    let resolvedStorage = storage;
    if (resolvedStorage === undefined) {
      try { resolvedStorage = globalThis.localStorage; } catch { resolvedStorage = null; }
    }
    this.storage = resolvedStorage;
    this.prefix = prefix;
    if (!this.storage) throw new Error("copro_storage_local_unavailable");
  }

  key(id) {
    return this.prefix + id;
  }

  async save(project) {
    const serialized = serializeCoProProject(project);
    this.storage.setItem(this.key(project.id), serialized);
    this.storage.setItem(this.prefix + "__recent__", project.id);
    return parseCoProProject(serialized);
  }

  async load(id) {
    const value = this.storage.getItem(this.key(id));
    return value ? parseCoProProject(value) : null;
  }

  async loadRecent() {
    const id = this.storage.getItem(this.prefix + "__recent__");
    return id ? this.load(id) : null;
  }

  async list() {
    const projects = [];
    for (let index = 0; index < this.storage.length; index += 1) {
      const key = this.storage.key(index);
      if (!key || !key.startsWith(this.prefix) || key.endsWith("__recent__")) continue;
      const value = this.storage.getItem(key);
      if (value) projects.push(parseCoProProject(value));
    }
    return projects;
  }

  async remove(id) {
    this.storage.removeItem(this.key(id));
    if (this.storage.getItem(this.prefix + "__recent__") === id)
      this.storage.removeItem(this.prefix + "__recent__");
  }
}



/** Mirrors project saves across durable local adapters and reads the newest available copy. */
function projectTimestamp(project) {
  const timestamp = Date.parse(project?.updatedAt || project?.createdAt || "");
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function newestProject(current, candidate) {
  if (!current) return candidate;
  if (!candidate) return current;
  return projectTimestamp(candidate) >= projectTimestamp(current) ? candidate : current;
}

export class FallbackProjectStore {
  constructor(stores = []) {
    this.stores = stores.filter(Boolean);
    if (!this.stores.length) throw new Error("copro_project_storage_unavailable");
  }

  async save(project) {
    const results = await Promise.allSettled(this.stores.map(store => store.save(project)));
    const saved = results.find(result => result.status === "fulfilled");
    if (!saved) throw results.at(-1).reason;
    return saved.value;
  }

  async load(id) {
    const results = await Promise.allSettled(this.stores.map(store => store.load(id)));
    const errors = results.filter(result => result.status === "rejected");
    const projects = results.filter(result => result.status === "fulfilled").map(result => result.value).filter(Boolean);
    if (!projects.length && errors.length) throw errors.at(-1).reason;
    return projects.reduce(newestProject, null);
  }

  async loadRecent() {
    const results = await Promise.allSettled(this.stores.map(store => store.loadRecent?.()));
    const errors = results.filter(result => result.status === "rejected");
    const projects = results.filter(result => result.status === "fulfilled").map(result => result.value).filter(Boolean);
    if (!projects.length && errors.length) throw errors.at(-1).reason;
    return projects.reduce(newestProject, null);
  }

  async list() {
    const errors = [];
    const merged = new Map();
    for (const store of this.stores) {
      try {
        for (const project of await store.list()) merged.set(project.id, newestProject(merged.get(project.id), project));
      }
      catch (error) { errors.push(error); }
    }
    if (errors.length && !merged.size) throw errors.at(-1);
    return [...merged.values()];
  }

  async remove(id) {
    const results = await Promise.allSettled(this.stores.map(store => store.remove(id)));
    if (results.every(result => result.status === "rejected")) throw results.at(-1).reason;
  }
}


function remoteSyncError(error) {
  const wrapped = new Error("copro_remote_sync_failed_local_copy_saved");
  wrapped.code = "copro_remote_sync_failed_local_copy_saved";
  wrapped.cause = error;
  wrapped.reason = String(error?.code || error?.message || "remote_storage_unavailable");
  return wrapped;
}

class RemoteCoProStoreBase {
  constructor({ baseUrl = "/api/admin/moviemode/storage", fetchImpl = globalThis.fetch } = {}) {
    if (typeof fetchImpl !== "function") throw new Error("copro_remote_fetch_unavailable");
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.fetchImpl = fetchImpl;
  }

  async request(path, init = {}) {
    const response = await this.fetchImpl(this.baseUrl + path, {
      credentials: "same-origin",
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.headers || {}),
      },
    });
    if (!response.ok) {
      const body = await response.clone().json().catch(() => ({}));
      const error = new Error(body.error || "copro_remote_storage_http_" + response.status);
      error.code = body.error || "copro_remote_storage_http_" + response.status;
      error.status = response.status;
      error.storage = body.storage;
      throw error;
    }
    return response;
  }

  pathFor(id, collection) {
    return "/" + collection + "/" + encodeURIComponent(id);
  }
}

export class RemoteCoProProjectStore extends RemoteCoProStoreBase {
  async save(project) {
    const parsed = parseCoProProject(project);
    const response = await this.request(this.pathFor(parsed.id, "projects"), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: serializeCoProProject(parsed),
    });
    const result = await response.json();
    return parseCoProProject(result.project);
  }

  async load(id) {
    let response;
    try { response = await this.request(this.pathFor(id, "projects")); }
    catch (error) { if (error.status === 404) return null; throw error; }
    const result = await response.json();
    return result.project ? parseCoProProject(result.project) : null;
  }

  async list() {
    const response = await this.request("/projects");
    const result = await response.json();
    return (result.projects || []).map(parseCoProProject);
  }

  async loadRecent() {
    const projects = await this.list();
    projects.sort((a, b) => String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || "")));
    return projects[0] ?? null;
  }

  async remove(id) {
    try { await this.request(this.pathFor(id, "projects"), { method: "DELETE" }); }
    catch (error) { if (error.status !== 404) throw error; }
  }
}

export class RemoteCoProMediaStore extends RemoteCoProStoreBase {
  async put(item) {
    if (!item?.file || typeof item.id !== "string") throw new Error("copro_media_invalid_source");
    const form = new FormData();
    form.set("id", item.id);
    form.set("name", item.name || item.file.name || item.id);
    form.set("kind", item.kind || "video");
    const { file, cloudSyncPending, cloudSyncedAt, cloudSyncBlockedReason, ...metadata } = item;
    form.set("metadata", JSON.stringify(metadata));
    form.set("file", file, item.name || file.name || "media.bin");
    const response = await this.request("/media", { method: "POST", body: form });
    const result = await response.json();
    return { ...result.item, file };
  }

  async get(id) {
    let metadataResponse;
    try { metadataResponse = await this.request(this.pathFor(id, "media") + "?metadata=1"); }
    catch (error) { if (error.status === 404) return null; throw error; }
    const metadataResult = await metadataResponse.json();
    const response = await this.request(this.pathFor(id, "media"), { headers: { Accept: "*/*" } });
    return { ...metadataResult.item, file: await response.blob() };
  }

  async list() {
    const response = await this.request("/media");
    const result = await response.json();
    return result.items || [];
  }

  async save(id, file) {
    const kind = file.type?.startsWith("audio/") ? "audio" : file.type?.startsWith("image/") ? "image" : "video";
    const item = await this.put({ id, name: file.name || id, kind, file });
    return { id: item.id, name: item.name, size: item.size };
  }

  async load(id) {
    const record = await this.get(id);
    return record ? { id: record.id, file: record.file, name: record.name, type: record.type, size: record.size, lastModified: record.lastModified } : null;
  }

  async loadMany(ids) {
    const results = await Promise.allSettled([...new Set(ids)].map(id => this.load(id)));
    const failed = results.filter(result => result.status === "rejected");
    if (failed.length && failed.length === results.length) throw failed.at(-1).reason;
    return results.filter(result => result.status === "fulfilled").map(result => result.value).filter(Boolean);
  }

  async remove(id) {
    try { await this.request(this.pathFor(id, "media"), { method: "DELETE" }); }
    catch (error) { if (error.status !== 404) throw error; }
  }
}

/** Local-first mirror: every cloud-backed save is retained on the user's device first. */
export class MirrorProjectStore {
  constructor({ local, remote, onRemoteError = null, onRemoteSuccess = null } = {}) {
    if (!local || !remote) throw new Error("copro_project_mirror_stores_required");
    this.local = local;
    this.remote = remote;
    this.onRemoteError = onRemoteError;
    this.onRemoteSuccess = onRemoteSuccess;
  }

  async save(project) {
    let localProject = null;
    let localError = null;
    try { localProject = await this.local.save(project); } catch (error) { localError = error; }
    try {
      const remoteProject = await this.remote.save(localProject || project);
      this.onRemoteSuccess?.();
      return localProject || remoteProject;
    } catch (error) {
      this.onRemoteError?.(error);
      if (localProject) throw remoteSyncError(error);
      throw localError || error;
    }
  }

  async load(id) {
    const [localResult, remoteResult] = await Promise.allSettled([this.local.load(id), this.remote.load(id)]);
    if (remoteResult.status === "rejected") this.onRemoteError?.(remoteResult.reason);
    const localProject = localResult.status === "fulfilled" ? localResult.value : null;
    const remoteProject = remoteResult.status === "fulfilled" ? remoteResult.value : null;
    const selected = newestProject(localProject, remoteProject);
    if (!selected && localResult.status === "rejected" && remoteResult.status === "rejected") throw remoteResult.reason;
    if (selected === remoteProject && remoteProject) {
      this.onRemoteSuccess?.();
      await this.local.save(remoteProject).catch(() => {});
    } else if (selected === localProject && localProject && remoteResult.status === "fulfilled" &&
      projectTimestamp(localProject) > projectTimestamp(remoteProject)) {
      try { await this.remote.save(localProject); this.onRemoteSuccess?.(); }
      catch (error) { this.onRemoteError?.(error); }
    }
    return selected;
  }

  async loadRecent() {
    const [localResult, remoteResult] = await Promise.allSettled([this.local.loadRecent(), this.remote.loadRecent()]);
    if (remoteResult.status === "rejected") this.onRemoteError?.(remoteResult.reason);
    const localProject = localResult.status === "fulfilled" ? localResult.value : null;
    const remoteProject = remoteResult.status === "fulfilled" ? remoteResult.value : null;
    const selected = newestProject(localProject, remoteProject);
    if (!selected && localResult.status === "rejected" && remoteResult.status === "rejected") throw remoteResult.reason;
    if (selected === remoteProject && remoteProject) {
      this.onRemoteSuccess?.();
      await this.local.save(remoteProject).catch(() => {});
    } else if (selected === localProject && localProject && remoteResult.status === "fulfilled" &&
      projectTimestamp(localProject) > projectTimestamp(remoteProject)) {
      try { await this.remote.save(localProject); this.onRemoteSuccess?.(); }
      catch (error) { this.onRemoteError?.(error); }
    }
    return selected;
  }

  async list() {
    const [localResult, remoteResult] = await Promise.allSettled([this.local.list(), this.remote.list()]);
    if (remoteResult.status === "rejected") this.onRemoteError?.(remoteResult.reason);
    else this.onRemoteSuccess?.();
    if (localResult.status === "rejected" && remoteResult.status === "rejected") throw remoteResult.reason;
    const merged = new Map();
    if (localResult.status === "fulfilled") for (const project of localResult.value) merged.set(project.id, newestProject(merged.get(project.id), project));
    if (remoteResult.status === "fulfilled") for (const project of remoteResult.value) merged.set(project.id, newestProject(merged.get(project.id), project));
    return [...merged.values()];
  }

  async remove(id) {
    let localError = null;
    try { await this.local.remove(id); } catch (error) { localError = error; }
    try { await this.remote.remove(id); }
    catch (error) { this.onRemoteError?.(error); if (!localError) throw remoteSyncError(error); throw localError; }
    if (localError) throw localError;
  }
}

export class MirrorMediaStore {
  constructor({ local, remote, onRemoteError = null, onRemoteSuccess = null } = {}) {
    if (!local || !remote) throw new Error("copro_media_mirror_stores_required");
    this.local = local;
    this.remote = remote;
    this.onRemoteError = onRemoteError;
    this.onRemoteSuccess = onRemoteSuccess;
  }

  async put(item) {
    let localItem = null;
    let localError = null;
    const pendingItem = { ...item, cloudSyncPending: true, cloudSyncBlockedReason: null };
    try { localItem = await this.local.put(pendingItem); } catch (error) { localError = error; }
    try {
      const remoteItem = await this.remote.put(item);
      this.onRemoteSuccess?.();
      if (localItem) {
        const synced = { ...pendingItem, cloudSyncPending: false, cloudSyncedAt: new Date().toISOString(), cloudSyncBlockedReason: null };
        return await this.local.put(synced).catch(() => localItem);
      }
      return remoteItem;
    } catch (error) {
      this.onRemoteError?.(error);
      if (localItem) {
        const reason = String(error?.code || error?.message || "");
        await this.local.put({
          ...pendingItem,
          cloudSyncPending: true,
          cloudSyncBlockedReason: reason === "moviemode_remote_media_too_large" ? reason : null,
        }).catch(() => {});
        throw remoteSyncError(error);
      }
      throw localError || error;
    }
  }

  async get(id) {
    const localItem = await this.local.get(id).catch(() => null);
    if (localItem) return localItem;
    try {
      const remoteItem = await this.remote.get(id);
      if (remoteItem) this.onRemoteSuccess?.();
      if (remoteItem) await this.local.put(remoteItem).catch(() => {});
      return remoteItem;
    } catch (error) { this.onRemoteError?.(error); throw error; }
  }

  async list() {
    const [localResult, remoteResult] = await Promise.allSettled([this.local.list(), this.remote.list()]);
    if (remoteResult.status === "rejected") this.onRemoteError?.(remoteResult.reason);
    if (localResult.status === "rejected" && remoteResult.status === "rejected") throw remoteResult.reason;
    const localItems = localResult.status === "fulfilled" ? localResult.value : [];
    const remoteItems = remoteResult.status === "fulfilled" ? remoteResult.value : [];
    const blockedItem = localItems.find(item => item.cloudSyncBlockedReason);
    if (blockedItem) {
      const blockedError = new Error(blockedItem.cloudSyncBlockedReason);
      blockedError.code = blockedItem.cloudSyncBlockedReason;
      this.onRemoteError?.(blockedError);
    } else if (remoteResult.status === "fulfilled") this.onRemoteSuccess?.();
    const remoteById = new Map(remoteItems.map(item => [item.id, item]));

    // Retry only uploads that previously failed after their local originals were secured.
    if (remoteResult.status === "fulfilled") {
      for (const item of localItems.filter(item => item.cloudSyncPending && !item.cloudSyncBlockedReason && item.file).slice(0, 3)) {
        try {
          const remoteItem = remoteById.get(item.id) || await this.remote.put(item);
          remoteById.set(item.id, remoteItem);
          const synced = { ...item, cloudSyncPending: false, cloudSyncedAt: new Date().toISOString(), cloudSyncBlockedReason: null };
          await this.local.put(synced);
          const localIndex = localItems.findIndex(record => record.id === item.id);
          if (localIndex >= 0) localItems[localIndex] = synced;
          this.onRemoteSuccess?.();
        } catch (error) {
          this.onRemoteError?.(error);
          const reason = String(error?.code || error?.message || "");
          if (reason === "moviemode_remote_media_too_large") {
            await this.local.put({ ...item, cloudSyncBlockedReason: reason }).catch(() => {});
          }
        }
      }
    }

    const merged = new Map(remoteById);
    for (const item of localItems) {
      const remote = merged.get(item.id);
      merged.set(item.id, { ...remote, ...item, previewUrl: remote?.previewUrl || item.previewUrl });
    }
    return [...merged.values()];
  }

  async save(id, file) {
    const kind = file.type?.startsWith("audio/") ? "audio" : file.type?.startsWith("image/") ? "image" : "video";
    const item = await this.put({ id, name: file.name || id, kind, file });
    return { id: item.id, name: item.name, size: item.size };
  }

  async load(id) {
    const record = await this.get(id);
    return record ? { id: record.id, file: record.file, name: record.name, type: record.type, size: record.size, lastModified: record.lastModified } : null;
  }

  async loadMany(ids) {
    const results = await Promise.allSettled([...new Set(ids)].map(id => this.load(id)));
    const failed = results.filter(result => result.status === "rejected");
    if (failed.length && failed.length === results.length) throw failed.at(-1).reason;
    return results.filter(result => result.status === "fulfilled").map(result => result.value).filter(Boolean);
  }

  async remove(id) {
    let localError = null;
    try { await this.local.remove(id); } catch (error) { localError = error; }
    try { await this.remote.remove(id); }
    catch (error) { this.onRemoteError?.(error); if (!localError) throw remoteSyncError(error); throw localError; }
    if (localError) throw localError;
  }
}

function safeLocalStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function transactionComplete(transaction, code) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error(code + "_aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error(code + "_failed"));
  });
}

/**
 * Durable project documents. IndexedDB replaces localStorage as the primary
 * project authority; the old keyspace is copied forward once and left intact
 * until the user explicitly clears old browser data.
 */
export class BrowserIndexedDbProjectStore {
  constructor({
    indexedDB = globalThis.indexedDB,
    databaseName = "copro.projects.v1",
    legacyStorage = safeLocalStorage(),
    legacyPrefixes = ["agentsam.copro.project:", "copro.project.v1:"],
    legacyOwnerId = null,
    legacyOwnerKey = "agentsam.copro.project:__owner__",
  } = {}) {
    if (!indexedDB || typeof indexedDB.open !== "function") throw new Error("copro_project_indexeddb_unavailable");
    this.factory = indexedDB;
    this.databaseName = databaseName;
    this.legacyStorage = legacyStorage;
    this.legacyPrefixes = [...new Set(legacyPrefixes.filter(Boolean))];
    this.legacyOwnerId = legacyOwnerId ? String(legacyOwnerId) : null;
    this.legacyOwnerKey = legacyOwnerKey;
    this.dbPromise = null;
    this.migrationPromise = null;
    this.migrationError = null;
  }

  async open() {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = this.factory.open(this.databaseName, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("projects")) db.createObjectStore("projects", { keyPath: "id" });
          if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); this.dbPromise = null; };
          resolve(db);
        };
        request.onerror = () => reject(request.error ?? new Error("copro_project_open_failed"));
        request.onblocked = () => reject(new Error("copro_project_open_blocked"));
      }).catch((error) => { this.dbPromise = null; throw error; });
    }
    const db = await this.dbPromise;
    try { await this.migrateLegacy(db); } catch (error) { this.migrationError = error; }
    return db;
  }

  async migrateLegacy(db) {
    if (!this.legacyStorage || !this.legacyPrefixes.length) return;
    if (!this.migrationPromise) {
      this.migrationPromise = (async () => {
        const marker = await new Promise((resolve, reject) => {
          const request = db.transaction("meta", "readonly").objectStore("meta").get("legacyLocalStorageMigrated");
          request.onsuccess = () => resolve(request.result?.value === true);
          request.onerror = () => reject(request.error ?? new Error("copro_project_migration_check_failed"));
        });
        if (marker) return;
        let legacyOwner = null;
        try { legacyOwner = this.legacyStorage.getItem(this.legacyOwnerKey); } catch {}
        if (legacyOwner && this.legacyOwnerId && legacyOwner !== this.legacyOwnerId) {
          const tx = db.transaction("meta", "readwrite");
          tx.objectStore("meta").put({ key: "legacyLocalStorageMigrated", value: true });
          await transactionComplete(tx, "copro_project_migration");
          return;
        }
        const legacy = [];
        try {
          for (let index = 0; index < this.legacyStorage.length; index += 1) {
            const key = this.legacyStorage.key(index);
            if (!key || key.endsWith("__recent__") || !this.legacyPrefixes.some(prefix => key.startsWith(prefix))) continue;
            const serialized = this.legacyStorage.getItem(key);
            if (!serialized) continue;
            try {
              const project = parseCoProProject(serialized);
              legacy.push({ id: project.id, serialized: serializeCoProProject(project), updatedAt: project.updatedAt ?? project.createdAt ?? new Date().toISOString() });
            } catch {
              // Preserve malformed legacy entries untouched; never let one block valid projects.
            }
          }
        } catch {
          return;
        }
        let recentId = null;
        for (const prefix of this.legacyPrefixes) {
          try {
            const candidate = this.legacyStorage.getItem(prefix + "__recent__");
            if (candidate && legacy.some(row => row.id === candidate)) { recentId = candidate; break; }
          } catch {}
        }
        const tx = db.transaction(["projects", "meta"], "readwrite");
        const projects = tx.objectStore("projects");
        const meta = tx.objectStore("meta");
        for (const row of legacy) projects.put(row);
        if (recentId) meta.put({ key: "recentProjectId", value: recentId });
        meta.put({ key: "legacyLocalStorageMigrated", value: true });
        await transactionComplete(tx, "copro_project_migration");
        if (legacy.length && this.legacyOwnerId && !legacyOwner) {
          try { this.legacyStorage.setItem(this.legacyOwnerKey, this.legacyOwnerId); } catch {}
        }
      })().catch(error => { this.migrationPromise = null; throw error; });
    }
    return this.migrationPromise;
  }

  async save(project) {
    const serialized = serializeCoProProject(project);
    const parsed = parseCoProProject(serialized);
    const db = await this.open();
    const tx = db.transaction(["projects", "meta"], "readwrite");
    tx.objectStore("projects").put({
      id: parsed.id,
      serialized,
      updatedAt: parsed.updatedAt ?? parsed.createdAt ?? new Date().toISOString(),
    });
    tx.objectStore("meta").put({ key: "recentProjectId", value: parsed.id });
    await transactionComplete(tx, "copro_project_save");
    try { await globalThis.navigator?.storage?.persist?.(); } catch {}
    return parsed;
  }

  async load(id) {
    const db = await this.open();
    const row = await new Promise((resolve, reject) => {
      const request = db.transaction("projects", "readonly").objectStore("projects").get(id);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error("copro_project_load_failed"));
    });
    return row?.serialized ? parseCoProProject(row.serialized) : null;
  }

  async loadRecent() {
    const db = await this.open();
    const row = await new Promise((resolve, reject) => {
      const request = db.transaction("meta", "readonly").objectStore("meta").get("recentProjectId");
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error("copro_project_recent_failed"));
    });
    return row?.value ? this.load(row.value) : null;
  }

  async list() {
    const db = await this.open();
    const rows = await new Promise((resolve, reject) => {
      const request = db.transaction("projects", "readonly").objectStore("projects").getAll();
      request.onsuccess = () => resolve(request.result ?? []);
      request.onerror = () => reject(request.error ?? new Error("copro_project_list_failed"));
    });
    return rows.map(row => parseCoProProject(row.serialized));
  }

  async remove(id) {
    const db = await this.open();
    const recent = await this.loadRecent();
    const tx = db.transaction(["projects", "meta"], "readwrite");
    tx.objectStore("projects").delete(id);
    if (recent?.id === id) tx.objectStore("meta").delete("recentProjectId");
    await transactionComplete(tx, "copro_project_remove");
  }
}

function encodeStorageId(value) {
  const bytes = new TextEncoder().encode(String(value));
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Durable origin-private local disk fallback for large media when IndexedDB is unavailable or full. */
export class BrowserOpfsMediaStore {
  constructor({ storage = globalThis.navigator?.storage, directoryName = "agentsam-copro-media-v1" } = {}) {
    this.storage = storage;
    this.directoryName = directoryName;
    this.directoryPromise = null;
  }

  async open() {
    if (!this.storage || typeof this.storage.getDirectory !== "function") {
      throw new Error("copro_media_opfs_unavailable");
    }
    if (!this.directoryPromise) {
      this.directoryPromise = this.storage.getDirectory()
        .then(root => root.getDirectoryHandle(this.directoryName, { create: true }))
        .catch(error => { this.directoryPromise = null; throw error; });
    }
    return this.directoryPromise;
  }

  async put(item) {
    if (typeof item?.id !== "string" || !item.id || !(item.file instanceof Blob)) {
      throw new Error("copro_media_invalid_source");
    }
    const directory = await this.open();
    const key = encodeStorageId(item.id);
    const fileName = key + ".bin";
    const metadataName = key + ".json";
    const fileHandle = await directory.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(item.file);
    await writable.close();
    const record = {
      ...item,
      file: undefined,
      name: item.name ?? item.file.name ?? item.id,
      type: item.file.type || "application/octet-stream",
      size: item.file.size,
      lastModified: item.file.lastModified ?? Date.now(),
      savedAt: item.savedAt ?? new Date().toISOString(),
    };
    const metadataHandle = await directory.getFileHandle(metadataName, { create: true });
    const metadataWriter = await metadataHandle.createWritable();
    await metadataWriter.write(JSON.stringify(record));
    await metadataWriter.close();
    try { await this.storage.persist?.(); } catch {}
    return { ...record, file: await fileHandle.getFile() };
  }

  async get(id) {
    const directory = await this.open();
    const key = encodeStorageId(id);
    try {
      const metadataHandle = await directory.getFileHandle(key + ".json");
      const metadata = JSON.parse(await (await metadataHandle.getFile()).text());
      const fileHandle = await directory.getFileHandle(key + ".bin");
      return { ...metadata, file: await fileHandle.getFile() };
    } catch (error) {
      if (error?.name === "NotFoundError") return null;
      throw error;
    }
  }

  async list() {
    const directory = await this.open();
    const records = [];
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind !== "file" || !name.endsWith(".json")) continue;
      try {
        const metadata = JSON.parse(await (await handle.getFile()).text());
        const fileHandle = await directory.getFileHandle(name.slice(0, -5) + ".bin");
        records.push({ ...metadata, file: await fileHandle.getFile() });
      } catch (error) {
        if (error?.name !== "NotFoundError") throw error;
      }
    }
    return records;
  }

  async save(id, file) {
    const kind = file.type?.startsWith("audio/") ? "audio" : file.type?.startsWith("image/") ? "image" : "video";
    return this.put({ id, name: file.name ?? id, kind, file });
  }

  async load(id) {
    const record = await this.get(id);
    if (!record) return null;
    return { id: record.id, file: record.file, name: record.name, type: record.type, size: record.size, lastModified: record.lastModified };
  }

  async loadMany(ids) {
    const results = await Promise.allSettled([...new Set(ids)].map(id => this.load(id)));
    const failed = results.filter(result => result.status === "rejected");
    if (failed.length && failed.length === results.length) throw failed.at(-1).reason;
    return results.filter(result => result.status === "fulfilled").map(result => result.value).filter(Boolean);
  }

  async remove(id) {
    const directory = await this.open();
    const key = encodeStorageId(id);
    await Promise.all([key + ".bin", key + ".json"].map(name =>
      directory.removeEntry(name).catch(error => { if (error?.name !== "NotFoundError") throw error; })
    ));
  }
}

/** Tries durable local adapters in order and merges records without discarding fallback data. */
export class FallbackMediaStore {
  constructor(stores = []) {
    this.stores = stores.filter(Boolean);
    if (!this.stores.length) throw new Error("copro_media_storage_unavailable");
  }

  async put(item) {
    const errors = [];
    for (const store of this.stores) {
      try { return await store.put(item); } catch (error) { errors.push(error); }
    }
    throw errors.at(-1) ?? new Error("copro_media_storage_unavailable");
  }

  async get(id) {
    const errors = [];
    for (const store of this.stores) {
      try {
        const item = await store.get(id);
        if (item) return item;
      } catch (error) { errors.push(error); }
    }
    if (errors.length) throw errors.at(-1);
    return null;
  }

  async list() {
    const errors = [];
    const merged = new Map();
    for (const store of this.stores) {
      try {
        for (const item of await store.list()) if (!merged.has(item.id)) merged.set(item.id, item);
      } catch (error) { errors.push(error); }
    }
    if (errors.length && !merged.size) throw errors.at(-1);
    return [...merged.values()];
  }

  async save(id, file) {
    const kind = file.type?.startsWith("audio/") ? "audio" : file.type?.startsWith("image/") ? "image" : "video";
    const record = await this.put({ id, name: file.name ?? id, kind, file });
    return { id: record.id, name: record.name, size: record.size };
  }

  async load(id) {
    const record = await this.get(id);
    return record ? { id: record.id, file: record.file, name: record.name, type: record.type, size: record.size, lastModified: record.lastModified } : null;
  }

  async loadMany(ids) {
    const results = await Promise.allSettled([...new Set(ids)].map(id => this.load(id)));
    const failed = results.filter(result => result.status === "rejected");
    if (failed.length && failed.length === results.length) throw failed.at(-1).reason;
    return results.filter(result => result.status === "fulfilled").map(result => result.value).filter(Boolean);
  }

  async remove(id) {
    const results = await Promise.allSettled(this.stores.map(store => store.remove(id)));
    if (results.every(result => result.status === "rejected")) throw results.at(-1).reason;
  }
}

export function createBrowserMediaStore({
  indexedDB = globalThis.indexedDB,
  storage = globalThis.navigator?.storage,
  databaseName = "copro.media.v1",
  directoryName = "agentsam-copro-media-v1",
  legacyDatabaseName = null,
  legacyOwnerId = null,
} = {}) {
  const stores = [];
  if (indexedDB && typeof indexedDB.open === "function") {
    stores.push(new BrowserIndexedDbMediaStore({ indexedDB, databaseName, legacyDatabaseName, legacyOwnerId }));
  }
  if (storage && typeof storage.getDirectory === "function") {
    stores.push(new BrowserOpfsMediaStore({ storage, directoryName }));
  }
  return new FallbackMediaStore(stores);
}

/**
 * Durable browser-local source-media bytes. Projects remain portable CoPro documents:
 * source files are stored independently and referenced by their stable assetId.
 * No Cloudflare/IAM/account identity is introduced in this portable adapter.
 */
export class BrowserIndexedDbMediaStore {
  constructor({
    indexedDB = globalThis.indexedDB,
    databaseName,
    name,
    storeName,
    legacyDatabaseName = null,
    legacyOwnerId = null,
  } = {}) {
    if (storeName && !["media","sources"].includes(storeName)) throw new Error("copro_media_store_invalid");
    if (!indexedDB || typeof indexedDB.open !== "function") throw new Error("copro_media_indexeddb_unavailable");
    this.factory = indexedDB;
    this.databaseName = databaseName ?? name ?? "copro.media.v1";
    this.legacyDatabaseName = legacyDatabaseName && legacyDatabaseName !== this.databaseName ? legacyDatabaseName : null;
    this.legacyOwnerId = legacyOwnerId ? String(legacyOwnerId) : null;
    this.dbPromise = null;
    this.migrationPromise = null;
  }

  async open() {
    if (!this.factory) throw new Error("copro_media_indexeddb_unavailable");
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = this.factory.open(this.databaseName, 2);
        request.onupgradeneeded = () => {
          const db = request.result;
          const media = db.objectStoreNames.contains("media")
            ? request.transaction?.objectStore("media")
            : db.createObjectStore("media", { keyPath: "id" });
          // Move legacy MovieMode files into the canonical store without dropping originals.
          if (request.transaction && media && db.objectStoreNames.contains("sources")) {
            const cursor = request.transaction.objectStore("sources").openCursor();
            cursor.onsuccess = () => {
              if (!cursor.result) return;
              const source = cursor.result.value;
              if (source?.id && source?.file) media.put(source);
              cursor.result.continue();
            };
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("copro_media_open_failed"));
        request.onblocked = () => reject(new Error("copro_media_open_blocked"));
      }).catch((error) => { this.dbPromise = null; throw error; });
    }
    const db = await this.dbPromise;
    try { await this.migrateLegacy(db); } catch (error) { this.migrationError = error; }
    return db;
  }

  async migrateLegacy(targetDb) {
    if (!this.legacyDatabaseName || !this.legacyOwnerId) return;
    if (!this.migrationPromise) {
      this.migrationPromise = (async () => {
        const legacyDb = await new Promise((resolve, reject) => {
          const request = this.factory.open(this.legacyDatabaseName, 3);
          request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains("media")) db.createObjectStore("media", { keyPath: "id" });
            if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
            if (request.transaction && db.objectStoreNames.contains("sources")) {
              const cursor = request.transaction.objectStore("sources").openCursor();
              cursor.onsuccess = () => {
                if (!cursor.result) return;
                const source = cursor.result.value;
                if (source?.id && source?.file) request.transaction.objectStore("media").put(source);
                cursor.result.continue();
              };
            }
          };
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error("copro_media_legacy_open_failed"));
          request.onblocked = () => reject(new Error("copro_media_legacy_open_blocked"));
        });
        try {
          if (!legacyDb.objectStoreNames.contains("media") || !legacyDb.objectStoreNames.contains("meta")) return;
          const metaStore = legacyDb.transaction("meta", "readonly").objectStore("meta");
          const owner = await new Promise((resolve, reject) => {
            const request = metaStore.get("owner");
            request.onsuccess = () => resolve(request.result?.value ?? null);
            request.onerror = () => reject(request.error ?? new Error("copro_media_legacy_owner_failed"));
          });
          if (owner && owner !== this.legacyOwnerId) return;
          const migrationKey = "migratedTo:" + this.databaseName;
          const migrated = await new Promise((resolve, reject) => {
            const request = legacyDb.transaction("meta", "readonly").objectStore("meta").get(migrationKey);
            request.onsuccess = () => resolve(request.result?.value === true);
            request.onerror = () => reject(request.error ?? new Error("copro_media_legacy_marker_failed"));
          });
          if (migrated) return;
          const records = await new Promise((resolve, reject) => {
            const request = legacyDb.transaction("media", "readonly").objectStore("media").getAll();
            request.onsuccess = () => resolve(request.result ?? []);
            request.onerror = () => reject(request.error ?? new Error("copro_media_legacy_read_failed"));
          });
          if (records.length) {
            const tx = targetDb.transaction("media", "readwrite");
            const target = tx.objectStore("media");
            for (const record of records) if (record?.id && record?.file) target.put(record);
            await transactionComplete(tx, "copro_media_legacy_copy");
          }
          const marker = legacyDb.transaction("meta", "readwrite");
          const meta = marker.objectStore("meta");
          if (!owner && records.length) meta.put({ key: "owner", value: this.legacyOwnerId });
          meta.put({ key: migrationKey, value: true });
          await transactionComplete(marker, "copro_media_legacy_marker");
        } finally {
          legacyDb.close();
        }
      })().catch(error => { this.migrationPromise = null; throw error; });
    }
    return this.migrationPromise;
  }

  // Preserve the original File bytes alongside MovieMode timeline metadata.
  async put(item) {
    if (typeof item?.id !== "string" || !item.id || !(item.file instanceof Blob)) throw new Error("copro_media_invalid_source");
    const db = await this.open();
    const record = {
      ...item, name: item.name ?? item.file.name ?? item.id,
      type: item.file.type || "application/octet-stream",
      size: item.file.size, lastModified: item.file.lastModified ?? Date.now(),
      savedAt: new Date().toISOString(),
    };
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("media", "readwrite");
      transaction.objectStore("media").put(record);
      transaction.oncomplete = () => resolve(record);
      transaction.onabort = () => reject(transaction.error ?? new Error("copro_media_put_aborted"));
      transaction.onerror = () => reject(transaction.error ?? new Error("copro_media_put_failed"));
    });
  }
  async get(id) { return (await this.load(id)) ?? null; }
  async list() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction("media", "readonly").objectStore("media").getAll();
      request.onsuccess = () => resolve(request.result ?? []);
      request.onerror = () => reject(request.error ?? new Error("copro_media_list_failed"));
    });
  }

  async save(id, file) {
    if (typeof id !== "string" || !id) throw new Error("copro_media_id_required");
    if (!(file instanceof Blob)) throw new Error("copro_media_blob_required");
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("media", "readwrite");
      transaction.objectStore("media").put({
        id, file,
        name: typeof file.name === "string" ? file.name : id,
        type: file.type || "application/octet-stream",
        size: file.size, lastModified: file.lastModified ?? Date.now(),
      });
      // Success means the write transaction has committed, not merely been queued.
      transaction.oncomplete = () => resolve({ id, name: file.name ?? id, size: file.size });
      transaction.onabort = () => reject(transaction.error ?? new Error("copro_media_save_aborted"));
      transaction.onerror = () => reject(transaction.error ?? new Error("copro_media_save_failed"));
    });
  }

  async load(id) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction("media", "readonly").objectStore("media").get(id);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error ?? new Error("copro_media_load_failed"));
    });
  }

  async loadMany(ids) {
    const unique = [...new Set(ids)].filter((id) => typeof id === "string" && id);
    const results = await Promise.allSettled(unique.map((id) => this.load(id)));
    const failed = results.filter(result => result.status === "rejected");
    if (failed.length && failed.length === results.length) throw failed.at(-1).reason;
    return results.filter(result => result.status === "fulfilled").map(result => result.value).filter(Boolean);
  }

  async remove(id) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("media", "readwrite");
      transaction.objectStore("media").delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("copro_media_remove_failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("copro_media_remove_aborted"));
    });
  }
}
