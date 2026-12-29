/**
 * Account security primitives shared by every IdentityStore adapter.
 *
 * Backup codes: `XXXX-XXXX-XXXX` from an unambiguous alphabet, stored as the
 * SHA-256 hex digest of the canonical (upper-case, dashed) form only. The
 * plaintext is returned once, at generation, and never persisted.
 *
 * Compatibility: hosts that issued codes before this module hashed the code
 * exactly as displayed (same format, same digest), so canonical hashing matches
 * those rows. Verification also tries the as-entered form for legacy rows.
 */

export const BACKUP_CODE_COUNT = 10;
const BACKUP_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SEGMENT_LENGTH = 4;
const SEGMENTS = 3;

export class AccountCapabilityError extends Error {
  /**
   * @param {string} code machine-readable error code
   * @param {string} [message]
   */
  constructor(code, message) {
    super(message || code);
    this.name = 'AccountCapabilityError';
    this.code = code;
  }
}

function randomSegment() {
  const bytes = new Uint8Array(SEGMENT_LENGTH);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const byte of bytes) out += BACKUP_CODE_ALPHABET[byte % BACKUP_CODE_ALPHABET.length];
  return out;
}

/** @returns {string} */
export function generateBackupCode() {
  return Array.from({ length: SEGMENTS }, randomSegment).join('-');
}

/** @param {number} [count] @returns {string[]} */
export function generateBackupCodes(count = BACKUP_CODE_COUNT) {
  const codes = new Set();
  while (codes.size < count) codes.add(generateBackupCode());
  return [...codes];
}

/** Canonical form: strip whitespace/dashes, upper-case, re-dash every 4 chars. */
export function canonicalBackupCode(input) {
  const compact = String(input || '').replace(/[\s-]/g, '').toUpperCase();
  if (compact.length !== SEGMENT_LENGTH * SEGMENTS) return null;
  if (!/^[A-Z0-9]+$/.test(compact)) return null;
  return compact.match(new RegExp(`.{${SEGMENT_LENGTH}}`, 'g')).join('-');
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** @param {string} code canonical code */
export async function hashBackupCode(code) {
  return sha256Hex(code);
}

/**
 * Every digest a submitted code may have been stored under.
 * @param {string} input
 * @returns {Promise<string[]>}
 */
export async function backupCodeCandidateHashes(input) {
  const asEntered = String(input || '').replace(/\s/g, '');
  const canonical = canonicalBackupCode(input);
  const forms = new Set([asEntered, canonical].filter(Boolean));
  return Promise.all([...forms].map(sha256Hex));
}

/** Timestamps arrive as unix seconds or ISO/SQL datetime text depending on schema age. */
export function toUnixSeconds(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (Number.isFinite(n)) return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  const parsed = Date.parse(String(value).includes('T') ? String(value) : `${String(value).replace(' ', 'T')}Z`);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

/**
 * Public session shape — never includes token hashes or provider subjects.
 * @param {Record<string, unknown>} row
 * @param {string|null} currentSessionId
 */
/** Coarse device and browser names for the sessions list; never the raw string. */
export function describeUserAgent(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return null;
  const device = /iPhone/i.test(ua) ? 'iPhone' : /iPad/i.test(ua) ? 'iPad' : /Android/i.test(ua) ? 'Android'
    : /Macintosh|Mac OS X/i.test(ua) ? 'Mac' : /Windows/i.test(ua) ? 'Windows PC' : /CrOS/i.test(ua) ? 'Chromebook'
    : /Linux/i.test(ua) ? 'Linux' : null;
  const browser = /Edg(?:A|iOS)?\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null;
  return device || browser ? { device, browser } : null;
}

export function publicSession(row, currentSessionId) {
  const agent = describeUserAgent(row.user_agent);
  return {
    id: row.id,
    type: row.type || 'browser',
    provider: row.provider || null,
    app_id: row.app_id || null,
    client_id: row.client_id || null,
    device_name: row.device_name || null,
    device: agent?.device || null,
    browser: agent?.browser || null,
    platform: row.platform || null,
    os_version: row.os_version || null,
    app_version: row.app_version || null,
    sdk_version: row.sdk_version || null,
    auth_method: row.auth_method || null,
    created_at: row.created_at || null,
    last_active_at: row.last_active_at || null,
    verified_at: row.verified_at || null,
    expires_at: row.expires_at || null,
    current: row.id === currentSessionId,
  };
}

const PROFILE_LIMITS = Object.freeze({
  displayName: 80,
  avatarUrl: 2048,
  avatarSource: 16,
  avatarCompanionId: 120,
  profilePhotoUrl: 2048,
  timezone: 64,
  notificationEmail: 254,
});

/**
 * Validate a profile patch. Unknown fields are ignored; present fields are validated.
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, patch: Record<string, string|null> } | { ok: false, error: string, field: string }}
 */
export function validateProfilePatch(body = {}) {
  const patch = {};
  const read = (camel, snake) => (camel in body ? body[camel] : snake in body ? body[snake] : undefined);
  const fields = [
    ['displayName', 'display_name'],
    ['avatarUrl', 'avatar_url'],
    ['avatarSource', 'avatar_source'],
    ['avatarCompanionId', 'avatar_companion_id'],
    ['profilePhotoUrl', 'profile_photo_url'],
    ['timezone', 'timezone'],
    ['notificationEmail', 'notification_email'],
  ];
  for (const [camel, snake] of fields) {
    const raw = read(camel, snake);
    if (raw === undefined) continue;
    const value = raw === null ? null : String(raw).trim();
    if (value && value.length > PROFILE_LIMITS[camel]) return { ok: false, error: 'field_too_long', field: camel };
    if (camel === 'displayName' && !value) return { ok: false, error: 'display_name_required', field: camel };
    if ((camel === 'avatarUrl' || camel === 'profilePhotoUrl') && value) {
      const localAsset = /^\/(?!\/)[a-zA-Z0-9_./-]+$/.test(value) && !value.includes('..');
      if (!localAsset && !/^https:\/\//i.test(value)) {
        return { ok: false, error: 'avatar_url_must_be_https', field: camel };
      }
    }
    if (camel === 'avatarSource' && value && !['photo', 'companion', 'active-companion'].includes(value)) {
      return { ok: false, error: 'avatar_source_invalid', field: camel };
    }
    if (camel === 'avatarCompanionId' && value && !/^[a-z0-9][a-z0-9._:-]{0,119}$/i.test(value)) {
      return { ok: false, error: 'avatar_companion_invalid', field: camel };
    }
    if (camel === 'notificationEmail' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      return { ok: false, error: 'notification_email_invalid', field: camel };
    }
    if (camel === 'timezone' && value) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: value });
      } catch {
        return { ok: false, error: 'timezone_invalid', field: camel };
      }
    }
    patch[camel] = value || null;
  }
  // Following the active companion changes presentation, not the stored photo.
  if (patch.avatarSource === 'active-companion') {
    delete patch.avatarUrl;
    delete patch.profilePhotoUrl;
    patch.avatarCompanionId = null;
  }
  return { ok: true, patch };
}
