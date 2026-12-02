import test from "node:test";
import assert from "node:assert/strict";
import { createCoProProject } from "../../copro-project/src/index.js";
import {
  MemoryProjectStore,
  BrowserLocalStorageProjectStore,
  BrowserIndexedDbProjectStore,
  BrowserIndexedDbMediaStore,
  BrowserOpfsMediaStore,
  FallbackMediaStore,
  RemoteCoProProjectStore,
  RemoteCoProMediaStore,
  MirrorProjectStore,
  MirrorMediaStore,
} from "../src/index.js";

test("memory store round-trips projects", async () => {
  const store = new MemoryProjectStore();
  const project = createCoProProject({ id:"project:1", now:"2026-10-04T00:00:00.000Z" });
  await store.save(project);
  const loaded = await store.load(project.id);
  assert.deepEqual(loaded, project);
});

test("browser adapter works against Storage-compatible contract", async () => {
  const data = new Map();
  const storage = {
    get length(){ return data.size; },
    key(index){ return [...data.keys()][index] ?? null; },
    getItem(key){ return data.has(key) ? data.get(key) : null; },
    setItem(key,value){ data.set(key,String(value)); },
    removeItem(key){ data.delete(key); },
  };
  const store = new BrowserLocalStorageProjectStore({ storage, prefix:"test:" });
  const project = createCoProProject({ id:"project:browser", now:"2026-10-04T00:00:00.000Z" });
  await store.save(project);
  assert.equal((await store.loadRecent()).id, project.id);
});

function makeIndexedDbFixture() {
  const stores = new Map();
  let currentVersion = 0;
  const db = {
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore: (name, options = {}) => {
      stores.set(name, { rows: new Map(), keyPath: options.keyPath || null });
      return {};
    },
    close: () => {},
    transaction(names) {
      const allowed = new Set(Array.isArray(names) ? names : [names]);
      let pending = 0;
      const transaction = { oncomplete: null, onabort: null, onerror: null, error: null };
      transaction.objectStore = (name) => {
        if (!allowed.has(name) || !stores.has(name)) throw new Error('object_store_not_found:' + name);
        const store = stores.get(name);
        function requestFor(action) {
          const request = { onsuccess: null, onerror: null, error: null, result: undefined };
          pending += 1;
          queueMicrotask(() => {
            try {
              request.result = action();
              request.onsuccess?.({ target: request });
            } catch (error) {
              request.error = error;
              request.onerror?.({ target: request });
              transaction.error = error;
            }
            pending -= 1;
            if (pending === 0) queueMicrotask(() => transaction.oncomplete?.());
          });
          return request;
        }
        return {
          put: (entry, key) => requestFor(() => {
            const id = key ?? (store.keyPath ? entry[store.keyPath] : entry.id);
            store.rows.set(id, structuredClone(entry));
            return id;
          }),
          get: (id) => requestFor(() => store.rows.get(id)),
          getAll: () => requestFor(() => [...store.rows.values()]),
          delete: (id) => requestFor(() => store.rows.delete(id)),
        };
      };
      return transaction;
    },
  };
  return {
    open: (_name, requestedVersion = 1) => {
      const request = { onupgradeneeded: null, onsuccess: null, onerror: null, result: db, transaction: null };
      queueMicrotask(() => {
        if (requestedVersion > currentVersion) {
          currentVersion = requestedVersion;
          request.onupgradeneeded?.();
        }
        request.onsuccess?.();
      });
      return request;
    },
  };
}

function makeMultiDatabaseFixture() {
  const databases = new Map();
  return {
    open(name, version) {
      if (!databases.has(name)) databases.set(name, makeIndexedDbFixture());
      return databases.get(name).open(name, version);
    },
  };
}

function makeStorageFixture(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get length(){ return data.size; },
    key(index){ return [...data.keys()][index] ?? null; },
    getItem(key){ return data.has(key) ? data.get(key) : null; },
    setItem(key,value){ data.set(key,String(value)); },
    removeItem(key){ data.delete(key); },
    has(key){ return data.has(key); },
  };
}

