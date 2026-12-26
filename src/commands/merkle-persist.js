import { processError, usageError } from '../errors/index.js';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { readSnapshot } from '../../packages/agentsam-repository/src/merkle/snapshot.js';
import { studioRequest } from '../remote-control/studio-client.js';
import { getRepositoryId, portableRepositoryIdFromGit, tryReadProjectConfig } from '../lib/project-config.js';
import {
  buildMerklePersistencePlan,
  persistMerkleSnapshotCloudflare,
  resolveWranglerMerklePersistence,
} from '../../packages/agentsam-repository/src/merkle/cloudflare-persistence.js';

function value(args, index, flag) {
  const next = args[index + 1];
  if (!next || next.startsWith('--')) throw usageError(`Missing value for ${flag}`, { command: 'agentsam merkle persist', stage: 'validate' });
  return next;
}

export function printMerklePersistHelp() {
  console.log(`
  agentsam merkle persist <snapshot.json> — publish a saved Merkle snapshot through host bindings

  --storage-account <id>     Explicit account selecting operator-managed storage (must match verified identity)
  --wrangler-config <file>    Worker config containing explicitly selected private R2 and optionally D1
  --capture-kind <kind>       deploy|manual|agent|index (default manual)
  --connection-id <id>        Execution provenance for non-deploy captures
  --runtime-lease-id <id>     Alternative execution provenance for non-deploy captures
  --deployment-id <id>        Optional deployment linkage (recorded in metadata_json)
  --parent-snapshot-id <id>   Parent snapshot in this account's Merkle DAG (adds the parent edge)
  --worker-version <id>       Optional provider worker version linkage
  --reference-label <label>   Optional human/audit label
  --source <source>           github|gitlab|bitbucket|local|upload (default local)
  --prefix <prefix>           Object prefix (default agentsam_fs_merkle_snapshots)
  --r2-binding <name>         Logical R2 role (explicit private destination required)
  --d1-binding <name>         Logical D1 role (default DB)
  --environment <name>        Wrangler environment
  --wrangler-bin <path>       Wrangler executable (default WRANGLER_BIN or wrangler)
  --r2-only                   Upload object without indexing in D1
  --dry-run                   Verify identity, private storage policy and emit plan without writes
  --json                      Machine-readable output

  CLI ownership comes from live authenticated AgentSam account context, while repository identity is
  derived from Git/provider identity (with the committed project manifest as local fallback).
  Programmatic hosts pass account_id + repository_id directly to the persistence plan. Physical
  bucket/database names come from Wrangler bindings, so customer installs keep WEBSITE_ASSETS/DB
  while selecting their own storage resources. This is an explicit operator-managed
  storage path, not a hosted tenant upload endpoint. Never pass platform bindings to customers.
  A private ~/.agentsam/merkle/storage.json allowlist is required (see protocol/MERKLE_PERSISTENCE_V2.md).
`);
}

function parse(args) {
  if (!args.length || args.includes('--help') || args.includes('-h')) return { help: true };
  const opts = {
    snapshotPath: '', json: false, dryRun: false, r2Only: false,
    captureKind: 'manual', source: 'local', r2Binding: 'WEBSITE_ASSETS', d1Binding: 'DB',
    storagePrefix: 'agentsam_fs_merkle_snapshots',
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-') && !opts.snapshotPath) { opts.snapshotPath = arg; continue; }
    if (arg === '--json') { opts.json = true; continue; }
    if (arg === '--dry-run') { opts.dryRun = true; continue; }
    if (arg === '--r2-only') { opts.r2Only = true; continue; }
    const map = {
      '--wrangler-config': 'wranglerConfig', '--storage-account': 'storageAccount',
      '--capture-kind': 'captureKind', '--connection-id': 'connectionId', '--runtime-lease-id': 'runtimeLeaseId',
      '--deployment-id': 'deploymentId', '--worker-version': 'workerVersionId', '--reference-label': 'referenceLabel', '--parent-snapshot-id': 'parentSnapshotId',
      '--source': 'source', '--prefix': 'storagePrefix', '--r2-binding': 'r2Binding', '--d1-binding': 'd1Binding',
      '--environment': 'environment', '--wrangler-bin': 'wranglerBin', '--root': 'root',
    };
    if (map[arg]) { opts[map[arg]] = value(args, i, arg); i += 1; continue; }
    throw usageError(`Unknown merkle persist option: ${arg}`, { command: 'agentsam merkle persist', stage: 'validate' });
  }
  if (!opts.snapshotPath) throw usageError('snapshot_file_required', { command: 'agentsam merkle persist', stage: 'validate' });
  if (!opts.wranglerConfig) throw usageError('explicit_wrangler_config_required', { command: 'agentsam merkle persist', stage: 'validate' });
  if (!opts.storageAccount) throw usageError('explicit_storage_account_required', { command: 'agentsam merkle persist', stage: 'validate' });
  opts.connectionId ||= process.env.AGENTSAM_CONNECTION_ID || '';
  opts.runtimeLeaseId ||= process.env.AGENTSAM_RUNTIME_LEASE_ID || '';
  return opts;
}

