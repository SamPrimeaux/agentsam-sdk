/**
 * Local Studio → agentsam-sandbox-worker bridge.
 *
 * Local Studio owns the account; the sandbox Worker owns the per-account
 * container. The private SANDBOX service binding is the trust boundary —
 * the sandbox Worker has no public route, so only a Worker the operator
 * bound to it can call it, and no shared bridge secret connects the two
 * (AGENTSAM_BRIDGE_KEY is issued to users/agents, not platform plumbing).
 * Every call carries a short-lived account assertion naming the account
 * Local Studio authenticated, and the sandbox id is derived from the
 * account on both sides, so a request can only ever reach its own
 * account's sandbox. The browser never sees the assertion: terminal
 * sockets use a separate one-minute ticket bound to the account +
 * session, signed with a purpose key derived from the existing vault
 * root (it never leaves this Worker) and checked against the browser
 * session on upgrade.
 *
 * Registration aligns the sandbox into terminal_instances /
 * terminal_connections (provider cloudflare, product cloudflare_sandbox,
 * auth service_binding) only after a real /health probe reports exec —
 * a declared binding alone never claims attachable.
 */
import { deriveVaultPurposeKey } from '@inneranimalmedia/agentsam-vault/crypto';
import { upsertDiscoveredInstance } from './runtime-provider-discovery.js';

const clean = (value) => (value == null ? '' : String(value).trim());
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const SANDBOX_ASSERTION_HEADER = 'x-agentsam-account-assertion';
export const SANDBOX_AUDIENCE = 'agentsam-sandbox-worker';
export const SANDBOX_TERMINAL_TICKET_AUDIENCE = 'agentsam-sandbox-terminal';

function base64UrlEncode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(text) {
  const normalized = clean(text).replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

async function hmac(key, message) {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

/**
 * Terminal tickets are browser-facing, so they stay signed — with a
 * purpose-separated key derived from the deployment's existing vault
 * root, minted and verified only inside this Worker. No new secret, and
 * nothing shared with the sandbox Worker.
 */
async function ticketSigningKey(env) {
  if (!clean(env?.VAULT_MASTER_KEY)) {
    throw Object.assign(new Error('sandbox_ticket_signing_unavailable'), {
      code: 'sandbox_ticket_signing_unavailable', status: 503,
    });
  }
  return deriveVaultPurposeKey(env.VAULT_MASTER_KEY, {
    context: 'agentsam-sandbox-terminal', purpose: 'terminal-ticket-v1', algorithm: 'HMAC',
  });
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function sandboxIdForAccount(accountId) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`agentsam-sandbox:${clean(accountId)}`));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `acct-${hex.slice(0, 32)}`;
}

async function mintSigned(key, payload) {
  const body = `v1.${base64UrlEncode(encoder.encode(JSON.stringify(payload)))}`;
  return `${body}.${base64UrlEncode(await hmac(key, body))}`;
}

async function verifySigned(key, token, audience, nowSeconds) {
  const fail = (code) => { throw Object.assign(new Error(code), { code, status: 401 }); };
  const parts = clean(token).split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') fail('sandbox_ticket_invalid');
  let presented;
  try { presented = base64UrlDecode(parts[2]); } catch { fail('sandbox_ticket_invalid'); }
  if (!timingSafeEqual(presented, await hmac(key, `${parts[0]}.${parts[1]}`))) {
    fail('sandbox_ticket_invalid');
  }
  let payload;
  try { payload = JSON.parse(decoder.decode(base64UrlDecode(parts[1]))); } catch { fail('sandbox_ticket_invalid'); }
  const now = Number(nowSeconds) || Math.floor(Date.now() / 1000);
  if (payload?.aud !== audience) fail('sandbox_ticket_audience_invalid');
  if (!Number.isFinite(payload?.exp) || payload.exp <= now) fail('sandbox_ticket_expired');
  return payload;
}

export function sandboxBridgeConfigured(env) {
  return Boolean(env?.SANDBOX?.fetch);
}

