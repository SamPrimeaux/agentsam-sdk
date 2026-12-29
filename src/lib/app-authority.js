/**
 * APP / HOST / PLATFORM authority resolution.
 *
 * One canonical identifier per namespace — no alias env vars.
 *   APP.id     → agentsam.app.json
 *   HOST       → agentsam.app.json hosts[] (host_id + origin)
 *   PLATFORM   → IAM_OAUTH_ISSUER (account API / OAuth issuer)
 *
 * Relationships are explicit pointers, never collapsed aliases like
 * AGENTSAM_STUDIO_ORIGIN ≈ AGENTSAM_LOCAL_STUDIO_ORIGIN ≈ IAM_OAUTH_ISSUER.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CANONICAL_AGENTSAM_HOST_ORIGIN,
  PLATFORM_ACCOUNT_ISSUER,
  resolveAgentsamHostOrigin,
  resolveIamIssuer,
} from '../../packages/identity/src/contracts/auth-config.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');

/** PLATFORM account-authority issuer — re-export from identity contract. */
export { CANONICAL_AGENTSAM_HOST_ORIGIN, PLATFORM_ACCOUNT_ISSUER };

/** APP.id for the Local Studio host product. */
export const LOCAL_STUDIO_APP_ID = 'local-studio';

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function normalizeOrigin(value) {
  return clean(value).replace(/\/+$/, '');
}

function readManifestFile(manifestPath) {
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}

export function readAppManifest(appId, root = REPO_ROOT) {
  const id = clean(appId);
  if (!id) return null;
  for (const parent of ['apps', 'packages']) {
    const manifestPath = path.join(root, parent, id, 'agentsam.app.json');
    const manifest = readManifestFile(manifestPath);
    if (manifest) return manifest;
  }
  return null;
}

/**
 * HOST namespace entries declared on an APP manifest.
 * @returns {Array<{ host_id: string, origin: string, role?: string }>}
 */
export function listAppHosts(appId, options = {}) {
  const manifest = readAppManifest(appId, options.root || REPO_ROOT);
  const hosts = manifest?.hosts;
  if (!Array.isArray(hosts)) return [];
  return hosts
    .map((row) => ({
      host_id: clean(row?.host_id || row?.id),
      origin: normalizeOrigin(row?.origin),
      role: clean(row?.role) || null,
    }))
    .filter((row) => row.host_id && row.origin);
}

/**
 * Resolve one HOST origin for an APP.
 * Prefers role=production, then first declared host.
 */
export function resolveAppHostOrigin(appId, options = {}) {
  const hosts = listAppHosts(appId, options);
  if (!hosts.length) return '';
  if (options.hostId) {
    const hit = hosts.find((h) => h.host_id === options.hostId);
    return hit?.origin || '';
  }
  const role = clean(options.role) || 'production';
  const byRole = hosts.find((h) => h.role === role);
  return (byRole || hosts[0]).origin;
}


/**
 * Resolve APP/HOST context from the actual execution directory.
 * Generic repo-root commands intentionally return null APP/HOST values.
 * The nearest agentsam.app.json is authoritative when inside an app/package.
 */
export function resolveCurrentAppContext(options = {}) {
  const root = path.resolve(options.root || REPO_ROOT);
  const explicitAppId = clean(options.appId);
  if (explicitAppId) {
    const manifest = readAppManifest(explicitAppId, root);
    if (!manifest) {
      return { app_id: null, host_origin: null, source: null };
    }
    const appId = clean(manifest.id) || explicitAppId;
    return {
      app_id: appId,
      host_origin: resolveAppHostOrigin(explicitAppId, {
        root,
        role: options.role || 'production',
        hostId: options.hostId,
      }) || null,
      source: 'explicit-app-id',
    };
  }

  let current = path.resolve(options.cwd || process.cwd());
  const relative = path.relative(root, current);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return { app_id: null, host_origin: null, source: null };
  }

  while (current === root || current.startsWith(root + path.sep)) {
    const manifestPath = path.join(current, 'agentsam.app.json');
    const manifest = readManifestFile(manifestPath);
    if (manifest) {
      const appId = clean(manifest.id);
      const hosts = Array.isArray(manifest.hosts) ? manifest.hosts : [];
      const hostRows = hosts
        .map((row) => ({
          host_id: clean(row?.host_id || row?.id),
          origin: normalizeOrigin(row?.origin),
          role: clean(row?.role) || null,
        }))
        .filter((row) => row.host_id && row.origin);
      const role = clean(options.role) || 'production';
      const host = options.hostId
        ? hostRows.find((row) => row.host_id === options.hostId)
        : (hostRows.find((row) => row.role === role) || hostRows[0]);
      return {
        app_id: appId || null,
        host_origin: host?.origin || null,
        source: manifestPath,
      };
    }
    if (current === root) break;
    current = path.dirname(current);
  }

  return { app_id: null, host_origin: null, source: null };
}