export function resolveMerklePersistenceIdentity(root, options = {}) {
  const session = options.session;
  const accountId = String(session?.account_id || '').trim();
  if (!accountId) throw processError('agentsam_login_required_for_merkle_persistence', { command: 'agentsam merkle persist', reason: 'auth_missing', hints: { next: 'Run agentsam login.' } });

  const projectConfig = options.projectConfig ?? tryReadProjectConfig(root);
  const gitRepositoryId = portableRepositoryIdFromGit(root);
  const repositoryId = gitRepositoryId || getRepositoryId(projectConfig);
  if (!repositoryId) throw processError('repository_identity_unresolved', { command: 'agentsam merkle persist', reason: 'precondition_failed' });

  return {
    accountId,
    repositoryId,
    repositoryIdentitySource: gitRepositoryId ? 'git' : 'project_manifest',
  };
}

export async function verifyMerkleStorageAccount(storageAccount, root, { contextLoader = () => studioRequest('/api/sdk/context?include=capabilities', { root, authorityMode: 'account' }) } = {}) {
  const context = await contextLoader();
  if (context?.authenticated !== true || context?.ok === false) throw processError('merkle_account_context_unverified', { command: 'agentsam merkle persist', reason: 'auth_invalid' });
  const accountId = String(context.account_id || context.account?.id || context.owner_account_id || '').trim();
  if (!accountId || accountId !== storageAccount) throw processError('merkle_storage_account_mismatch', { command: 'agentsam merkle persist', reason: 'permission_denied' });
  return { account_id: accountId };
}

// A private, machine-local operator policy explicitly registers physical
// destinations. A repository config or an authenticated account alone cannot
// opt a customer into writing platform storage.
export function authorizeMerkleStorage(accountId, wrangler, { policyPath = path.join(os.homedir(), '.agentsam/merkle/storage.json') } = {}) {
  let policy;
  try {
    const stat = fs.lstatSync(policyPath);
    if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077))) throw processError('not_private', { command: 'agentsam merkle persist', reason: 'permission_denied' });
    policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  } catch { throw processError('merkle_private_storage_policy_required', { command: 'agentsam merkle persist', reason: 'precondition_failed' }); }
  const allowed = policy?.schema === 'agentsam.merkle.storage.v1' && Array.isArray(policy.destinations) && policy.destinations.some(row =>
    row.account_id === accountId && row.config_path === wrangler.config_path &&
    (row.environment || null) === wrangler.environment && row.storage_bucket === wrangler.storage_bucket &&
    (row.database_name || null) === wrangler.database_name);
  if (!allowed) throw processError('merkle_storage_destination_not_authorized', { command: 'agentsam merkle persist', reason: 'permission_denied' });
}

export async function runMerklePersist(args = [], options = {}) {
  const opts = parse(args);
  if (opts.help) { printMerklePersistHelp(); return null; }
  const snapshotPath = path.resolve(opts.snapshotPath);
  const snapshot = await readSnapshot(snapshotPath);
  const root = path.resolve(opts.root || snapshot.rootPath || process.cwd());
  const session = await verifyMerkleStorageAccount(opts.storageAccount, root, options);
  const identity = resolveMerklePersistenceIdentity(root, { session });
  const wrangler = resolveWranglerMerklePersistence({
    configPath: opts.wranglerConfig,
    environment: opts.environment || null,
    r2Binding: opts.r2Binding,
    d1Binding: opts.d1Binding,
    r2Only: opts.r2Only,
  });
  authorizeMerkleStorage(identity.accountId, wrangler, options);
  const plan = buildMerklePersistencePlan({
    snapshot,
    root,
    accountId: identity.accountId,
    repositoryId: identity.repositoryId,
    source: identity.repositoryId.includes(':') && ['github', 'gitlab', 'bitbucket'].includes(identity.repositoryId.split(':')[0]) ? identity.repositoryId.split(':')[0] : opts.source,
    captureKind: opts.captureKind,
    connectionId: opts.connectionId,
    runtimeLeaseId: opts.runtimeLeaseId,
    deploymentId: opts.deploymentId,
    parentSnapshotId: opts.parentSnapshotId,
    workerVersionId: opts.workerVersionId,
    referenceLabel: opts.referenceLabel,
    storagePrefix: opts.storagePrefix,
    wrangler,
  });
  const result = persistMerkleSnapshotCloudflare({
    snapshotPath,
    snapshot,
    plan,
    wranglerBin: opts.wranglerBin,
    r2Only: opts.r2Only,
    dryRun: opts.dryRun,
  });
  if (options.quiet) return result;
  if (opts.json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else {
    console.log(`Persisted ${result.snapshot_id}${result.dry_run ? ' (dry run)' : ''}`);
    console.log(`  R2   ${result.binding} -> ${result.storage_bucket}/${result.storage_key}`);
    if (result.table) console.log(`  D1   ${result.database_binding} -> ${result.database_name}.${result.table}`);
  }
  return result;
}