/** Account claim for the private service binding; not a credential. */
export async function mintSandboxAssertion(env, accountId, options = {}) {
  const now = Number(options.nowSeconds) || Math.floor(Date.now() / 1000);
  const payload = {
    account_id: clean(accountId),
    sandbox_id: await sandboxIdForAccount(accountId),
    aud: SANDBOX_AUDIENCE,
    iat: now,
    exp: now + 120,
  };
  return `v1.${base64UrlEncode(encoder.encode(JSON.stringify(payload)))}`;
}

export async function mintSandboxTerminalTicket(env, accountId, sessionId, options = {}) {
  const now = Number(options.nowSeconds) || Math.floor(Date.now() / 1000);
  return mintSigned(await ticketSigningKey(env), {
    account_id: clean(accountId),
    sandbox_id: await sandboxIdForAccount(accountId),
    session_id: clean(sessionId),
    aud: SANDBOX_TERMINAL_TICKET_AUDIENCE,
    iat: now,
    exp: now + 60,
  });
}

export async function verifySandboxTerminalTicket(env, ticket, accountId, options = {}) {
  const payload = await verifySigned(
    await ticketSigningKey(env), ticket, SANDBOX_TERMINAL_TICKET_AUDIENCE, options.nowSeconds,
  );
  if (clean(payload.account_id) !== clean(accountId)) {
    throw Object.assign(new Error('sandbox_ticket_account_mismatch'), { code: 'sandbox_ticket_account_mismatch', status: 403 });
  }
  if (clean(payload.sandbox_id) !== await sandboxIdForAccount(accountId)) {
    throw Object.assign(new Error('sandbox_ticket_sandbox_mismatch'), { code: 'sandbox_ticket_sandbox_mismatch', status: 403 });
  }
  return payload;
}

async function sandboxFetch(env, accountId, path, init = {}, options = {}) {
  if (!env?.SANDBOX?.fetch) {
    throw Object.assign(new Error('sandbox_binding_unavailable'), {
      code: 'sandbox_binding_unavailable', status: 503,
      remediation: 'No new sandbox Worker is authorized. Use the existing hosted ExecOS terminal, a sandbox on this computer (Docker/Apple container), or Refresh discovery to register existing Cloudflare container applications.',
    });
  }
  const assertion = await mintSandboxAssertion(env, accountId, options);
  return env.SANDBOX.fetch(`https://sandbox.internal${path}`, {
    ...init,
    headers: { ...(init.headers || {}), [SANDBOX_ASSERTION_HEADER]: assertion },
    signal: init.signal || (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined),
  });
}

/**
 * Probe the bound sandbox Worker. Exec/PTY are true only when the Worker
 * itself answers health with exec capability; a missing binding or a
 * failed probe reads unavailable with the exact reason.
 */
export async function probeSandboxWorker(env, accountId, options = {}) {
  if (!env?.SANDBOX?.fetch) {
    return { state: 'not_bound', exec: false, pty: false, reason: 'sandbox_worker_not_authorized' };
  }
  try {
    const response = await sandboxFetch(env, accountId, '/health', { method: 'GET' }, options);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok !== true) {
      return {
        state: 'unhealthy', exec: false, pty: false,
        reason: clean(payload?.error) || `sandbox_health_http_${response.status}`,
      };
    }
    return {
      state: 'healthy',
      exec: payload.exec === true,
      pty: payload.pty === true,
      sandbox_id: clean(payload.sandbox_id) || await sandboxIdForAccount(accountId),
      container_running: payload.container_running === true,
      verified_at: new Date().toISOString(),
    };
  } catch (error) {
    return {
      state: 'unhealthy', exec: false, pty: false,
      reason: clean(error?.code) || 'sandbox_health_failed',
    };
  }
}

function sandboxConnectionId(accountId, sandboxId) {
  return `conn_sandbox_${sandboxId.replace(/^acct-/, '').slice(0, 24)}`;
}

/**
 * Align the account's sandbox into the registry after a healthy probe.
 * Existing rows are updated in place, never deleted or duplicated.
 */
