/**
 * agentsamd adapter: process execution and native machine operations over the
 * same authenticated daemon protocol. A base_url can be loopback, relay or
 * remote HTTPS; paths retain ordinary OS semantics on the selected machine.
 */
import { RUNTIME_HEALTH_OPERATIONS, RUNTIME_OPERATION_ID_SET } from "../operations.js";
import { invalidExecResult, isExecFailureReceipt, invalidOperationResult, invalidRuntimeProbe, runtimeResponseError } from "../result.js";
import { EXECUTION_TIMEOUTS } from "../timeouts.js";
import { isActiveConnection, isReadyConnection } from "../eligibility.js";

export const ADAPTER_ID = "agentsamd";
export const TOKEN_HEADER = "X-Agentsamd-Token";

/** Only advertise filesystem operations this adapter can actually dispatch.
 * The daemon's authenticated capability response supplies the live half of
 * the contract; neither stale enrollment metadata nor provider tools qualify.
 */
export function supportsOperation(operation, connection = {}) {
  const name = String(operation || '').trim();
  // Health-class operations are the daemon's own self-description: a connection never has to
  // have advertised them. An older daemon that lacks one answers for itself.
  if (RUNTIME_HEALTH_OPERATIONS.includes(name) || name === 'terminal.execute' || name === 'filesystem.capabilities') return true;
  const files = connection.filesystem_capabilities || connection.filesystem_capabilities_json || {};
  const capabilities = connection.capabilities || connection.capabilities_json || {};
  const parsedFiles = typeof files === 'string' ? (() => { try { return JSON.parse(files); } catch { return {}; } })() : files;
  const parsedCapabilities = typeof capabilities === 'string' ? (() => { try { return JSON.parse(capabilities); } catch { return {}; } })() : capabilities;
  return discoverAgentsamdOperations(parsedFiles, parsedCapabilities).includes(name);
}

export function discoverAgentsamdOperations(files, capabilities = {}) {
  const operations = new Set(['runtime.health']);
  const filesystemOperations = [
    "list", "read", "stat", "hash", "write", "create", "patch",
    "rename", "remove", "mkdir", "search",
  ];
  if (files?.schema === "agentsam.machine-fs.v1" && Array.isArray(files.operations)) {
    const available = new Set(files.operations);
    for (const name of filesystemOperations) {
      if (available.has(name)) operations.add("filesystem." + name);
    }
    if (operations.has("filesystem.read")) operations.add("filesystem.preview");
  }
  if (capabilities.git === true) {
    operations.add("git.status");
    operations.add("git.diff");
  }
  // agentsamd declares the canonical operations it serves. Anything it names that
  // belongs to the protocol vocabulary dispatches through one generic route, so no
  // second per-operation vocabulary is needed for first-party operations.
  if (Array.isArray(capabilities.operations)) {
    for (const name of capabilities.operations) {
      if (RUNTIME_OPERATION_ID_SET.has(name)) operations.add(name);
    }
  }
  if (capabilities["pty.sessions"] === true || capabilities.pty === true) {
    operations.add("terminal.sessions.list");
    operations.add("terminal.sessions.get");
    operations.add("terminal.sessions.create");
    operations.add("terminal.sessions.close");
  }
  if (capabilities["pty.io"] === true) {
    operations.add("terminal.sessions.input");
    operations.add("terminal.sessions.output");
    operations.add("terminal.sessions.signal");
  }
  // An explicit denial wins over the legacy process flag (supervision is not host process control).
  if (capabilities["process.control"] === true || (capabilities["process.control"] === undefined && capabilities.process === true)) {
    operations.add("process.list");
    operations.add("process.kill");
  }
  return [...operations];
}

