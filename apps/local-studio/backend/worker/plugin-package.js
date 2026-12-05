/**
 * Plugin packages: the ZIP behind "Download ZIP" and "Upload new version".
 * A package carries a plugin DEFINITION only (agentsam.plugin-package/v1, see
 * protocol/plugins). It never contains tokens, grants, tools rows or account data.
 * Uploading is limited to definitions the account owns; platform plugins are
 * versioned by the platform. Zip handling is dependency-free (stored on write,
 * stored or deflate-raw on read).
 */
import { ownedDefinition } from './custom-mcp.js';
import { invalidatePendingPluginOAuthStatesStatement } from './plugin-oauth-state-lifecycle.js';

export const PLUGIN_PACKAGE_SCHEMA = 'agentsam.plugin-package/v1';
export const PLUGIN_PACKAGE_FILE = 'agentsam-plugin.json';
const MAX_PACKAGE_BYTES = 1024 * 1024;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;
const KEY = /^[a-z0-9][a-z0-9._-]{1,119}$/;
const KINDS = ['mcp', 'api', 'oauth', 'native', 'webhook', 'database', 'storage', 'ai'];

function fail(code) { const e = new Error(code); e.code = code; throw e; }
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

let crcTable;
export function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** files: [{ name, data: Uint8Array }] -> Uint8Array (stored, no compression). */
export function zipStore(files) {
  const parts = []; const central = []; let offset = 0;
  const stamp = { time: 0, date: (46 << 9) | (1 << 5) | 1 }; // fixed so exports are reproducible
  for (const file of files) {
    const name = enc.encode(file.name); const data = file.data; const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(10, stamp.time, true); local.setUint16(12, stamp.date, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); entry.setUint16(4, 20, true); entry.setUint16(6, 20, true); entry.setUint16(8, 0x0800, true);
    entry.setUint16(12, stamp.time, true); entry.setUint16(14, stamp.date, true);
    entry.setUint32(16, crc, true); entry.setUint32(20, data.length, true); entry.setUint32(24, data.length, true);
    entry.setUint16(28, name.length, true); entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const centralSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0)); let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reads a zip into Map(name -> Uint8Array). Rejects encryption, zip64 and path escapes. */
export async function readZip(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 22) fail('plugin_package_invalid');
  if (bytes.length > MAX_PACKAGE_BYTES) fail('plugin_package_too_large');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) { if (view.getUint32(i, true) === 0x06054b50) { end = i; break; } }
  if (end < 0) fail('plugin_package_invalid');
  const count = view.getUint16(end + 10, true); let at = view.getUint32(end + 16, true);
  if (count > 64) fail('plugin_package_too_many_files');
  const files = new Map(); let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) fail('plugin_package_invalid');
    const flags = view.getUint16(at + 8, true), method = view.getUint16(at + 10, true);
    const compSize = view.getUint32(at + 20, true), size = view.getUint32(at + 24, true), nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true), commentLen = view.getUint16(at + 32, true), local = view.getUint32(at + 42, true);
    let name; try { name = dec.decode(bytes.subarray(at + 46, at + 46 + nameLen)); } catch { fail('plugin_package_invalid'); }
    at += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & 1) fail('plugin_package_encrypted');
    if (name.startsWith('/') || name.includes('..') || name.includes('\\')) fail('plugin_package_path_invalid');
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) fail('plugin_package_invalid');
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(dataStart, dataStart + compSize);
    if (raw.length !== compSize) fail('plugin_package_invalid');
    let data;
    if (method === 0) data = raw; else if (method === 8) data = await inflateRaw(raw); else fail('plugin_package_compression_unsupported');
    if (data.length !== size) fail('plugin_package_invalid');
    total += data.length; if (total > MAX_PACKAGE_BYTES * 4) fail('plugin_package_too_large');
    files.set(name, data);
  }
  return files;
}

const parseJson = (raw, fallback) => { try { const v = JSON.parse(raw || ''); return v ?? fallback; } catch { return fallback; } };

export function compareVersions(a, b) {
  const x = SEMVER.exec(a), y = SEMVER.exec(b);
  if (!x || !y) fail('plugin_version_invalid');
  for (let i = 1; i <= 3; i++) { const d = Number(x[i]) - Number(y[i]); if (d) return d < 0 ? -1 : 1; }
  return 0;
}

/** The ZIP for any plugin the account has installed. Definition only, no secrets. */
export async function exportPluginPackage(db, accountId, pluginId) {
  if (!/^plg_[a-z0-9]+$/i.test(String(pluginId))) fail('plugin_id_invalid');
  const row = await db.prepare(`SELECT p.* FROM agentsam_plugins p
    JOIN agentsam_plugin_installations i ON i.plugin_id=p.id AND i.account_id=? WHERE p.id=? LIMIT 1`)
    .bind(accountId, pluginId).first();
  if (!row) fail('plugin_installation_not_found');
  const config = parseJson(row.config_json, {});
  const manifest = {
    schema: PLUGIN_PACKAGE_SCHEMA,
    plugin_key: row.plugin_key,
    version: row.version || '1.0.0',
    display_name: row.display_name,
    description: row.description || null,
    plugin_kind: row.plugin_kind,
    transport: row.transport,
    endpoint_url: row.endpoint_url || null,
    auth_type: row.auth_type,
    capabilities: parseJson(row.capabilities_json, []).filter((v) => typeof v === 'string'),
    oauth_scopes: Array.isArray(config.oauth_scopes) ? config.oauth_scopes.filter((v) => typeof v === 'string') : [],
    oauth_resource: typeof config.oauth_resource === 'string' ? config.oauth_resource : null,
    exported_at: new Date().toISOString(),
  };
  const files = [{ name: PLUGIN_PACKAGE_FILE, data: enc.encode(JSON.stringify(manifest, null, 2) + '\n') }];
  return { filename: `${row.plugin_key}-${manifest.version}.zip`, bytes: zipStore(files), manifest };
}