test('IndexedDB project store persists projects and recent selection across instances', async () => {
  const factory = makeIndexedDbFixture();
  const first = new BrowserIndexedDbProjectStore({ indexedDB: factory, databaseName: 'test-projects', legacyStorage: null });
  const project = createCoProProject({ id: 'project:indexeddb', now: '2026-10-04T00:00:00.000Z' });
  await first.save(project);
  const reopened = new BrowserIndexedDbProjectStore({ indexedDB: factory, databaseName: 'test-projects', legacyStorage: null });
  assert.deepEqual(await reopened.load(project.id), project);
  assert.equal((await reopened.loadRecent()).id, project.id);
  assert.equal((await reopened.list()).length, 1);
  await reopened.remove(project.id);
  assert.equal(await reopened.load(project.id), null);
  assert.equal(await reopened.loadRecent(), null);
});

test('IndexedDB project store migrates legacy localStorage projects without deleting originals', async () => {
  const project = createCoProProject({ id: 'project:legacy', now: '2026-10-04T00:00:00.000Z' });
  const storage = makeStorageFixture({
    'agentsam.copro.project:project:legacy': JSON.stringify(project),
    'agentsam.copro.project:__recent__': project.id,
  });
  const store = new BrowserIndexedDbProjectStore({
    indexedDB: makeIndexedDbFixture(),
    databaseName: 'migration-projects',
    legacyStorage: storage,
    legacyPrefixes: ['agentsam.copro.project:'],
  });
  assert.deepEqual(await store.load(project.id), project);
  assert.equal((await store.loadRecent()).id, project.id);
  assert.equal(storage.has('agentsam.copro.project:project:legacy'), true);
  assert.equal(storage.has('agentsam.copro.project:__recent__'), true);
});

test('legacy localStorage project migration is claimed by one authenticated account only', async () => {
  const project = createCoProProject({ id: 'project:private-legacy', now: '2026-10-04T00:00:00.000Z' });
  const storage = makeStorageFixture({
    'agentsam.copro.project:project:private-legacy': JSON.stringify(project),
    'agentsam.copro.project:__recent__': project.id,
  });
  const first = new BrowserIndexedDbProjectStore({
    indexedDB: makeIndexedDbFixture(),
    databaseName: 'account-a-projects',
    legacyStorage: storage,
    legacyPrefixes: ['agentsam.copro.project:'],
    legacyOwnerId: 'account-a',
  });
  assert.equal((await first.load(project.id)).id, project.id);
  assert.equal(storage.getItem('agentsam.copro.project:__owner__'), 'account-a');

  const second = new BrowserIndexedDbProjectStore({
    indexedDB: makeIndexedDbFixture(),
    databaseName: 'account-b-projects',
    legacyStorage: storage,
    legacyPrefixes: ['agentsam.copro.project:'],
    legacyOwnerId: 'account-b',
  });
  assert.deepEqual(await second.list(), []);
});

test('IndexedDB media source preserves actual Blob bytes after reopening the store', async () => {
  const factory = makeIndexedDbFixture();
  const first = new BrowserIndexedDbMediaStore({ indexedDB: factory, name: 'test-media' });
  const blob = new Blob(['original media contents'], { type: 'video/mp4' });
  await first.put({ id: 'asset:video1', name: 'bug-reproduction.mp4', kind: 'video', file: blob, durationUs: 5_000_000 });
  const reopened = new BrowserIndexedDbMediaStore({ indexedDB: factory, name: 'test-media' });
  const saved = await reopened.get('asset:video1');
  assert.equal(saved.id, 'asset:video1');
  assert.equal(saved.name, 'bug-reproduction.mp4');
  assert.equal(saved.durationUs, 5_000_000);
  assert.equal(saved.file.type, 'video/mp4');
  assert.equal(await saved.file.text(), 'original media contents');
  assert.equal((await reopened.list()).length, 1);
  await reopened.remove('asset:video1');
  assert.equal(await reopened.get('asset:video1'), null);
});