/** One authenticated, size-capped read from the account's own daemon, or null. */
export async function readLiveDaemonReport(accountId, row, path, { resolve, fetchImpl }) {
  if (!['/v1/capabilities', '/v1/fs/capabilities'].includes(path) || !accountId || row?.account_id !== accountId || row.runtime_adapter !== 'agentsamd'
    || !isActiveConnection(row) || !isReadyConnection(row) || row.auth_mode !== 'connection_token') return null;
  const clean = value => String(value ?? '').trim();
  const reference = clean(row.credential_ref || row.access_credential_ref);
  const base = clean(row.endpoint_url || row.base_url).replace(/\/+$/, '');
  if (!reference || !base) return null;
  try {
    const target = new URL(base + path);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return null;
    const credential = await resolve({ accountId, credentialId: reference, purpose: 'terminal.runtime', actor: 'agentsamd:runtime' }, row);
    if (!credential?.value) return null;
    const response = await fetchImpl(target.toString(), {
      method: 'GET', headers: { [TOKEN_HEADER]: credential.value, accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(2500),
    });
    if (!response.ok || Number(response.headers.get('content-length') || 0) > 65536) return null;
    const reader = response.body?.getReader();
    if (!reader) return null;
    let size = 0;
    const decode = new TextDecoder();
    let raw = '';
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 65536) return null;
        raw += decode.decode(part.value, { stream: true });
      }
      raw += decode.decode();
    } finally { await reader.cancel().catch(() => {}); }
    return JSON.parse(raw);
  } catch {
    return null;
  }
}


export function buildRequest(connection, job) {
  const base = String(connection.base_url || "").replace(/\/+$/, "");
  if (!base) throw dispatchError("connection_incomplete", "agentsamd connection has no base_url");
  const shell = connection.shell || "/bin/sh";
  const shellArgs = Array.isArray(connection.shell_args) && connection.shell_args.length ? connection.shell_args : ["-c"];
  const headers = { "Content-Type": "application/json" };
  if (connection.token) headers[connection.token_header || TOKEN_HEADER] = connection.token;
  return {
    url: `${base}/v1/exec`,
    init: {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify({
        command: shell,
        args: [...shellArgs, job.command],
        cwd: job.cwd || "",
        timeout_ms: job.timeout_ms || 0,
        env: job.env || {},
      }),
    },
  };
}

function declaredOperations(connection = {}) {
  let capabilities = connection.capabilities || connection.capabilities_json || {};
  if (typeof capabilities === "string") {
    try { capabilities = JSON.parse(capabilities); } catch { capabilities = {}; }
  }
  const names = Array.isArray(capabilities?.operations) ? capabilities.operations : [];
  return new Set(names.filter((name) => RUNTIME_OPERATION_ID_SET.has(name)));
}

