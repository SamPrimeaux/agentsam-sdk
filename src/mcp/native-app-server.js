/** Local SDK application-protocol client. Rust performs selected MCP discovery;
 * Identity/authority and tool execution remain in their existing host services.
 * Never launch a PATH binary or a checkout build as an implicit fallback.
 */
import { spawn } from 'node:child_process';
import { getMcpDir } from './authority.js';
import { resolveManagedAppServer } from '../commands/machine-runtime.js';
import { EXECUTION_TIMEOUTS } from '../../packages/runtime-protocol/src/timeouts.js';

export const APP_SERVER_PROTOCOL = 'agentsam.app.v1';
const MAX_STDOUT_BYTES = 4 * 1024 * 1024 + 16 * 1024;
const MAX_DISCOVERY_MS = 60_000;
const DEFAULT_DISCOVERY_MS = EXECUTION_TIMEOUTS.discoveryMs;
const MAX_TOOL_MS = EXECUTION_TIMEOUTS.maxExecutionMs + EXECUTION_TIMEOUTS.responseGraceMs;
const failure = error => ({ tools: [], count: 0, error, backend: 'native' });

function eligibleUrl(raw) {
  try {
    const url = new URL(raw);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.hash || !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) return null;
    return url;
  } catch { return null; }
}

// This is a projection of the host's already-selected server configuration,
// not an independent token provider. Unknown auth schemes and legacy
// transports stay with their existing adapter until conformance is proven.
export function nativeDiscoveryParams(server = {}, options = {}, maxTimeoutMs = MAX_DISCOVERY_MS) {
  if (server.protocol !== 'streamable_http') return null;
  const url = eligibleUrl(server.url);
  if (!url) return null;
  const timeoutMs = Number(options.timeoutMs || DEFAULT_DISCOVERY_MS);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs) return null;
  const params = { url: url.href, timeout_ms: timeoutMs };
  const auth = server.auth;
  if (!auth || auth.type === 'none') return params;
  if (!['oauth', 'bearer'].includes(auth.type)) return null;
  const bearer = auth.token;
  if (typeof bearer !== 'string' || !bearer.length || Buffer.byteLength(bearer) > 32 * 1024 || /[\s\x00-\x1f\x7f]/.test(bearer)) return null;
  // Bearer auth binds to the user-configured exact server URL. OAuth must
  // additionally prove an explicit resource/audience binding.
  if (auth.type === 'oauth') {
    const resource = eligibleUrl(auth.resource);
    if (!resource || resource.href !== url.href) return null;
    const expires = Date.parse(auth.expires_at || '');
    if (Number.isFinite(expires) && expires <= Date.now()) return null;
  }
  params.credential = { resource: url.href, bearer };
  return params;
}