test('IndexedDB media store migrates existing local media once and isolates the legacy owner', async () => {
  const factory = makeMultiDatabaseFixture();
  const oldStore = new BrowserIndexedDbMediaStore({ indexedDB: factory, databaseName: 'agentsam.copro.media.v1' });
  await oldStore.put({
    id: 'asset:legacy-video',
    name: 'legacy.mp4',
    kind: 'video',
    file: new Blob(['legacy source bytes'], { type: 'video/mp4' }),
  });

  const accountA = new BrowserIndexedDbMediaStore({
    indexedDB: factory,
    databaseName: 'agentsam.copro.media.v1.account-a',
    legacyDatabaseName: 'agentsam.copro.media.v1',
    legacyOwnerId: 'account-a',
  });
  assert.equal(await (await accountA.get('asset:legacy-video')).file.text(), 'legacy source bytes');

  const accountB = new BrowserIndexedDbMediaStore({
    indexedDB: factory,
    databaseName: 'agentsam.copro.media.v1.account-b',
    legacyDatabaseName: 'agentsam.copro.media.v1',
    legacyOwnerId: 'account-b',
  });
  assert.equal(await accountB.get('asset:legacy-video'), null);
});

test('IndexedDB media store reports unsupported browsers', () => {
  assert.throws(() => new BrowserIndexedDbMediaStore({ indexedDB: null }), /copro_media_indexeddb_unavailable/);
});

test('mainline save/loadMany and MovieMode get/list retain the same source bytes', async () => {
  const factory = makeIndexedDbFixture();
  const store = new BrowserIndexedDbMediaStore({ indexedDB: factory, databaseName: 'interoperability' });
  const original = new Blob(['persisted original, not a thumbnail'], { type: 'video/mp4' });
  await store.save('asset:legacy', original);
  const recovered = await store.get('asset:legacy');
  assert.equal(await recovered.file.text(), 'persisted original, not a thumbnail');
  assert.equal((await store.list()).length, 1);
  await store.put({ id: 'asset:movie', name: 'movie.mp4', kind: 'video', file: original, thumbnails: ['data:image/png;base64,aGVsbG8='] });
  const loaded = await store.loadMany(['asset:legacy', 'asset:movie']);
  assert.equal(loaded.length, 2);
  assert.equal((await loaded[1].file.text()), 'persisted original, not a thumbnail');
  assert.equal(loaded[1].thumbnails.length, 1);
});


function makeOpfsFixture() {
  const files = new Map();
  const directory = {
    async getFileHandle(name, options = {}) {
      if (!files.has(name) && !options.create) {
        const error = new Error('not found'); error.name = 'NotFoundError'; throw error;
      }
      return {
        kind: 'file',
        async createWritable() {
          let value = null;
          return {
            async write(next) { value = next instanceof Blob ? next : new Blob([next]); },
            async close() { files.set(name, value ?? new Blob([])); },
          };
        },
        async getFile() {
          if (!files.has(name)) { const error = new Error('not found'); error.name = 'NotFoundError'; throw error; }
          return files.get(name);
        },
      };
    },
    async removeEntry(name) {
      if (!files.delete(name)) { const error = new Error('not found'); error.name = 'NotFoundError'; throw error; }
    },
    async *entries() {
      for (const [name, value] of files) {
        yield [name, {
          kind: 'file',
          async getFile() { return value; },
        }];
      }
    },
  };
  return {
    files,
    storage: {
      async getDirectory() {
        return { async getDirectoryHandle() { return directory; } };
      },
      async persist() { return true; },
    },
  };
}

