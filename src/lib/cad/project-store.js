import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalizeCadProject, isCadProjectV2 } from './project-v2.js';

/**
 * Canonical CAD project store. Every revision written is a cad.project.v2
 * document; a legacy v1 editable document is accepted at save and migrated
 * losslessly, and a v1 revision file written before canonicalization is
 * migrated on read. Revision numbering and history are preserved.
 *
 * Hash semantics: content_hash is always sha256(JSON.stringify(project))
 * over the canonical v2 document returned. A legacy revision's stored hash
 * is verified against its stored v1 document before migration and returned
 * as legacy_content_hash; the returned content_hash covers the migrated v2.
 */
export const projectHash = p => createHash('sha256').update(JSON.stringify(p)).digest('hex');

export function migrateStoredRow(row) {
  if (row.content_hash !== projectHash(row.project)) throw new Error('revision_digest_mismatch');
  if (isCadProjectV2(row.project)) return row;
  const project = canonicalizeCadProject(row.project, { revision: row.revision });
  return {
    ...row,
    project,
    content_hash: projectHash(project),
    legacy_content_hash: row.content_hash,
    migrated_from: 'cad.project.v1',
  };
}

// Immutable revision files plus one atomically replaced pointer. Single host; no distributed claims.
export class FileProjectStore {
  constructor(root) { this.root = path.resolve(root); }
  dir(id) {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('invalid_project_id');
    return path.join(this.root, id);
  }
  async read(id, revision) {
    const d = this.dir(id);
    let r = revision;
    if (r == null) r = JSON.parse(fs.readFileSync(path.join(d, 'head.json'), 'utf8')).revision;
    if (!Number.isSafeInteger(r) || r < 1) throw new Error('invalid_revision');
    return migrateStoredRow(JSON.parse(fs.readFileSync(path.join(d, r + '.json'), 'utf8')));
  }
  async save(project, expectedRevision, message = 'Saved project') {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
      throw new Error('expected_revision_required');
    const canonical = canonicalizeCadProject(project, { revision: expectedRevision + 1 });
    const d = this.dir(canonical.id);
    fs.mkdirSync(d, { recursive: true });
    const lock = path.join(d, 'write.lock');
    let fd;
    try { fd = fs.openSync(lock, 'wx'); } catch { throw new Error('project_busy'); }
    try {
      let revision = 0;
      try { revision = (await this.read(canonical.id)).revision; }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (revision !== expectedRevision) throw new Error('revision_conflict');
      const row = {
        project: canonical,
        revision: expectedRevision + 1,
        content_hash: projectHash(canonical),
        message,
        created_at: Math.floor(Date.now() / 1000),
      };
      fs.writeFileSync(path.join(d, row.revision + '.json'), JSON.stringify(row), { flag: 'wx' });
      const tmp = path.join(d, randomUUID() + '.tmp');
      fs.writeFileSync(tmp, JSON.stringify({ revision: row.revision }));
      fs.renameSync(tmp, path.join(d, 'head.json'));
      return row;
    } finally { fs.closeSync(fd); fs.unlinkSync(lock); }
  }
  async restore(id, revision, expectedRevision) {
    const past = await this.read(id, revision);
    return this.save(past.project, expectedRevision, 'Restored revision ' + revision);
  }
}