async function requestOperation(binary, method, params, options = {}) {
  const spawnImpl = options.spawnImpl || spawn;
  return new Promise(resolve => {
    let child;
    try {
      child = spawnImpl(binary, ['--mcp-dir', getMcpDir(options)], {
        stdio: ['pipe', 'pipe', 'ignore'], shell: false, windowsHide: true,
      });
    } catch { resolve(failure('native_app_server_unavailable')); return; }
    let settled = false;
    let buffer = '';
    let bytes = 0;
    let negotiated = false;
    let streaming = false;
    const streamedTools = [], streamedNames = new Set();
    let result = null;
    const finish = (value, kill = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (kill) {
        try { child.kill('SIGKILL'); } catch { /* already closed */ }
      }
      if (method === 'mcp/tools/call' && negotiated && value.error &&
          !value.error.startsWith('mcp_initialization_') && value.error !== 'mcp_destination_invalid' && value.error !== 'mcp_client_unavailable') {
        value.outcome = 'unknown';
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(failure('native_app_server_timeout'), true), params.timeout_ms + 5000);
    child.on('error', () => finish(failure('native_app_server_unavailable'), true));
    child.stdin.on('error', () => finish(failure('native_app_server_unavailable'), true));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (settled) return;
      bytes += Buffer.byteLength(chunk);
      if (!streaming && bytes > MAX_STDOUT_BYTES) return finish(failure('native_app_server_response_limit'), true);
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (Buffer.byteLength(line) > MAX_STDOUT_BYTES) return finish(failure('native_app_server_response_limit'), true);
        let message;
        try { message = JSON.parse(line); }
        catch { return finish(failure('native_app_server_invalid_response'), true); }
        if (!negotiated) {
          if (message.jsonrpc !== '2.0' || message.id !== 1 || message.result?.protocol !== APP_SERVER_PROTOCOL ||
              !message.result?.methods?.includes(method)) {
            return finish(failure('native_app_server_protocol_mismatch'), true);
          }
          negotiated = true;
          streaming = method === 'mcp/tools/list' && message.result.toolListStreaming === true;
          // Only a compatible, managed application server receives the host's
          // selected credential. Never use argv, environment variables, logs.
          child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:2,method,params:streaming?{...params,stream_pages:true}:params}) + '\n');
          continue;
        }
        if (streaming && !result && message.jsonrpc === '2.0' && message.method === 'mcp/tools/page' && message.id === undefined) {
          if (!Array.isArray(message.params?.tools)) return finish(failure('native_app_server_invalid_response'), true);
          for (const tool of message.params.tools) {
            if (typeof tool?.name !== 'string' || !tool.name || streamedNames.has(tool.name)) return finish(failure('native_app_server_invalid_response'), true);
            streamedNames.add(tool.name); streamedTools.push(tool);
          }
          continue;
        }
        if (result || message.jsonrpc !== '2.0' || message.id !== 2) {
          return finish(failure('native_app_server_invalid_response'), true);
        }
        if (message.error) {
          const reason = message.error.message;
          const stable = ['mcp_destination_invalid','mcp_client_unavailable','mcp_discovery_timeout','mcp_initialization_failed','mcp_initialization_auth_required','mcp_initialization_protocol_invalid','mcp_initialization_transport_failed','mcp_initialization_rejected','mcp_discovery_failed','mcp_tool_call_outcome_unknown','mcp_tool_call_timeout'].includes(reason)
            ? reason : 'native_app_server_discovery_failed';
          result = failure(stable);
          continue;
        }
        if (message.result?.transport !== 'streamable_http') return finish(failure('native_app_server_invalid_response'), true);
        if (method === 'mcp/tools/call') {
          const toolResult = message.result?.tool_result;
          if (!toolResult || typeof toolResult !== 'object' || !Array.isArray(toolResult.content)) {
            return finish(failure('native_app_server_invalid_response'), true);
          }
          result = { toolResult, transport: 'streamable_http', backend: 'native' };
        } else {
          if (streaming && (message.result?.streamed !== true || message.result?.count !== streamedTools.length)) {
            return finish(failure('native_app_server_invalid_response'), true);
          }
          const tools = streaming ? streamedTools : message.result?.tools;
          if (!Array.isArray(tools)) return finish(failure('native_app_server_invalid_response'), true);
          result = { tools, count: tools.length, transport: 'streamable_http', backend: 'native' };
        }
      }
      if (Buffer.byteLength(buffer) > MAX_STDOUT_BYTES) return finish(failure('native_app_server_response_limit'), true);
    });
    child.on('close', code => {
      if (settled) return;
      if (code !== 0) return finish(failure('native_app_server_failed'));
      if (!result || buffer.trim()) return finish(failure('native_app_server_invalid_response'));
      finish(result);
    });
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'}) + '\n');
  });
}

/** Null means native is not installed/eligible, and the existing adapter may
 * be used. An actual native failure is final, not an implicit retry over
 * another transport or with different credential semantics.
 */
function nativeRuntime(options) {
  const resolve = options.resolveNativeAppServer || resolveManagedAppServer;
  let runtime;
  try { runtime = resolve({ env: options.env || process.env }); }
  catch { return failure('native_app_server_resolution_failed'); }
  if (!runtime?.available) {
    const absent = !runtime?.reason || ['desktop-bundle-unsupported-platform','desktop-bundle-not-installed','desktop-native-components-missing'].includes(runtime.reason);
    return absent ? null : failure('native_app_server_integrity_failed');
  }
  if (typeof runtime.path !== 'string' || !runtime.path) return failure('native_app_server_resolution_failed');
  return runtime;
}

export async function listNativeMcpTools(server, options = {}) {
  const params = nativeDiscoveryParams(server, options);
  if (!params) return null;
  const runtime = nativeRuntime(options);
  if (!runtime?.path) return runtime;
  return requestOperation(runtime.path, 'mcp/tools/list', params, options);
}

// Low-level transport invoked only through the existing SDK callMcpTool API,
// after its caller has selected the authorized server and enforced policy.
export async function callNativeMcpTool(server, name, args, options = {}) {
  const params = nativeDiscoveryParams(server, options, MAX_TOOL_MS);
  if (!params || typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 1024 ||
      !args || typeof args !== 'object' || Array.isArray(args)) return null;
  params.name = name;
  params.arguments = args;
  try {
    // Older transports still support large tool inputs. Do not send an
    // over-limit request to this app-server or retry a dispatched operation.
    if (Buffer.byteLength(JSON.stringify(params)) > 120 * 1024) return null;
  } catch { return null; }
  const runtime = nativeRuntime(options);
  if (!runtime?.path) return runtime;
  return requestOperation(runtime.path, 'mcp/tools/call', params, options);
}
