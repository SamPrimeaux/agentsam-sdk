/**
 * Per-account plugin presentation (name, description, logo) stored on the account's own
 * installation row (agentsam_plugin_installations.config_json.profile). The catalog
 * definition is never edited, so platform plugins stay platform-owned while each
 * account can curate how a plugin appears to it. No new table or route.
 */
const MAX_NAME = 80;
const MAX_DESCRIPTION = 280;
const MAX_ALT = 120;
const MAX_URL = 600;

function fail(code) { const e = new Error(code); e.code = code; throw e; }

function cleanText(value, max, field) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') fail(`plugin_profile_${field}_invalid`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) fail(`plugin_profile_${field}_too_long`);
  return text;
}

/** https URLs or same-origin absolute paths only; never credentials, never protocol-relative. */
function cleanIconUrl(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') fail('plugin_profile_icon_url_invalid');
  const text = value.trim();
  if (!text) return null;
  if (text.length > MAX_URL) fail('plugin_profile_icon_url_too_long');
  if (text.startsWith('/') && !text.startsWith('//') && !/[\s\\]/.test(text)) return text;
  let url;
  try { url = new URL(text); } catch { fail('plugin_profile_icon_url_invalid'); }
  if (url.protocol !== 'https:' || url.username || url.password) fail('plugin_profile_icon_url_invalid');
  return url.toString();
}

const FIELDS = {
  display_name: (v) => cleanText(v, MAX_NAME, 'display_name'),
  description: (v) => cleanText(v, MAX_DESCRIPTION, 'description'),
  icon_url: cleanIconUrl,
  icon_dark_url: cleanIconUrl,
  icon_alt: (v) => cleanText(v, MAX_ALT, 'icon_alt'),
};

/** Returns only the keys present in `input`; a null/empty value means "clear this override". */
export function normalizePluginProfile(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('plugin_profile_invalid');
  const out = {};
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(FIELDS, key)) fail('plugin_profile_field_invalid');
    out[key] = FIELDS[key](input[key]);
  }
  return out;
}

function parseConfig(raw) {
  try {
    const value = JSON.parse(raw || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/** Merge a profile patch into every installation the account holds for this plugin. */
export async function updatePluginProfile(db, accountId, pluginId, input) {
  const patch = normalizePluginProfile(input);
  const { results } = await db.prepare(
    'SELECT id, config_json FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=?'
  ).bind(accountId, pluginId).all();
  if (!results?.length) fail('plugin_installation_not_found');
  const statements = results.map((row) => {
    const config = parseConfig(row.config_json);
    const profile = { ...(config.profile && typeof config.profile === 'object' ? config.profile : {}) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete profile[key]; else profile[key] = value;
    }
    if (Object.keys(profile).length) config.profile = profile; else delete config.profile;
    return db.prepare('UPDATE agentsam_plugin_installations SET config_json=?, updated_at=unixepoch() WHERE id=?')
      .bind(JSON.stringify(config), row.id);
  });
  await db.batch(statements);
  return { pluginId, updated: results.length };
}