/** Accepts a ZIP or a bare agentsam-plugin.json and returns the validated manifest. */
export async function parsePluginPackage(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) fail('plugin_package_empty');
  if (bytes.length > MAX_PACKAGE_BYTES) fail('plugin_package_too_large');
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  let text;
  try { text = dec.decode(isZip ? (await readZip(bytes)).get(PLUGIN_PACKAGE_FILE) ?? fail('plugin_package_manifest_missing') : bytes); }
  catch (error) { if (error?.code) throw error; fail('plugin_package_invalid'); }
  let m; try { m = JSON.parse(text); } catch { fail('plugin_package_manifest_invalid'); }
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.schema !== PLUGIN_PACKAGE_SCHEMA) fail('plugin_package_schema_unsupported');
  if (typeof m.plugin_key !== 'string' || !KEY.test(m.plugin_key)) fail('plugin_package_key_invalid');
  if (typeof m.version !== 'string' || !SEMVER.test(m.version)) fail('plugin_version_invalid');
  if (typeof m.display_name !== 'string' || !m.display_name.trim() || m.display_name.length > 80) fail('plugin_package_name_invalid');
  if (m.description != null && (typeof m.description !== 'string' || m.description.length > 400)) fail('plugin_package_description_invalid');
  if (!KINDS.includes(m.plugin_kind)) fail('plugin_package_kind_invalid');
  const list = (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length <= 200) && v.length <= 200) ? v : fail('plugin_package_list_invalid');
  return {
    plugin_key: m.plugin_key, version: m.version, display_name: m.display_name.trim(),
    description: m.description ? m.description.trim() : null, plugin_kind: m.plugin_kind,
    endpoint_url: m.endpoint_url ?? null,
    capabilities: list(m.capabilities ?? []), oauth_scopes: list(m.oauth_scopes ?? []),
    oauth_resource: typeof m.oauth_resource === 'string' ? m.oauth_resource : null,
  };
}

/**
 * Upload new version: only for a definition the account owns. The plugin key and endpoint
 * identify the plugin, so a package for a different one is rejected rather than creating
 * a second plugin; the version must move forward.
 */
export async function applyPluginVersion(env, accountId, pluginId, bytes) {
  const owned = await ownedDefinition(env.DB, accountId, pluginId);
  const incoming = await parsePluginPackage(bytes);
  const current = await env.DB.prepare('SELECT plugin_key, version, endpoint_url, config_json FROM agentsam_plugins WHERE id=?').bind(owned.id).first();
  if (incoming.plugin_key !== current.plugin_key) fail('plugin_package_key_mismatch');
  if ((incoming.endpoint_url || null) !== (current.endpoint_url || null)) fail('plugin_package_endpoint_mismatch');
  if (compareVersions(incoming.version, current.version || '1.0.0') <= 0) fail('plugin_version_not_newer');
  const config = parseJson(current.config_json, {});
  if (incoming.oauth_scopes.length) config.oauth_scopes = incoming.oauth_scopes;
  if (incoming.oauth_resource) config.oauth_resource = incoming.oauth_resource;
  await env.DB.prepare(`UPDATE agentsam_plugins SET version=?, display_name=?, description=?, capabilities_json=?,
    config_json=?, updated_at=unixepoch() WHERE id=?`)
    .bind(incoming.version, incoming.display_name, incoming.description, JSON.stringify(incoming.capabilities), JSON.stringify(config), owned.id).run();
  return { pluginId: owned.id, version: incoming.version, previousVersion: current.version || '1.0.0' };
}

/** Uninstall for an account-owned plugin: disconnect and disable, keep the definition and its history. */
export async function uninstallCustomMcp(env, accountId, pluginId) {
  const row = await ownedDefinition(env.DB, accountId, pluginId);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM agentsam_plugin_oauth_states WHERE plugin_id=? AND account_id=?').bind(row.id,accountId),
    env.DB.prepare('DELETE FROM agentsam_tools WHERE plugin_key=? AND account_id=?').bind(row.plugin_key, accountId),
    invalidatePendingPluginOAuthStatesStatement(env.DB, accountId, row.id),
    env.DB.prepare('DELETE FROM agentsam_plugin_oauth_grants WHERE plugin_id=? AND account_id=?').bind(row.id, accountId),
    env.DB.prepare(`UPDATE agentsam_plugin_installations SET enabled=0, setup_status='unconfigured', health_status='unknown',
      last_error_code=NULL, last_error_message=NULL, updated_at=unixepoch() WHERE plugin_id=? AND account_id=?`).bind(row.id, accountId),
  ]);
  return { pluginId: row.id, uninstalled: true };
}
