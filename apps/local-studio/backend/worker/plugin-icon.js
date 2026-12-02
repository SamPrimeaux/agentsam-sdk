/**
 * Plugin logos are uploaded images, never URLs a user has to find. They are stored in R2 under the
 * account and plugin that own them and served back only to that account, so a logo is a per-account
 * presentation of a plugin (like name and description) and never edits the shared catalog row.
 */
import { updatePluginProfile } from './plugin-profile.js';

export const PLUGIN_ICON_MAX_BYTES = 512 * 1024;
const VARIANTS = ['light', 'dark'];
const PREFIX = 'plugin-icons/v1';

function fail(code) { const e = new Error(code); e.code = code; throw e; }

/** Content type from magic bytes; SVG is refused because it can carry script. */
export function sniffImage(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

const variantOf = (value) => (VARIANTS.includes(value) ? value : value == null || value === '' ? 'light' : fail('plugin_icon_variant_invalid'));
const keyFor = (accountId, pluginId, variant) => `${PREFIX}/${accountId}/${pluginId}/${variant}`;

async function ownedInstall(db, accountId, pluginId) {
  if (!/^plg_[a-z0-9]+$/i.test(String(pluginId))) fail('plugin_id_invalid');
  const row = await db.prepare('SELECT id FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? LIMIT 1').bind(accountId, pluginId).first();
  if (!row) fail('plugin_installation_not_found');
}

async function versionOf(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.slice(0, 5), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function savePluginIcon(env, accountId, pluginId, variantInput, bytes) {
  const variant = variantOf(variantInput);
  await ownedInstall(env.DB, accountId, pluginId);
  if (!bytes?.length) fail('plugin_icon_empty');
  if (bytes.length > PLUGIN_ICON_MAX_BYTES) fail('plugin_icon_too_large');
  const type = sniffImage(bytes);
  if (!type) fail('plugin_icon_type_unsupported');
  if (!env.ARTIFACTS?.put) fail('plugin_icon_storage_unavailable');
  await env.ARTIFACTS.put(keyFor(accountId, pluginId, variant), bytes, { httpMetadata: { contentType: type, cacheControl: 'private, max-age=31536000, immutable' } });
  const url = `/api/plugins/${pluginId}/icon?variant=${variant}&v=${await versionOf(bytes)}`;
  await updatePluginProfile(env.DB, accountId, pluginId, variant === 'dark' ? { icon_dark_url: url } : { icon_url: url });
  return { pluginId, variant, url };
}

export async function readPluginIcon(env, accountId, pluginId, variantInput) {
  const variant = variantOf(variantInput);
  await ownedInstall(env.DB, accountId, pluginId);
  const object = await env.ARTIFACTS?.get?.(keyFor(accountId, pluginId, variant));
  if (!object) fail('plugin_icon_not_found');
  return { body: object.body, contentType: object.httpMetadata?.contentType || 'image/png' };
}

export async function clearPluginIcon(env, accountId, pluginId) {
  await ownedInstall(env.DB, accountId, pluginId);
  await Promise.all(VARIANTS.map((v) => env.ARTIFACTS?.delete?.(keyFor(accountId, pluginId, v)).catch(() => {})));
  await updatePluginProfile(env.DB, accountId, pluginId, { icon_url: null, icon_dark_url: null });
  return { pluginId, cleared: true };
}