/**
 * PLATFORM issuer for account API / whoami / aak_* calls.
 * Delegates to identity resolveIamIssuer (never APP host).
 */
export function resolvePlatformAccountIssuer(env = process.env, explicit = '') {
  return resolveIamIssuer(env, explicit);
}

/**
 * Origin for Google / Cloudflare identity + CF connection OAuth owned by local-studio.
 * HOST namespace from APP.hosts — never aliased to IAM_OAUTH_ISSUER.
 */
export function resolveLocalStudioHostOrigin(options = {}) {
  // An explicit deployment identity must never silently resolve another
  // installation (including the canonical host or an environment override).
  if (clean(options.hostId)) {
    const selected = resolveAppHostOrigin(LOCAL_STUDIO_APP_ID, {
      root: options.root, hostId: clean(options.hostId),
    });
    return selected ? resolveAgentsamHostOrigin({}, selected) : '';
  }
  // Self-host override wins: explicit origin, then AGENTSAM_HOST_ORIGIN.
  const env = options.env === undefined ? process.env : options.env;
  if (clean(options.hostOrigin) || clean(env?.AGENTSAM_HOST_ORIGIN)) {
    return resolveAgentsamHostOrigin(env || {}, options.hostOrigin || '');
  }
  const fromManifest = resolveAppHostOrigin(LOCAL_STUDIO_APP_ID, {
    root: options.root,
    role: options.role || 'production',
    hostId: options.hostId,
  });
  if (fromManifest) return fromManifest;
  // Canonical hosted installation: login works with zero host picking,
  // including standalone RC installs with no app manifest on disk.
  return CANONICAL_AGENTSAM_HOST_ORIGIN;
}

/**
 * One host-selection boundary for account-authorized Local Studio calls.
 * Explicit deployment selection takes precedence over an existing session;
 * session-bound credentials cannot be sent to a different installation.
 */
export function resolveAuthorizedLocalStudioOrigin(options = {}) {
  const sessionOrigin = clean(options.sessionOrigin);
  const explicitOrigin = clean(options.hostOrigin);
  const env = options.env === undefined ? process.env : options.env;
  const configuredOrigin = clean(env?.AGENTSAM_HOST_ORIGIN);
  const origin = resolveLocalStudioHostOrigin({
    ...options,
    hostOrigin: explicitOrigin || configuredOrigin || sessionOrigin,
  });
  if (!origin) {
    throw Object.assign(new Error('Selected AgentSam host is not declared in the app manifest.'), {
      code: 'app_host_not_found', status: 400,
    });
  }
  if (explicitOrigin && clean(options.hostId) && resolveAgentsamHostOrigin({}, explicitOrigin) !== origin) {
    throw Object.assign(new Error('Selected AgentSam origin does not match the named deployment.'), {
      code: 'app_host_origin_mismatch', status: 400,
    });
  }
  if (sessionOrigin && resolveAgentsamHostOrigin({}, sessionOrigin) !== origin) {
    throw Object.assign(new Error('AgentSam account session belongs to a different installation. Sign in to the selected host.'), {
      code: 'account_session_host_mismatch', status: 403,
    });
  }
  return origin;
}

/** A route path declared in an APP manifest (routes[routeId].path), or ''. */
export function resolveAppRoutePath(appId, routeId, options = {}) {
  const manifest = readAppManifest(appId, options.root || REPO_ROOT);
  const route = clean(manifest?.routes?.[routeId]?.path);
  return route.startsWith('/') ? route : '';
}

/** Canonical OAuth audience for the Local Studio API, derived from its app host. */
export function resolveLocalStudioApiAudience(options = {}) {
  const manifest = readAppManifest(LOCAL_STUDIO_APP_ID, options.root || REPO_ROOT);
  const apiPath = clean(manifest?.resources?.api?.path) || '/api';
  const origin = resolveLocalStudioHostOrigin(options);
  try {
    const resource = new URL(apiPath.startsWith('/') ? apiPath : '/' + apiPath, origin + '/');
    return resource.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}
