/** Account-owned Merkle publishing. The account always comes from auth, never the body.
 * Off unless the account turns it on: agentsam_user_ui_preferences.ui_preferences_json.$.merkle.publish */
import { merkleSnapshotStorageKey } from '../../../../packages/agentsam-repository/src/merkle/persistence.js';

const MAX_BYTES = 40 * 1024 * 1024;
const answer = (payload, status = 200) => Response.json(payload, { status, headers: { 'cache-control': 'no-store' } });
const text = (value, max = 300) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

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

  const raw = await request.text();
  if (raw.length > MAX_BYTES) return answer({ ok: false, error: 'snapshot_too_large' }, 413);
  let body; try { body = JSON.parse(raw); } catch { return answer({ ok: false, error: 'invalid_json' }, 400); }
  const snapshot = body?.snapshot;
  const repository = text(body?.repository_id);
  if (!repository || !text(snapshot?.rootHash) || !Array.isArray(snapshot?.entries)) {
    return answer({ ok: false, error: 'snapshot_and_repository_required' }, 400);
  }
  const git = body.git || {};
  const snapshotId = `mrs_${(await sha256Hex([accountId, repository, snapshot.rootHash].join('\0'))).slice(0, 32)}`;
  const known = await env.DB.prepare(
    'SELECT snapshot_id FROM agentsam_fs_merkle_snapshots WHERE snapshot_id=? AND account_id=?').bind(snapshotId, accountId).first();
  if (known) return answer({ ok: true, snapshot_id: snapshotId, created: false });

  const parent = await env.DB.prepare(
    `SELECT snapshot_id, graph_generation FROM agentsam_fs_merkle_snapshots
      WHERE account_id=? AND capture_source_ref=? AND status='ready' ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .bind(accountId, repository).first();
  const repo = await env.DB.prepare(
    `SELECT id FROM code_repositories WHERE account_id=?1 AND (lower(id)=lower(?2) OR lower(provider||':'||repo_full_name)=lower(?2)) LIMIT 1`)
    .bind(accountId, repository).first();

  const manifest = JSON.stringify(snapshot);
  const key = merkleSnapshotStorageKey({ accountId, repositoryId: repository, snapshotId });
  await env.COMMUNICATIONS.put(key, manifest, { httpMetadata: { contentType: 'application/json' } });

  const now = Math.floor(Date.now() / 1000);
  const stats = snapshot.stats || {};
  const sha = text(git.commit, 64);
  const insert = env.DB.prepare(
    `INSERT INTO agentsam_fs_merkle_snapshots (
       snapshot_id, account_id, repository_id, snapshot_kind, root_hash, manifest_hash,
       git_object_format, git_native_commit_sha, git_branch, working_tree_dirty,
       parent_snapshot_id, graph_generation, capture_source_kind, capture_source_provider, capture_source_ref,
       capture_kind, policy_hash, storage_mode, storage_provider, storage_namespace, storage_key,
       entry_count, file_count, directory_count, symlink_count, total_bytes,
       status, created_at, completed_at, persisted_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'repository',?,?,'agent',?,'external','r2','COMMUNICATIONS',?,?,?,?,?,?,'ready',?,?,?)
     ON CONFLICT(snapshot_id) DO NOTHING`)
    .bind(snapshotId, accountId, repo?.id ?? null,
      git.dirty ? 'working_tree' : sha ? 'git_commit' : 'filesystem',
      snapshot.rootHash, `sha256:${await sha256Hex(manifest)}`,
      sha ? (sha.length === 64 ? 'sha256' : 'sha1') : null, sha, text(git.branch), git.dirty ? 1 : 0,
      parent?.snapshot_id ?? null, parent ? Number(parent.graph_generation) + 1 : 0,
      repository.split(':')[0] || 'local', repository, text(snapshot.policyHash), key,
      snapshot.entries.length, count(stats.files), count(stats.directories), count(stats.symlinks), count(stats.bytes),
      now, now, now);
  const writes = [insert];
  if (parent) writes.push(env.DB.prepare(
    `INSERT OR IGNORE INTO agentsam_fs_merkle_edges (account_id, child_snapshot_id, parent_snapshot_id, edge_kind)
     VALUES (?,?,?,'parent')`).bind(accountId, snapshotId, parent.snapshot_id));
  await env.DB.batch(writes);
  return answer({ ok: true, snapshot_id: snapshotId, parent_snapshot_id: parent?.snapshot_id ?? null, created: true }, 201);
}
