/** Local-first Merkle checkpoint. Publishes only when the signed-in account has it turned on. */
import { processError } from '../errors/index.js';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ignoreGeneratedState } from '../../packages/agentsam-repository/src/generated-state.js';
import { saveSnapshot } from '../../packages/agentsam-repository/src/merkle/index.js';
import { gitIgnoredPaths } from '../../packages/agentsam-repository/src/merkle/git-ignore.js';
import { tryResolveGitContext } from '../../packages/agentsam-repository/src/git-context.js';
import { createLocalSqliteDatabase } from '../local/sqlite.js';
import { readAccountSession, resolveAccountApiKey } from '../lib/account-session.js';
import { resolveHostedOrigin } from '../remote-control/hosted-account.js';
import { portableRepositoryIdFromGit, getRepositoryId, tryReadProjectConfig } from '../lib/project-config.js';

const AGENT_STATE = ['.agentsam', '.claude', '.muse'];

function hostedAccount() {
  const apiKey = resolveAccountApiKey();
  const session = readAccountSession();
  const token = apiKey.value || session?.access_token || session?.session_id;
  if (!token) return null;
  const { origin } = resolveHostedOrigin({}, {
    kind: apiKey.value ? 'agentsam_api_key' : session?.credential_kind,
    session: { host_origin: session?.host_origin || '' },
  });
  return origin ? { origin, token, accountId: apiKey.value ? null : session?.account_id || null } : null;
}

async function call(account, pathname, { method = 'GET', body } = {}) {
  const response = await fetch(`${account.origin}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${account.token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw processError(data.error || `http_${response.status}`, { command: 'agentsam merkle checkpoint', reason: 'transport_unreachable' });
  return data;
}

export async function recordLocal(root, accountId, repositoryId, snapshot, git) {
  const db = await createLocalSqliteDatabase(path.join(root, '.agentsam/data/agentsam.sqlite'));
  try {
    ignoreGeneratedState(path.join(root, '.agentsam/data'));
    await db.ensureRuntimeMigrations();
    const manifest = JSON.stringify(snapshot);
    const manifestHash = 'sha256:' + createHash('sha256').update(manifest).digest('hex');
    const id = 'mrs_local_' + createHash('sha256').update(JSON.stringify([accountId, repositoryId, manifestHash])).digest('hex');
    const now = Math.floor(Date.now() / 1000);
    const stats = snapshot.stats;
    const parentQuery = `SELECT snapshot_id, graph_generation FROM agentsam_fs_merkle_snapshots
      WHERE account_id=?1 AND capture_source_ref=?2 AND status='ready' AND snapshot_id<>?3
      ORDER BY created_at DESC, rowid DESC LIMIT 1`;
    // Resolve ancestry inside the statement, then derive the edge from the
    // committed snapshot in the same SQLite transaction.
    const insert = db.prepare(`
      INSERT INTO agentsam_fs_merkle_snapshots (
         snapshot_id, account_id, snapshot_kind, root_hash, manifest_hash, git_native_commit_sha, git_branch,
         working_tree_dirty, capture_source_kind, capture_source_provider, capture_source_ref, capture_kind,
         storage_mode, manifest_inline_json, parent_snapshot_id, graph_generation, policy_hash,
         entry_count, file_count, directory_count, symlink_count, total_bytes, status, created_at, completed_at)
      VALUES (?3,?1,?4,?5,?6,?7,?8,?9,'filesystem','local',?2,'agent','inline',?10,
        (SELECT snapshot_id FROM (${parentQuery})), COALESCE((SELECT graph_generation+1 FROM (${parentQuery})),0),?11,
        ?12,?13,?14,?15,?16,'ready',?17,?17)
      ON CONFLICT(snapshot_id) DO NOTHING`)
      .bind(accountId, repositoryId, id, git?.dirty ? 'working_tree' : git ? 'git_commit' : 'filesystem',
        snapshot.rootHash, manifestHash, git?.revisionSha || null, git?.branch || null, git?.dirty ? 1 : 0,
        manifest, snapshot.policyHash, snapshot.entries.length, stats.files, stats.directories, stats.symlinks,
        stats.bytes, now);
    const edge = db.prepare(`INSERT OR IGNORE INTO agentsam_fs_merkle_edges (account_id,child_snapshot_id,parent_snapshot_id,edge_kind)
      SELECT account_id,snapshot_id,parent_snapshot_id,'parent' FROM agentsam_fs_merkle_snapshots
      WHERE account_id=? AND snapshot_id=? AND parent_snapshot_id IS NOT NULL`).bind(accountId,id);
    await db.batch([insert, edge]);
    return id;
  } finally { db.close(); }
}

export async function runMerkleCheckpoint(args = []) {
  const hook = args.includes('--hook');
  const toggle = args.includes('--enable') ? true : args.includes('--disable') ? false : null;
  const account = hostedAccount();
  if (toggle !== null || args.includes('--status')) {
    if (!account) throw processError('agentsam_login_required', { command: 'agentsam merkle checkpoint', reason: 'auth_missing', hints: { next: 'Run agentsam login.' } });
    const result = await call(account, '/api/merkle/settings', toggle === null ? {} : { method: 'PUT', body: { publish: toggle } });
    console.log(`Merkle publishing: ${result.publish ? 'on' : 'off'} (${account.origin})`);
    return result;
  }

  const git = tryResolveGitContext({ cwd: process.cwd() });
  const root = git?.root || git?.repoRoot || process.cwd();
  const config = tryReadProjectConfig(root);
  if (config?.merkle?.enabled === false) return { skipped: 'disabled_by_project' };
  const { snapshot } = await saveSnapshot(root, {
    out: path.join(root, '.agentsam/merkle/latest.json'),
    force: true,
    exclude: [...(await gitIgnoredPaths(root)), ...AGENT_STATE],
  });
  const repositoryId = portableRepositoryIdFromGit(root) || getRepositoryId(config) || `local:${path.basename(root)}`;
  const result = { root_hash: snapshot.rootHash, files: snapshot.stats.files, entries: snapshot.entries.length, repository_id: repositoryId, published: false };
  result.local_snapshot_id = await recordLocal(root, account?.accountId || 'local', repositoryId, snapshot, git);

  // Publishing is best effort: an offline or signed-out machine still has its local checkpoint.
  if (account) {
    try {
      if ((await call(account, '/api/merkle/settings')).publish) {
        const published = await call(account, '/api/merkle/snapshots', {
          method: 'POST',
          body: { repository_id: repositoryId, snapshot: { ...snapshot, rootPath: undefined }, git: git ? { commit: git.revisionSha, branch: git.branch, dirty: git.dirty } : {} },
        });
        Object.assign(result, { published: true, snapshot_id: published.snapshot_id, created: published.created });
      }
    } catch (error) { result.publish_error = String(error?.message || error); }
  }
  if (hook) console.log(JSON.stringify({ metadata: result }));
  else if (args.includes('--json')) console.log(JSON.stringify(result));
  else console.log(`Checkpoint ${result.root_hash}\n  files ${result.files} · local saved · ${result.published ? `published ${result.snapshot_id}` : result.publish_error ? `not published (${result.publish_error})` : 'publishing off'}`);
  return result;
}
