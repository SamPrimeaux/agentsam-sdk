export const AUTH_DEVICE_COOKIE = 'agentsam_device_id';
const MAX = Object.freeze({
  appId: 128,
  clientId: 128,
  deviceName: 96,
  platform: 64,
  osVersion: 64,
  appVersion: 64,
  sdkVersion: 64,
  authMethod: 48,
  requestId: 128,
});

function bounded(value, max) {
  const clean = String(value ?? '').trim().replace(/[\u0000-\u001f\u007f]/g, '');
  return clean ? clean.slice(0, max) : null;
}

function readCookie(request, name) {
  const header = request?.headers?.get?.('cookie') || '';
  for (const item of header.split(';')) {
    const index = item.indexOf('=');
    if (index < 0 || item.slice(0, index).trim() !== name) continue;
    try { return decodeURIComponent(item.slice(index + 1).trim()); } catch { return null; }
  }
  return null;
}

export async function hashAuthDeviceId(value) {
  if (!value) return null;
  const bytes = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function newAuthFlowId() {
  return `af_${crypto.randomUUID().replace(/-/g, '')}`;
}

/**
 * Resolve non-secret client telemetry at the authentication boundary.
 * Device identifiers are hashed before they leave this helper; raw IDs are never
 * persisted in OAuth state, sessions, or the authentication event ledger.
 */
export async function resolveAuthClientContext(request, options = {}) {
  const url = new URL(request.url);
  const headers = request.headers;
  const clientType = options.clientType === 'desktop' ? 'desktop' : 'browser';
  const appId = bounded(options.appId, MAX.appId);
  const rawDeviceId = bounded(
    headers.get('x-agentsam-device-id')
      || url.searchParams.get('device_id')
      || readCookie(request, AUTH_DEVICE_COOKIE),
    256,
  );
  const deviceId = rawDeviceId || (clientType === 'browser' ? crypto.randomUUID() : null);
  const platform = bounded(
    url.searchParams.get('platform')
      || headers.get('x-agentsam-platform')
      || headers.get('sec-ch-ua-platform'),
    MAX.platform,
  );
  const context = {
    flowId: bounded(options.flowId, 64) || newAuthFlowId(),
    appId,
    clientId: bounded(
      url.searchParams.get('client_id') || headers.get('x-agentsam-client-id'),
      MAX.clientId,
    ) || (clientType === 'desktop' ? 'agentsam-cli' : (appId ? `${appId}:web` : 'agentsam-web')),
    clientType,
    deviceIdHash: await hashAuthDeviceId(deviceId),
    deviceName: bounded(
      url.searchParams.get('device_name') || headers.get('x-agentsam-device-name'),
      MAX.deviceName,
    ) || (clientType === 'desktop' ? 'Native desktop client' : 'Web browser'),
    platform: platform || 'unknown',
    osVersion: bounded(
      url.searchParams.get('os_version')
        || headers.get('x-agentsam-os-version')
        || headers.get('sec-ch-ua-platform-version'),
      MAX.osVersion,
    ),
    appVersion: bounded(
      url.searchParams.get('app_version')
        || headers.get('x-agentsam-app-version')
        || options.appVersion,
      MAX.appVersion,
    ),
    sdkVersion: bounded(
      url.searchParams.get('sdk_version')
        || headers.get('x-agentsam-sdk-version')
        || options.sdkVersion,
      MAX.sdkVersion,
    ),
    authMethod: bounded(options.authMethod || 'oauth', MAX.authMethod),
    requestId: bounded(headers.get('cf-ray') || headers.get('x-request-id'), MAX.requestId),
    setDeviceCookie: !rawDeviceId && clientType === 'browser',
    rawDeviceId: !rawDeviceId && clientType === 'browser' ? deviceId : null,
  };
  return context;
}

export function authContextFromOAuthTransaction(saved = {}) {
  saved = saved || {};
  return {
    flowId: saved.flow_id || null,
    appId: saved.app_id || null,
    clientId: saved.client_id || null,
    clientType: saved.client_type === 'desktop' ? 'desktop' : 'browser',
    deviceIdHash: saved.device_id_hash || null,
    deviceName: saved.device_name || null,
    platform: saved.platform || null,
    osVersion: saved.os_version || null,
    appVersion: saved.app_version || null,
    sdkVersion: saved.sdk_version || null,
    authMethod: saved.auth_method || 'oauth',
  };
}

export function authDeviceCookieHeader(context, request) {
  if (!context?.setDeviceCookie || !context.rawDeviceId) return null;
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${AUTH_DEVICE_COOKIE}=${encodeURIComponent(context.rawDeviceId)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`;
}

export function authFlowDurationMs(startedAt, nowMs = Date.now()) {
  const seconds = Number(startedAt);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.max(0, Math.min(24 * 60 * 60 * 1000, Math.round(nowMs - seconds * 1000)));
}

export function attachAuthDeviceCookie(response, context, request) {
  const cookie = authDeviceCookieHeader(context, request);
  if (!cookie || !response) return response;
  const headers = new Headers(response.headers);
  headers.append('Set-Cookie', cookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
