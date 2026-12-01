// File-backed document store with the same optimistic-concurrency contract the hosted Work API uses:
// every document has a revision and a content hash, and writes must present the hash they read (If-Match).
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

const ID = /^[A-Za-z0-9_-]{1,96}$/;

export class StoreError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const hashOf = (document) => createHash('sha256').update(JSON.stringify(document)).digest('hex').slice(0, 32);

export function createStore(dataDir) {
  const live = resolve(dataDir, 'canvases');
  const archive = resolve(dataDir, 'archive');
  const file = (id) => {
    if (!ID.test(String(id))) throw new StoreError(400, 'Invalid document id');
    return resolve(live, id + '.json');
  };
  const summarize = (record) => ({
    id: record.id,
    name: record.document?.name || 'Untitled',
    host: record.document?.host || 'design',
    contentHash: record.contentHash,
    revision: record.revision,
    updatedAt: record.updatedAt,
  });
  async function read(id) {
    try { return JSON.parse(await readFile(file(id), 'utf8')); }
    catch (error) { if (error instanceof StoreError) throw error; if (error.code === 'ENOENT') throw new StoreError(404, 'Document not found'); throw error; }
  }
  async function write(record) {
    await mkdir(live, { recursive: true });
    const target = file(record.id);
    const temp = target + '.' + randomUUID() + '.tmp';
    await writeFile(temp, JSON.stringify(record), 'utf8');
    await rename(temp, target); // atomic replace: a crash never leaves half a document
  }
  const assertMatch = (record, ifMatch) => {
    if (!ifMatch) throw new StoreError(428, 'If-Match is required to change an existing document');
    if (ifMatch.replace(/"/g, '') !== record.contentHash) throw new StoreError(412, 'This document changed since it was opened. Reload to continue.');
  };
  return {
    dataDir,
    async ready() { await mkdir(live, { recursive: true }); await mkdir(archive, { recursive: true }); return (await stat(live)).isDirectory(); },
    async list() {
      await mkdir(live, { recursive: true });
      const names = (await readdir(live)).filter((name) => name.endsWith('.json'));
      const records = [];
      for (const name of names) {
        try { records.push(summarize(JSON.parse(await readFile(resolve(live, name), 'utf8')))); } catch { /* skip an unreadable file; never fail the whole list */ }
      }
      return records.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    },
    async get(id) { const record = await read(id); return { document: record.document, canvas: summarize(record) }; },
    async create(id, document) {
      if (!document || typeof document !== 'object') throw new StoreError(400, 'A document object is required');
      try { await stat(file(id)); throw new StoreError(409, 'A document with this id already exists'); }
      catch (error) { if (error instanceof StoreError) throw error; if (error.code !== 'ENOENT') throw error; }
      const record = { id, revision: 1, contentHash: hashOf(document), updatedAt: new Date().toISOString(), document };
      await write(record);
      return summarize(record);
    },
    async update(id, document, ifMatch) {
      if (!document || typeof document !== 'object') throw new StoreError(400, 'A document object is required');
      const current = await read(id);
      assertMatch(current, ifMatch);
      const record = { id, revision: current.revision + 1, contentHash: hashOf(document), updatedAt: new Date().toISOString(), document };
      await write(record);
      return summarize(record);
    },
    async archive(id, ifMatch) {
      const current = await read(id);
      assertMatch(current, ifMatch);
      await mkdir(archive, { recursive: true });
      await rename(file(id), resolve(archive, id + '.' + Date.now() + '.json')); // recoverable: archived, not deleted
    },
  };
}