export async function registerSandboxInstance(env, accountId, probe, options = {}) {
  const sandboxId = clean(probe?.sandbox_id) || await sandboxIdForAccount(accountId);
  const at = Math.floor(Date.now() / 1000);
  const verifiedAt = probe?.verified_at || new Date(at * 1000).toISOString();
  const attachable = probe?.state === 'healthy' && probe?.exec === true;
  const upserted = await upsertDiscoveredInstance(env.DB, accountId, {
    name: 'AgentSam Sandbox',
    provider: 'cloudflare',
    substrate: 'sandbox',
    providerProduct: 'cloudflare_sandbox',
    lifecycle: 'persistent',
    providerResourceId: `agentsam-sandbox-worker:${sandboxId}`,
    status: attachable ? 'ready' : 'offline',
    capabilities: { exec: attachable, pty: attachable && probe?.pty === true, sandbox: true },
    metadata: {
      source: 'agentsam_sandbox_worker_binding',
      classification: 'agentsam_sandbox',
      ownership: 'sandbox',
      execution_lane: 'sandbox',
      sandbox_id: sandboxId,
      health: attachable ? 'healthy' : 'unknown',
      attachable,
      exec_available: attachable,
      pty_available: attachable && probe?.pty === true,
      exec_unavailable_reason: attachable ? null
        : 'The AgentSam sandbox Worker binding did not pass its health probe yet.',
      verified_at: verifiedAt,
      discovered_at: verifiedAt,
    },
  }, at);
  const connectionId = sandboxConnectionId(accountId, sandboxId);
  const metadata = JSON.stringify({
    execution_lane: 'sandbox', provider: 'cloudflare', provider_product: 'cloudflare_sandbox',
    sandbox_id: sandboxId,
  });
  const existing = await env.DB.prepare(
    'SELECT id FROM terminal_connections WHERE id = ? AND account_id = ? LIMIT 1',
  ).bind(connectionId, accountId).first().catch(() => null);
  if (existing?.id) {
    await env.DB.prepare(
      'UPDATE terminal_connections SET instance_id = ?, name = ?, runtime_adapter = ?, transport = ?, '
      + 'auth_mode = ?, is_active = 1, health_status = ?, health_checked_at = ?, health_error = ?, '
      + 'provider_metadata_json = ?, updated_at = ? WHERE id = ? AND account_id = ?',
    ).bind(
      upserted.id, 'AgentSam Sandbox', 'cloudflare_sandbox', 'service_binding', 'service_binding',
      attachable ? 'healthy' : 'unreachable', at, attachable ? null : clean(probe?.reason) || 'sandbox_unhealthy',
      metadata, at, connectionId, accountId,
    ).run();
  } else {
    await env.DB.prepare(
      'INSERT INTO terminal_connections (id, account_id, instance_id, name, runtime_adapter, transport, '
      + 'auth_mode, is_default, is_active, priority, health_status, health_checked_at, health_error, '
      + 'provider_metadata_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, 50, ?, ?, ?, ?, ?, ?)',
    ).bind(
      connectionId, accountId, upserted.id, 'AgentSam Sandbox', 'cloudflare_sandbox', 'service_binding',
      'service_binding', attachable ? 'healthy' : 'unreachable', at,
      attachable ? null : clean(probe?.reason) || 'sandbox_unhealthy', metadata, at, at,
    ).run();
  }
  return { instanceId: upserted.id, connectionId, sandboxId, attachable };
}

/** Create/connect: probe, register, and report attachable truthfully. */
export async function connectSandbox(env, accountId, options = {}) {
  const probe = await (options.probeSandboxWorker || probeSandboxWorker)(env, accountId, options);
  if (probe.state === 'not_bound') {
    throw Object.assign(new Error(probe.reason), {
      code: probe.reason, status: 503, probe,
      remediation: 'No new sandbox Worker is authorized. Use the existing hosted ExecOS terminal, a sandbox on this computer (Docker/Apple container), or Refresh discovery to register existing Cloudflare container applications.',
    });
  }
  const registered = await registerSandboxInstance(env, accountId, probe, options);
  return { probe, ...registered };
}

