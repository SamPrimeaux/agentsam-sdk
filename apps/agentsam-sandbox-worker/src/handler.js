/**
 * HTTP surface of the AgentSam sandbox Worker.
 *
 * Every route requires the account assertion Local Studio sends over
 * the private service binding (see auth.js); the
 * sandbox addressed is always the one derived from that account, never a
 * caller-chosen id. Routes:
 *
 *   GET  /health    capability probe; never starts the container
 *   POST /exec      { command | argv, cwd?, env?, timeout_ms? }
 *   POST /files     { path, content } write under /workspace (Files SDK)
 *   GET  /files?path=… read under /workspace
 *   GET  /terminal  WebSocket upgrade; tmux PTY (see sandbox.js)
 *
 * The Durable Object stub is injected so this handler is unit-testable
 * without Cloudflare bindings.
 */
import { ASSERTION_HEADER, verifyAccountAssertion } from './auth.js';

const clean = (value) => (value == null ? '' : String(value).trim());

export const MAX_EXEC_COMMAND_CHARS = 32_000;
export const MAX_EXEC_TIMEOUT_MS = 120_000;
export const MAX_FILE_CONTENT_CHARS = 1_000_000;

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { 'cache-control': 'private, no-store' } });
}

function fail(code, status = 400, extra = {}) {
  return json({ ok: false, error: code, ...extra }, status);
}

/** Only /workspace paths; the sandbox filesystem outside it is not an API. */
export function workspacePath(value) {
  const path = clean(value);
  if (!path || path.includes('\0')) return null;
  const absolute = path.startsWith('/') ? path : `/workspace/${path}`;
  const parts = [];
  for (const part of absolute.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { parts.pop(); continue; }
    parts.push(part);
  }
  const normalized = `/${parts.join('/')}`;
  return normalized === '/workspace' || normalized.startsWith('/workspace/') ? normalized : null;
}

export function normalizeExecInput(body = {}) {
  const argv = Array.isArray(body.argv)
    ? body.argv.map((part) => String(part)).filter((part) => part.length > 0)
    : null;
  const command = clean(body.command);
  if (!argv?.length && !command) return { error: 'sandbox_command_required' };
  if (command.length > MAX_EXEC_COMMAND_CHARS || (argv && argv.join(' ').length > MAX_EXEC_COMMAND_CHARS)) {
    return { error: 'sandbox_command_too_large' };
  }
  const cwd = body.cwd == null || body.cwd === '' ? '/workspace' : workspacePath(body.cwd);
  if (!cwd) return { error: 'sandbox_cwd_outside_workspace' };
  const env = {};
  if (body.env && typeof body.env === 'object' && !Array.isArray(body.env)) {
    for (const [key, value] of Object.entries(body.env).slice(0, 32)) {
      if (!/^[A-Z_][A-Z0-9_]*$/i.test(key)) return { error: 'sandbox_env_key_invalid' };
      // Account credentials never enter the sandbox.
      if (/SECRET|TOKEN|PASSWORD|API_KEY|BRIDGE/i.test(key)) return { error: 'sandbox_env_key_forbidden' };
      env[key] = String(value).slice(0, 4096);
    }
  }
  const timeoutMs = Math.min(
    Math.max(Number(body.timeout_ms ?? body.timeoutMs) || 60_000, 1_000),
    MAX_EXEC_TIMEOUT_MS,
  );
  return { argv: argv?.length ? argv : ['bash', '-lc', command], cwd, env, timeoutMs };
}

export function createSandboxHandler({ getStub, verify = verifyAccountAssertion } = {}) {
  return async function handleSandboxRequest(request, env) {
    const url = new URL(request.url);
    let identity;
    try {
      identity = await verify(request.headers.get(ASSERTION_HEADER));
    } catch (error) {
      return fail(clean(error?.code) || 'sandbox_assertion_invalid', 401);
    }
    const stub = getStub(env, identity.sandboxId);
    try {
      if (url.pathname === '/health') {
        if (request.method !== 'GET') return fail('method_not_allowed', 405);
        const health = await stub.health();
        return json({ ok: true, service: 'agentsam-sandbox-worker', sandbox_id: identity.sandboxId, ...health });
      }
      if (url.pathname === '/exec') {
        if (request.method !== 'POST') return fail('method_not_allowed', 405);
        const input = normalizeExecInput(await request.json().catch(() => ({})));
        if (input.error) return fail(input.error);
        const result = await stub.exec(input);
        return json({ ok: result.exitCode === 0, sandbox_id: identity.sandboxId, ...result });
      }
      if (url.pathname === '/files') {
        if (request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          const path = workspacePath(body.path);
          if (!path || path === '/workspace') return fail('sandbox_file_path_invalid');
          const content = typeof body.content === 'string' ? body.content : '';
          if (content.length > MAX_FILE_CONTENT_CHARS) return fail('sandbox_file_too_large', 413);
          await stub.writeFile(path, content);
          return json({ ok: true, sandbox_id: identity.sandboxId, path, bytes: new TextEncoder().encode(content).length });
        }
        if (request.method === 'GET') {
          const path = workspacePath(url.searchParams.get('path'));
          if (!path || path === '/workspace') return fail('sandbox_file_path_invalid');
          const content = await stub.readFile(path);
          return json({ ok: true, sandbox_id: identity.sandboxId, path, content });
        }
        return fail('method_not_allowed', 405);
      }
      if (url.pathname === '/terminal') {
        if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') {
          return fail('websocket_upgrade_required', 426);
        }
        // Forward only the terminal parameters; the assertion has already
        // been verified here and is not passed into the Durable Object.
        const target = new URL('https://sandbox.internal/terminal');
        for (const key of ['session', 'cols', 'rows', 'cwd']) {
          const value = url.searchParams.get(key);
          if (value) target.searchParams.set(key, value);
        }
        return stub.fetch(new Request(target, { headers: { upgrade: 'websocket' } }));
      }
      return fail('not_found', 404);
    } catch (error) {
      return fail(clean(error?.code) || 'sandbox_request_failed', Number(error?.status) || 502, {
        message: clean(error?.message).slice(0, 300) || undefined,
      });
    }
  };
}