function operationRequest(connection, operation, input = {}) {
  const base = String(connection.base_url || "").replace(/\/+$/, "");
  if (!base) throw dispatchError("connection_incomplete", "agentsamd connection has no base_url");
  const headers = { "Content-Type": "application/json" };
  if (connection.token) headers[connection.token_header || TOKEN_HEADER] = connection.token;
  const query = new URLSearchParams();
  const route = (path, method = "GET", body = undefined) => {
    const url = new URL(base + path);
    for (const [key, value] of query.entries()) url.searchParams.set(key, value);
    // Probe-class operations get the SDK health budget (~8s) so a hung daemon
    // or dead tunnel fails as a classified timeout instead of hanging the
    // Check connection click indefinitely. Ordinary operations keep their own
    // caller/job deadlines.
    const probe = ["runtime.health", "runtime.verify", "terminal.sessions.list"].includes(operation);
    return {
      url: url.toString(),
      init: {
        method, redirect: "error", headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(probe ? { signal: AbortSignal.timeout(EXECUTION_TIMEOUTS.healthMs) } : {}),
      },
    };
  };
  const path = input.path || ".";
  const basePath = input.base || "";
  const withPath = () => {
    query.set("path", String(path));
    if (basePath) query.set("base", String(basePath));
  };
  switch (operation) {
    case "runtime.health":
      return route("/health");
    case "runtime.verify":
      // Authenticated, canonical, executed by the daemon itself (liveness, auth, a real execution probe).
      return route("/v1/runtime/invoke", "POST", { operation, input });
    case "filesystem.capabilities": {
      const request = route("/v1/fs/capabilities");
      return { ...request, init: { ...request.init, redirect: "error", signal: AbortSignal.timeout(2500) } };
    }
    case "filesystem.list":
      withPath();
      for (const key of ["depth", "limit", "hash"]) if (input[key] !== undefined) query.set(key, String(input[key]));
      return route("/v1/fs/list");
    case "filesystem.read":
    case "filesystem.stat":
    case "filesystem.hash":
      withPath();
      for (const key of ["encoding", "max_bytes"]) if (input[key] !== undefined) query.set(key, String(input[key]));
      return route(`/v1/fs/${operation.split(".")[1]}`);
    case "filesystem.search":
      withPath();
      if (!input.q) throw dispatchError("search_query_required", "q is required");
      for (const key of ["q", "mode", "regex", "case_sensitive", "include", "hidden", "limit", "offset", "timeout_ms"]) {
        if (input[key] === undefined || input[key] === null) continue;
        query.set(key, typeof input[key] === "boolean" ? (input[key] ? "1" : "0") : String(input[key]));
      }
      return route("/v1/fs/search");
    case "filesystem.preview":
      withPath();
      query.set("encoding", "base64");
      return route("/v1/fs/read");
    case "filesystem.write":
      return route("/v1/fs/write", "PUT", { ...input, path, base: basePath || undefined });
    case "filesystem.create":
      return route("/v1/fs/create", "POST", { ...input, path, base: basePath || undefined });
    case "filesystem.patch":
      return route("/v1/fs/patch", "PATCH", { ...input, path, base: basePath || undefined });
    case "filesystem.rename":
      return route("/v1/fs/rename", "POST", { ...input, path, new_path: input.new_path || input.to, base: basePath || undefined });
    case "filesystem.remove":
      return route("/v1/fs/remove", "DELETE", { ...input, path, base: basePath || undefined });
    case "filesystem.mkdir":
      return route("/v1/fs/mkdir", "POST", { ...input, path, base: basePath || undefined });
    case "git.status":
      if (input.cwd) query.set("cwd", String(input.cwd));
      return route("/v1/git/status");
    case "git.diff":
      if (input.cwd) query.set("cwd", String(input.cwd));
      if (input.path) query.set("path", String(input.path));
      return route("/v1/git/diff");
    case "terminal.sessions.list":
      return route("/v1/pty/sessions");
    case "terminal.sessions.create":
      return route("/v1/pty/sessions", "POST", input);
    case "terminal.sessions.get":
      if (!input.session_id) throw dispatchError("session_id_required", "session_id is required");
      return route("/v1/pty/sessions/" + encodeURIComponent(String(input.session_id)));
    case "terminal.sessions.close":
      if (!input.session_id) throw dispatchError("session_id_required", "session_id is required");
      return route(`/v1/pty/sessions/${encodeURIComponent(String(input.session_id))}`, "DELETE");
    case "terminal.sessions.input":
    case "terminal.sessions.output":
    case "terminal.sessions.signal": {
      if (!input.session_id) throw dispatchError("session_id_required", "session_id is required");
      const action = operation.split(".")[2];
      const target = `/v1/pty/sessions/${encodeURIComponent(String(input.session_id))}/${action}`;
      if (action === "output") {
        for (const key of ["offset", "limit"]) if (input[key] !== undefined && input[key] !== null) query.set(key, String(input[key]));
        return route(target);
      }
      if (action === "input") return route(target, "POST", { data: String(input.data ?? ""), enter: input.enter === true });
      return route(target, "POST", { signal: String(input.signal || "") });
    }
    case "process.list":
      for (const key of ["q", "limit"]) if (input[key] !== undefined && input[key] !== null) query.set(key, String(input[key]));
      return route("/v1/proc");
    case "process.kill":
      if (!Number.isInteger(input.pid)) throw dispatchError("pid_required", "pid must be an integer");
      return route("/v1/proc", "POST", { pid: input.pid, signal: input.signal || "term" });
    default:
      if (declaredOperations(connection).has(operation)) {
        return route("/v1/runtime/invoke", "POST", { operation, input });
      }
      throw dispatchError("runtime_operation_unsupported", `agentsamd does not implement ${operation}`);
  }
}