test('OPFS media store persists source bytes and metadata on the device filesystem', async () => {
  const fixture = makeOpfsFixture();
  const first = new BrowserOpfsMediaStore({ storage: fixture.storage, directoryName: 'test-movie-media' });
  await first.put({
    id: 'asset:opfs-video',
    name: 'source.mp4',
    kind: 'video',
    file: new Blob(['original OPFS media'], { type: 'video/mp4' }),
    durationUs: 4_000_000,
    thumbnails: ['data:image/png;base64,AA=='],
  });
  const reopened = new BrowserOpfsMediaStore({ storage: fixture.storage, directoryName: 'test-movie-media' });
  const saved = await reopened.get('asset:opfs-video');
  assert.equal(await saved.file.text(), 'original OPFS media');
  assert.equal(saved.durationUs, 4_000_000);
  assert.equal(saved.thumbnails.length, 1);
  assert.equal((await reopened.list()).length, 1);
  await reopened.remove('asset:opfs-video');
  assert.equal(await reopened.get('asset:opfs-video'), null);
});

test('fallback media store uses OPFS when IndexedDB writes fail', async () => {
  const fixture = makeOpfsFixture();
  const opfs = new BrowserOpfsMediaStore({ storage: fixture.storage, directoryName: 'fallback-media' });
  const indexedDbUnavailable = {
    async put() { throw new Error('quota_exceeded'); },
    async get() { throw new Error('indexeddb_blocked'); },
    async list() { throw new Error('indexeddb_blocked'); },
    async remove() { throw new Error('indexeddb_blocked'); },
  };
  const store = new FallbackMediaStore([indexedDbUnavailable, opfs]);
  await store.put({ id: 'asset:fallback', name: 'fallback.mov', kind: 'video', file: new Blob(['fallback bytes'], { type: 'video/quicktime' }) });
  assert.equal(await (await store.get('asset:fallback')).file.text(), 'fallback bytes');
});


test('remote project adapter reads and writes account-owned project documents', async () => {
  const project = createCoProProject({ id: 'project:remote', now: '2026-10-04T00:00:00.000Z' });
  const saved = new Map();
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url, 'https://agentsam.test').pathname;
    if (path === '/api/admin/moviemode/storage/projects' && init.method === undefined) {
      return Response.json({ ok: true, projects: [...saved.values()] });
    }
    const id = decodeURIComponent(path.split('/').at(-1));
    if (init.method === 'PUT') {
      const value = JSON.parse(init.body);
      saved.set(id, value);
      return Response.json({ ok: true, project: value });
    }
    if (init.method === 'DELETE') {
      saved.delete(id);
      return Response.json({ ok: true, deleted: true });
    }
    return saved.has(id)
      ? Response.json({ ok: true, project: saved.get(id) })
      : Response.json({ ok: false, error: 'not_found' }, { status: 404 });
  };
  const store = new RemoteCoProProjectStore({ fetchImpl });
  await store.save(project);
  assert.deepEqual(await store.load(project.id), project);
  assert.deepEqual(await store.list(), [project]);
  assert.equal((await store.loadRecent()).id, project.id);
  await store.remove(project.id);
  assert.equal(await store.load(project.id), null);
});

test('remote media adapter uploads metadata and restores the exact original bytes', async () => {
  let metadata = null;
  let bytes = null;
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url, 'https://agentsam.test');
    if (parsed.pathname.endsWith('/media') && init.method === 'POST') {
      const form = init.body;
      metadata = JSON.parse(form.get('metadata'));
      bytes = await form.get('file').arrayBuffer();
      return Response.json({ ok: true, item: { ...metadata, id: form.get('id'), name: form.get('name'), size: bytes.byteLength } });
    }
    if (parsed.searchParams.get('metadata') === '1') return Response.json({ ok: true, item: metadata });
    if (parsed.pathname.includes('/media/')) return new Response(bytes, { headers: { 'content-type': 'video/mp4' } });
    return Response.json({ ok: true, items: [metadata] });
  };
  const store = new RemoteCoProMediaStore({ fetchImpl });
  const file = new Blob(['remote-original'], { type: 'video/mp4' });
  const item = await store.put({ id: 'asset:remote', name: 'source.mp4', kind: 'video', file, durationUs: 3_000_000 });
  assert.equal(item.id, 'asset:remote');
  const restored = await store.get('asset:remote');
  assert.equal(await restored.file.text(), 'remote-original');
  assert.equal((await store.list()).length, 1);
});

