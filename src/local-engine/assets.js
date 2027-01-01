import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const ASSET_MANIFEST_SCHEMA = 'agentsam.local-model-assets.v1';
export function agentsamHome(env = process.env) {
  const configured = String(env.AGENTSAM_HOME || '').trim();
  return configured ? path.resolve(configured.replace(/^~(?=\/|$)/, os.homedir())) : path.join(os.homedir(), '.agentsam');
}
export function assetManifestPath(env = process.env) { return path.join(agentsamHome(env), 'models', 'manifest.v1.json'); }
function safeStat(file) { try { return fs.statSync(file); } catch { return null; } }
function fileId(stat) { return stat ? `${stat.dev}:${stat.ino}` : null; }
export function readAssetManifest(env = process.env) {
  const file = assetManifestPath(env);
  if (!fs.existsSync(file)) return { schema_version: ASSET_MANIFEST_SCHEMA, generated_at: null, assets: [] };
  try { const parsed = JSON.parse(fs.readFileSync(file, 'utf8')); return parsed?.schema_version === ASSET_MANIFEST_SCHEMA ? parsed : { schema_version: ASSET_MANIFEST_SCHEMA, generated_at: null, assets: [] }; } catch { return { schema_version: ASSET_MANIFEST_SCHEMA, generated_at: null, assets: [] }; }
}
function writeManifest(manifest, env = process.env) {
  const file = assetManifestPath(env); fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`; fs.writeFileSync(temp, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(temp, file); return file;
}
export function adoptAsset(file, metadata = {}, options = {}) {
  const absolute = path.resolve(file); const stat = safeStat(absolute);
  if (!stat || !stat.isFile()) throw new Error(`model asset is not a regular file: ${absolute}`);
  const env = options.env || process.env; const manifest = readAssetManifest(env);
  const asset = { id: metadata.id || crypto.createHash('sha256').update(`${absolute}:${stat.size}:${stat.mtimeMs}`).digest('hex').slice(0, 16), engine_id: metadata.engine_id || null, model: metadata.model || path.basename(absolute), format: metadata.format || path.extname(absolute).slice(1) || 'unknown', canonical_path: absolute, reference: 'external', size_bytes: stat.size, file_id: fileId(stat), digest: metadata.digest || null, seen_at: new Date().toISOString() };
  const assets = manifest.assets.filter((row) => row.canonical_path !== absolute); assets.push(asset);
  const next = { ...manifest, schema_version: ASSET_MANIFEST_SCHEMA, generated_at: new Date().toISOString(), assets }; const manifestPath = writeManifest(next, env);
  return { asset, manifest_path: manifestPath, copied: false };
}
export function auditAssets(options = {}) {
  const env = options.env || process.env; const manifest = readAssetManifest(env);
  const assets = manifest.assets.map((asset) => { const stat = safeStat(asset.canonical_path); return { ...asset, exists: Boolean(stat), current_size_bytes: stat?.size || null, current_file_id: fileId(stat), stale: !stat || stat.size !== asset.size_bytes }; });
  const byFile = new Map(); for (const asset of assets) if (asset.file_id) byFile.set(asset.file_id, [...(byFile.get(asset.file_id) || []), asset.id]);
  return { schema_version: ASSET_MANIFEST_SCHEMA, generated_at: new Date().toISOString(), root: path.join(agentsamHome(env), 'models'), assets, discovered: discoverModelAssets({ env }), duplicates: [...byFile.entries()].filter(([, ids]) => ids.length > 1).map(([file_id, ids]) => ({ file_id, asset_ids: ids })) };
}

// Discover retained Ollama weights even when the service and binary are absent.
// Manifest digests are provenance claims, not verified hashes. Size and format
// checks do not assert that an inference runtime can load the model.
function readSmallJson(file) {
  const stat = safeStat(file);
  if (!stat?.isFile() || stat.size > 1024 * 1024) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function weightFormat(file) {
  let fd;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size < 8) return null;
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(9);
    if (fs.readSync(fd, head, 0, head.length, 0) < 9) return null;
    if (head.subarray(0, 4).toString('ascii') === 'GGUF') return 'gguf';
    const length = head.readBigUInt64LE(0);
    if (head[8] === 123 && length > 1n && length <= BigInt(stat.size - 8)) return 'safetensors';
    return null;
  } catch { return null; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function* walkFiles(root, maxDepth = 7, maxEntries = 10000) {
  let remaining = maxEntries;
  function* walk(dir, depth) {
    if (depth > maxDepth || remaining <= 0) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (--remaining < 0) return;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) yield* walk(file, depth + 1);
      else if (entry.isFile() || entry.isSymbolicLink()) yield file;
    }
  }
  yield* walk(root, 0);
}

export function ollamaModelsRoot(env = process.env) {
  return env.OLLAMA_MODELS ? path.resolve(env.OLLAMA_MODELS) : path.join(env.HOME || env.USERPROFILE || os.homedir(), '.ollama', 'models');
}

export function discoverOllamaAssets({ env = process.env } = {}) {
  const root = ollamaModelsRoot(env);
  const manifests = path.join(root, 'manifests');
  const assets = [];
  for (const file of walkFiles(manifests, 6, 5000)) {
    const manifest = readSmallJson(file);
    if (!Array.isArray(manifest?.layers)) continue;
    const rows = [manifest.config, ...manifest.layers];
    const validLayer = row => {
      if (!row || !/^sha256:[a-f0-9]{64}$/.test(row.digest) || !Number.isSafeInteger(row.size) || row.size < 0) return false;
      const stat = safeStat(path.join(root, 'blobs', row.digest.replace(':', '-')));
      return stat?.isFile() === true && stat.size === row.size;
    };
    const complete = rows.every(validLayer);
    const relative = path.relative(manifests, file).split(path.sep);
    const model = relative.slice(0, -1).join('/') + ':' + relative.at(-1);
    for (const row of manifest.layers.filter(row => row?.mediaType === 'application/vnd.ollama.image.model')) {
      if (!/^sha256:[a-f0-9]{64}$/.test(row.digest || '')) continue;
      const canonical_path = path.join(root, 'blobs', row.digest.replace(':', '-'));
      const format = weightFormat(canonical_path);
      assets.push({ engine_id: 'ollama', model, canonical_path, format, size_bytes: safeStat(canonical_path)?.size ?? null,
        source: 'ollama-manifest', manifest_path: file, declared_digest: row.digest,
        validation: complete && format === 'gguf' ? 'manifest_sizes_and_gguf_header' : 'incomplete_or_unrecognized',
        digest_verified: false, runtime_compatible: null });
    }
  }
  return assets;
}

export function discoverModelAssets({ env = process.env } = {}) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const roots = [
    path.join(agentsamHome(env), 'models'),
    env.HF_HUB_CACHE || path.join(env.HF_HOME || path.join(home, '.cache', 'huggingface'), 'hub'),
    path.join(home, '.cache', 'llama.cpp'),
    ...(env.AGENTSAM_MODEL_ROOTS || '').split(path.delimiter).filter(Boolean),
  ];
  const assets = discoverOllamaAssets({ env });
  const seen = new Set(assets.map(asset => asset.canonical_path));
  for (const root of new Set(roots.map(root => path.resolve(root)))) {
    for (const file of walkFiles(root)) {
      if (!/\.(gguf|safetensors)$/i.test(file)) continue;
      let canonical_path;
      try { canonical_path = fs.realpathSync(file); } catch { continue; }
      if (seen.has(canonical_path)) continue;
      seen.add(canonical_path);
      const format = weightFormat(canonical_path);
      assets.push({ engine_id: null, model: path.basename(file), canonical_path, format,
        size_bytes: safeStat(canonical_path)?.size ?? null, source: 'configured_model_root', discovered_path: file,
        validation: format ? 'header_only' : 'unrecognized', digest_verified: false, runtime_compatible: null });
    }
  }
  return assets;
}