export async function invoke({ connection, operation, input, binarySource, fetch: fetchImpl = globalThis.fetch }) {
  let request = operationRequest(connection, operation, input);
  if (binarySource) {
    const { bytes, sha256, open } = binarySource;
    if (operation !== "filesystem.write" || input?.overwrite !== false || !input?.path ||
      !Number.isSafeInteger(bytes) || bytes <= 0 || !/^[a-f0-9]{64}$/.test(sha256 || "") || typeof open !== "function") {
      throw dispatchError("binary_source_invalid", "verified source and explicit no-overwrite destination required");
    }
    const capabilities = operationRequest(connection, "filesystem.capabilities");
    let report;
    try { report = await fetchImpl(capabilities.url, capabilities.init); }
    catch (error) { return {ok:false,retryable:true,error:{code:"transport_error",message:String(error?.message||error)}}; }
    const live = await report.json().catch(() => null);
    if (!report.ok) return runtimeResponseError(report,live,"agentsamd");
    if (live?.schema !== "agentsam.machine-fs.v1" || live?.binary_create !== true ||
        !live.operations?.includes("create")) {
      throw dispatchError("binary_transfer_unsupported", "selected daemon does not advertise binary creation");
    }
    // open() revalidates the version for each attempt. The daemon checks the
    // complete byte count and digest before atomic, idempotent publication.
    const url = new URL(operationRequest(connection, "filesystem.create", input).url);
    url.searchParams.set("path", input.path);
    if (input.base) url.searchParams.set("base", input.base);
    url.searchParams.set("bytes", String(bytes));
    url.searchParams.set("sha256", sha256);
    const body = await open();
    if (!body || typeof body.getReader !== "function") throw dispatchError("binary_source_invalid", "stream required");
    request = { url: url.toString(), init: {
      method: "POST", redirect: "error",
      headers: { ...request.init.headers, "Content-Type": "application/octet-stream" },
      body, duplex: "half",
    } };
  }
  let response;
  try {
    response = await fetchImpl(request.url, request.init);
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      return { ok: false, retryable: true, error: { code: "runtime_timeout", message: "agentsamd did not answer within the health budget", reason: "daemon_timeout" } };
    }
    return { ok: false, retryable: true, error: { code: "transport_error", message: String(error?.message || error) } };
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok === false) {
    return runtimeResponseError(response, data, "agentsamd");
  }
  if (binarySource && (data?.sha256 !== binarySource.sha256 || Number(data?.bytes) !== binarySource.bytes || typeof data?.path !== "string" || !data.path)) {
    return {ok:false,retryable:false,status:response.status,error:{code:"binary_transfer_receipt_invalid",message:"daemon receipt did not verify the original"}};
  }
  const invalid = invalidOperationResult(data) || invalidRuntimeProbe(operation, data);
  if (invalid) {
    return {
      ok: false,
      retryable: false,
      status: response.status,
      result: data,
      error: { code: "runtime_result_invalid", message: "agentsamd returned an unusable result: " + invalid },
    };
  }
  return { ok: true, result: data };
}

export function parseResponse(res, data) {
  if (!res.ok || (data?.ok === false && !isExecFailureReceipt(data))) {
    return runtimeResponseError(res, data, "agentsamd");
  }
  const invalid = invalidExecResult(data);
  if (invalid) {
    return { ok: false, retryable: false, error: { code: "runtime_result_invalid", message: "agentsamd returned an unusable result: " + invalid } };
  }
  return {
    ok: true,
    exit_code: Number.isInteger(data.exit_code) ? data.exit_code : null,
    stdout: data.stdout ?? "",
    stderr: data.stderr ?? "",
    timed_out: Boolean(data.timed_out),
    ...(data.signal ? { signal: data.signal } : {}),
    duration_ms: data.duration_ms ?? null,
  };
}

function dispatchError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