test('mirror media retries pending cloud uploads after local originals are secured', async () => {
  const fixture = makeOpfsFixture();
  const local = new BrowserOpfsMediaStore({ storage: fixture.storage, directoryName: 'mirror-retry' });
  let online = false;
  const remoteItems = new Map();
  const remote = {
    async put(item) {
      if (!online) {
        const error = new Error('temporary_remote_outage');
        error.code = 'temporary_remote_outage';
        throw error;
      }
      const { file, ...metadata } = item;
      const saved = { ...metadata, previewUrl: '/api/admin/moviemode/storage/media/' + encodeURIComponent(item.id) };
      remoteItems.set(item.id, saved);
      return { ...saved, file };
    },
    async get(id) { return remoteItems.get(id) || null; },
    async list() { return [...remoteItems.values()]; },
    async remove(id) { remoteItems.delete(id); },
  };
  const store = new MirrorMediaStore({ local, remote });
  const item = { id: 'asset:retry', name: 'retry.mp4', kind: 'video', file: new Blob(['retry original'], { type: 'video/mp4' }) };
  await assert.rejects(store.put(item), error => error.code === 'copro_remote_sync_failed_local_copy_saved');
  assert.equal((await local.get(item.id)).cloudSyncPending, true);

  online = true;
  const listed = await store.list();
  assert.equal(remoteItems.has(item.id), true);
  assert.equal(listed.find(record => record.id === item.id).cloudSyncPending, false);
  assert.equal((await local.get(item.id)).cloudSyncPending, false);
});

test('mirror project reads preserve the newest local revision and repair a stale remote copy', async () => {
  const local = new MemoryProjectStore();
  const older = createCoProProject({ id: 'project:reconcile', now: '2026-10-04T00:00:00.000Z' });
  const newer = createCoProProject({ id: 'project:reconcile', now: '2026-10-05T00:00:00.000Z' });
  await local.save(newer);
  let remoteProject = older;
  const remote = {
    async load() { return remoteProject; },
    async save(project) { remoteProject = project; return project; },
    async loadRecent() { return remoteProject; },
    async list() { return [remoteProject]; },
    async remove() {},
  };
  const store = new MirrorProjectStore({ local, remote });
  assert.equal((await store.load(older.id)).updatedAt, newer.updatedAt);
  assert.equal(remoteProject.updatedAt, newer.updatedAt);
});

test('mirror project and media stores preserve local copies when cloud writes fail', async () => {
  const localProjects = new MemoryProjectStore();
  const remoteProjects = { async save() { throw new Error('remote_offline'); }, async load() { return null; }, async list() { return []; }, async loadRecent() { return null; }, async remove() {} };
  const projectStore = new MirrorProjectStore({ local: localProjects, remote: remoteProjects });
  const project = createCoProProject({ id: 'project:local-backup', now: '2026-10-04T00:00:00.000Z' });
  await assert.rejects(projectStore.save(project), error => error.code === 'copro_remote_sync_failed_local_copy_saved');
  assert.equal((await localProjects.load(project.id)).id, project.id);

  const fixture = makeOpfsFixture();
  const localMedia = new BrowserOpfsMediaStore({ storage: fixture.storage, directoryName: 'mirror-local-backup' });
  const remoteMedia = { async put() { throw new Error('remote_offline'); }, async get() { return null; }, async list() { return []; }, async remove() {} };
  const mediaStore = new MirrorMediaStore({ local: localMedia, remote: remoteMedia });
  await assert.rejects(
    mediaStore.put({ id: 'asset:local-backup', name: 'source.mp4', kind: 'video', file: new Blob(['kept locally'], { type: 'video/mp4' }) }),
    error => error.code === 'copro_remote_sync_failed_local_copy_saved',
  );
  assert.equal(await (await localMedia.get('asset:local-backup')).file.text(), 'kept locally');
});
