/** Account-owned Merkle publishing. The account always comes from auth, never the body.
 * Off unless the account turns it on: agentsam_user_ui_preferences.ui_preferences_json.$.merkle.publish */
import { validateSnapshot } from '../../../../packages/agentsam-repository/src/merkle/validate.js';
import { merkleSnapshotStorageKey } from '../../../../packages/agentsam-repository/src/merkle/persistence.js';

const MAX_BYTES = 40 * 1024 * 1024;
const answer = (payload, status = 200) => Response.json(payload, { status, headers: { 'cache-control': 'no-store' } });
const text = (value, max = 300) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
// Limit UTF-8 bytes before JSON parsing, not just JS string characters.
async function readBoundedBody(request) {
  if (Number(request.headers.get('content-length')) > MAX_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let raw = '', bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return raw + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) { await reader.cancel(); return null; }
      raw += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function publishEnabled(env, accountId) {
  const row = await env.DB.prepare(
    `SELECT json_extract(ui_preferences_json,'$.merkle.publish') AS publish
       FROM agentsam_user_ui_preferences WHERE account_id=? LIMIT 1`).bind(accountId).first();
  return Number(row?.publish) === 1;
}

export async function handleMerkle(request, env, accountId) {
  if (!accountId) return answer({ ok: false, error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  if (request.method !== 'GET' && origin && origin !== url.origin) return answer({ ok: false, error: 'origin_not_allowed' }, 403);

  if (url.pathname === '/api/merkle/settings') {
    if (request.method === 'PUT') {
      const input = await request.json().catch(() => null);
      if (typeof input?.publish !== 'boolean') return answer({ ok: false, error: 'publish_boolean_required' }, 400);
      await env.DB.prepare(
        `INSERT INTO agentsam_user_ui_preferences (account_id, ui_preferences_json, updated_at)
         VALUES (?1, json_object('merkle', json_object('publish', json(?2))), unixepoch())
         ON CONFLICT(account_id) DO UPDATE SET
           ui_preferences_json=json_set(ui_preferences_json,'$.merkle',json_object('publish', json(?2))),
           updated_at=unixepoch()`).bind(accountId, input.publish ? 'true' : 'false').run();
    } else if (request.method !== 'GET') return answer({ ok: false, error: 'method_not_allowed' }, 405);
    return answer({ ok: true, publish: await publishEnabled(env, accountId) });
  }

  if (url.pathname !== '/api/merkle/snapshots' || request.method !== 'POST') return answer({ ok: false, error: 'not_found' }, 404);
  if (!(await publishEnabled(env, accountId))) return answer({ ok: false, error: 'merkle_publish_disabled' }, 403);
  if (!env.COMMUNICATIONS) return answer({ ok: false, error: 'storage_unavailable' }, 503);

  let raw;
  try { raw = await readBoundedBody(request); } catch { return answer({ ok: false, error: 'invalid_json' }, 400); }
  if (raw === null) return answer({ ok: false, error: 'snapshot_too_large' }, 413);
  let body; try { body = JSON.parse(raw); } catch { return answer({ ok: false, error: 'invalid_json' }, 400); }
  const repository = text(body?.repository_id);
  if (!repository || repository !== body.repository_id || repository.includes('\0')) return answer({ ok: false, error: 'snapshot_and_repository_required' }, 400);
  let snapshot;
  // Canonically verify tree structure, directory hashes, policy and counts.
  // File bytes and native Git objects are not uploaded or independently verified.
  try { snapshot = validateSnapshot(body?.snapshot, { portable: true }); }
  catch { return answer({ ok: false, error: 'invalid_merkle_manifest' }, 400); }
  const git = body.git ?? {};
  if (typeof git !== 'object' || Array.isArray(git) ||
      (git.commit != null && (typeof git.commit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(git.commit))) ||
      (git.branch != null && (typeof git.branch !== 'string' || git.branch.length > 300)) ||
      (git.dirty != null && typeof git.dirty !== 'boolean')) return answer({ ok: false, error: 'invalid_git_observation' }, 400);
  const manifest = JSON.stringify(snapshot);
  const manifestHash = 'sha256:' + await sha256Hex(manifest);
  const observedGit = { commit: git.commit ?? null, branch: git.branch ?? null, dirty: git.dirty ?? null };
  // Include exact manifest and observed provenance in identity. Identical retries
  // cannot overwrite different bytes even if another request races the DB insert.
  const snapshotId = 'mrs_' + await sha256Hex(JSON.stringify([accountId, repository, manifestHash, observedGit]));
  const lookup = () => env.DB.prepare(
    'SELECT snapshot_id, parent_snapshot_id FROM agentsam_fs_merkle_snapshots WHERE snapshot_id=? AND account_id=?').bind(snapshotId, accountId).first();
  const known = await lookup();
  if (known) return answer({ ok: true, snapshot_id: known.snapshot_id, parent_snapshot_id: known.parent_snapshot_id,
    created: false, verification_scope: 'manifest_structure_only' });
  const parent = await env.DB.prepare(
    `SELECT snapshot_id, graph_generation FROM agentsam_fs_merkle_snapshots
      WHERE account_id=? AND capture_source_ref=? AND status='ready' ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .bind(accountId, repository).first();
  const repo = await env.DB.prepare(
    `SELECT id FROM code_repositories WHERE account_id=?1 AND (lower(id)=lower(?2) OR lower(provider||':'||repo_full_name)=lower(?2)) LIMIT 1`)
    .bind(accountId, repository).first();
  const key = merkleSnapshotStorageKey({ accountId, repositoryId: repository, snapshotId });
  await env.COMMUNICATIONS.put(key, manifest, { httpMetadata: { contentType: 'application/json' } });
  const now = Math.floor(Date.now() / 1000);
  const stats = snapshot.stats;
  const metadata = JSON.stringify({ git_observation: observedGit, verification_scope: 'manifest_structure_only',
    git_identity_verified: false, file_bytes_verified: false });
  const insert = env.DB.prepare(
    `INSERT INTO agentsam_fs_merkle_snapshots (
       snapshot_id, account_id, repository_id, snapshot_kind, root_hash, manifest_hash,
       git_object_format, git_native_commit_sha, git_branch, working_tree_dirty,
       parent_snapshot_id, graph_generation, capture_source_kind, capture_source_provider, capture_source_ref,
       capture_kind, policy_hash, storage_mode, storage_provider, storage_namespace, storage_key,
       entry_count, file_count, directory_count, symlink_count, total_bytes,
       status, metadata_json, created_at, completed_at, persisted_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'repository',?,?,'agent',?,'external','r2','COMMUNICATIONS',?,?,?,?,?,?,'ready',?,?,?,?)
     ON CONFLICT(snapshot_id) DO NOTHING`)
    .bind(snapshotId, accountId, repo?.id ?? null, 'agent_checkpoint', snapshot.rootHash, manifestHash,
      null, null, text(git.branch), git.dirty ? 1 : 0,
      parent?.snapshot_id ?? null, parent ? Number(parent.graph_generation) + 1 : 0,
      repository.split(':')[0] || 'local', repository, snapshot.policyHash, key,
      snapshot.entries.length, stats.files, stats.directories, stats.symlinks, stats.bytes,
      metadata, now, now, now);
  // Only use the committed row for parent edge creation, including racing retries.
  const edge = env.DB.prepare(
    `INSERT OR IGNORE INTO agentsam_fs_merkle_edges (account_id, child_snapshot_id, parent_snapshot_id, edge_kind)
     SELECT account_id, snapshot_id, parent_snapshot_id, 'parent' FROM agentsam_fs_merkle_snapshots
     WHERE account_id=? AND snapshot_id=? AND parent_snapshot_id IS NOT NULL`).bind(accountId, snapshotId);
  const results = await env.DB.batch([insert, edge]);
  const saved = await lookup();
  if (!saved) return answer({ ok: false, error: 'snapshot_index_unavailable' }, 503);
  const created = results?.[0]?.meta?.changes !== 0;
  return answer({ ok: true, snapshot_id: saved.snapshot_id, parent_snapshot_id: saved.parent_snapshot_id,
    created, verification_scope: 'manifest_structure_only' }, created ? 201 : 200);
}
