import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { saveSnapshot } from '../../packages/agentsam-repository/src/merkle/snapshot.js';

const root = await fs.realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));
const directory = path.join(root, '.agentsam/merkle');
const configPath = path.join(directory, 'autonomous.json');
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const envelope = JSON.parse(raw);
if (envelope.hook !== 'session_end') throw new Error('unsupported_merkle_checkpoint_event');
let config;
try {
  const stat = await fs.lstat(configPath);
  if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077))) throw new Error('merkle_checkpoint_config_not_private');
  config = JSON.parse(await fs.readFile(configPath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
if (!config?.enabled) {
  console.log(JSON.stringify({ metadata: { merkle_checkpoint: 'not_enabled', persistence: 'local_only' } }));
} else {
  if (config.schema !== 'agentsam.merkle.autonomous.v1' || typeof config.account_id !== 'string' || !config.account_id.trim()) throw new Error('merkle_checkpoint_account_required');
  const accountNamespace = createHash('sha256').update(config.account_id).digest('hex');
  const checkpointDir = path.join(directory, 'checkpoints', accountNamespace);
  await fs.mkdir(checkpointDir, { recursive: true, mode: 0o700 });
  if (await fs.realpath(checkpointDir) !== checkpointDir) throw new Error('merkle_checkpoint_directory_redirected');
  const limit = config.max_checkpoints ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('merkle_checkpoint_limit_invalid');
  const existing = (await fs.readdir(checkpointDir)).filter(name => name.endsWith('.json'));
  if (existing.length >= limit) {
    console.log(JSON.stringify({ metadata: { merkle_checkpoint: 'capacity_reached', persistence: 'local_only', limit } }));
    process.exit(0);
  }
  const output = path.join(checkpointDir, randomUUID() + '.json');
  const { snapshot } = await saveSnapshot(root, {
    out: output, signal: AbortSignal.timeout(20000),
    exclude: ['.muse', '.agentsam/data', '.agentsam/evidence', '.agentsam/knowledge', '.env', '.env.local', '.env.production', '.cache', 'target', ...(config.exclude || [])],
  });
  // Metadata is a local capture observation, not a published proof or CI pass.
  console.log(JSON.stringify({ metadata: { merkle_checkpoint: 'captured', persistence: 'local_only',
    account_namespace: accountNamespace, root_hash: snapshot.rootHash, policy_hash: snapshot.policyHash,
    manifest_name: path.basename(output), full_ci_verified: false } }));
}