export async function execInSandbox(env, accountId, body = {}, options = {}) {
  const response = await sandboxFetch(env, accountId, '/exec', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      command: body.command, argv: body.argv, cwd: body.cwd, env: body.env,
      timeout_ms: body.timeout_ms ?? body.timeoutMs,
    }),
  }, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok && payload?.exitCode == null) {
    throw Object.assign(new Error(clean(payload?.error) || `sandbox_exec_http_${response.status}`), {
      code: clean(payload?.error) || 'sandbox_exec_failed', status: response.status,
    });
  }
  return payload;
}

/**
 * Terminal connect for provider cloudflare_sandbox: probe + register, then
 * hand the browser a same-origin WebSocket URL carrying a one-minute
 * ticket. The upgrade route re-checks the browser session account.
 */
export async function connectSandboxTerminal(env, accountId, requestBody = {}, requestUrl, options = {}) {
  const connected = await connectSandbox(env, accountId, options);
  if (!connected.attachable || connected.probe.pty !== true) {
    throw Object.assign(new Error('sandbox_pty_unavailable'), {
      code: 'sandbox_pty_unavailable', status: 503, probe: connected.probe,
      remediation: 'No new sandbox Worker is authorized. Use the existing hosted ExecOS terminal, a sandbox on this computer (Docker/Apple container), or Refresh discovery to register existing Cloudflare container applications.',
    });
  }
  const requested = clean(requestBody.session_id || requestBody.pty_slot || requestBody.client_id);
  const sessionId = (requested.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63))
    || `main-${Math.floor(Date.now() / 1000).toString(36)}`;
  const ticket = await mintSandboxTerminalTicket(env, accountId, sessionId, options);
  const origin = new URL(requestUrl).origin.replace(/^http/, 'ws');
  const cols = Math.min(Math.max(Number(requestBody.cols) || 80, 20), 500);
  const rows = Math.min(Math.max(Number(requestBody.rows) || 24, 5), 200);
  return {
    ok: true,
    provider: 'cloudflare_sandbox',
    ws_url: `${origin}/api/agent/terminal/sandbox/ws?ticket=${encodeURIComponent(ticket)}`
      + `&session_id=${encodeURIComponent(sessionId)}&cols=${cols}&rows=${rows}`,
    session_id: sessionId,
    connection_id: connected.connectionId,
    instance_id: connected.instanceId,
    instance_kind: 'sandbox',
    runtime_label: 'Cloudflare Sandbox',
    cwd: clean(requestBody.cwd) || '/workspace',
    shell: '/bin/bash',
  };
}

/** Browser WebSocket upgrade → sandbox Worker /terminal, session-checked. */
export async function handleSandboxTerminalUpgrade(request, env, identity = {}, options = {}) {
  const url = new URL(request.url);
  if (url.pathname !== '/api/agent/terminal/sandbox/ws') return null;
  const accountId = typeof identity.sessionAccount === 'function'
    ? await identity.sessionAccount().catch(() => null) : null;
  if (!accountId) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') {
    return Response.json({ ok: false, error: 'websocket_upgrade_required' }, { status: 426 });
  }
  let payload;
  try {
    payload = await verifySandboxTerminalTicket(env, url.searchParams.get('ticket'), accountId, options);
  } catch (error) {
    return Response.json(
      { ok: false, error: clean(error?.code) || 'sandbox_ticket_invalid' },
      { status: Number(error?.status) || 401 },
    );
  }
  const sessionId = clean(payload.session_id);
  if (clean(url.searchParams.get('session_id')) !== sessionId) {
    return Response.json({ ok: false, error: 'sandbox_ticket_session_mismatch' }, { status: 403 });
  }
  const target = new URL('https://sandbox.internal/terminal');
  target.searchParams.set('session', sessionId);
  for (const key of ['cols', 'rows']) {
    const value = url.searchParams.get(key);
    if (value) target.searchParams.set(key, value);
  }
  return sandboxFetch(env, accountId, `${target.pathname}${target.search}`, {
    method: 'GET', headers: { upgrade: 'websocket' },
  }, options);
}
