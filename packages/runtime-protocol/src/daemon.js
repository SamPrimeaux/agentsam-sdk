/**
 * Daemon vocabulary: what a daemon IS, independent of who built it.
 *
 * A daemon is a long-lived background process that waits for requests and
 * answers them. AgentSam has several real ones, in several languages.
 * None of them is "the" daemon by name:
 *
 *   - kind           what sort of long-lived service it is
 *   - implementation which built artifact is running (language included)
 *   - adapter        which protocol surface the platform dispatches through
 *   - capabilities   what it can actually do, discovered — never assumed
 *
 * The `agentsamd` adapter names a protocol (`agentsam.runtime.v1`), not the
 * Go binary. Any implementation that speaks that protocol and proves it
 * with a fresh probe qualifies for the same treatment; an implementation
 * that does not speak it yet is registered honestly as not dispatchable
 * instead of being pretended into parity or erased from the registry.
 */
import { RUNTIME_PROTOCOL_SCHEMA } from './schema.js';

export const DAEMON_KINDS = Object.freeze([
  'machine_daemon',     // runs on a computer, executes/process/PTY/filesystem
  'platform_service',   // hosted long-lived service (Worker/VM) holding sessions
  'container_engine',   // Docker/Apple engine API on a host
  'mcp_server',         // long-lived Model Context Protocol server process
  'provider_native',    // a provider plugin tool surface acting as executor
]);

/**
 * Registry of daemon implementations that exist in this repo / platform.
 * `dispatchable` means the runtime-protocol adapter can route operations to
 * it today. `capabilities` lists only what is proven built; a foundation
 * that supervises processes does not claim PTY sessions it cannot serve.
 */
export const DAEMON_IMPLEMENTATIONS = Object.freeze([
  Object.freeze({
    id: 'agentsamd-go', label: 'agentsamd (Go)', kind: 'machine_daemon',
    language: 'go', adapter: 'agentsamd', protocol: RUNTIME_PROTOCOL_SCHEMA,
    dispatchable: true, maturity: 'live',
    source: 'apps/agentsam-go-worker/runtime/cmd/agentsamd',
    capabilities: Object.freeze(['exec', 'pty.sessions', 'filesystem', 'process', 'git', 'container']),
  }),
  Object.freeze({
    id: 'agentsam-machine-rust', label: 'agentsam-machine (Rust)', kind: 'machine_daemon',
    language: 'rust', adapter: 'agentsamd', protocol: RUNTIME_PROTOCOL_SCHEMA,
    // Real listener with pairing-token auth, exec, supervised processes,
    // Unix PTY sessions, filesystem, native Git, container adapters and
    // iMessage routes (daemon_server.rs + daemon_ops.rs, Dec 23 parity).
    // Maturity stays partial until real-Mac click-through proof lands;
    // capabilities list only what has a live route behind it.
    dispatchable: true, maturity: 'partial',
    source: 'native/agentsam-machine/core/src/daemon_server.rs',
    capabilities: Object.freeze(['exec', 'process', 'pty', 'pty.sessions', 'pty.io', 'filesystem', 'git', 'container', 'imessage']),
  }),
  Object.freeze({
    id: 'agentsamd-python', label: 'agentsamd (Python)', kind: 'machine_daemon',
    language: 'python', adapter: 'agentsamd', protocol: RUNTIME_PROTOCOL_SCHEMA,
    // Real listener speaking agentsam.runtime.v1 (pty_daemon.py): exec,
    // PTY sessions, supervised processes, filesystem, native Git,
    // container adapters and iMessage operations, with capability flags
    // probed per host. A long-running instance may predate this surface;
    // its own /v1/capabilities answer is the truth for that instance.
    dispatchable: true, maturity: 'partial',
    source: 'python/agentsam_sdk/runtime/pty_daemon.py',
    capabilities: Object.freeze(['exec', 'process', 'pty', 'pty.sessions', 'pty.io', 'filesystem', 'git', 'container', 'imessage']),
  }),
  Object.freeze({
    id: 'execos', label: 'ExecOS', kind: 'platform_service',
    language: null, adapter: 'execos_legacy', protocol: null,
    dispatchable: true, maturity: 'live',
    source: 'separate Worker/VM service (source outside this repo)',
    capabilities: Object.freeze(['exec', 'pty.sessions']),
  }),
  Object.freeze({
    id: 'agentsam-sandbox-worker', label: 'AgentSam Sandbox Worker', kind: 'platform_service',
    language: 'javascript', adapter: 'cloudflare_sandbox', protocol: null,
    dispatchable: true, maturity: 'live',
    source: 'apps/agentsam-sandbox-worker',
    capabilities: Object.freeze(['exec', 'pty.sessions', 'filesystem']),
  }),
  Object.freeze({
    id: 'docker-engine', label: 'Docker engine', kind: 'container_engine',
    language: 'go', adapter: 'docker_engine', protocol: null,
    dispatchable: false, maturity: 'via-host-daemon',
    source: 'host Docker daemon, reached through the paired machine daemon',
    capabilities: Object.freeze(['container']),
  }),
  Object.freeze({
    id: 'apple-container', label: 'Apple container', kind: 'container_engine',
    language: 'swift', adapter: 'apple_container', protocol: null,
    dispatchable: false, maturity: 'via-host-daemon',
    source: 'host Apple container service, reached through the paired machine daemon',
    capabilities: Object.freeze(['container']),
  }),
  Object.freeze({
    id: 'agentsam-mcp-node', label: 'AgentSam MCP server (Node)', kind: 'mcp_server',
    language: 'javascript', adapter: null, protocol: 'mcp',
    dispatchable: false, maturity: 'live',
    source: 'src/mcp',
    capabilities: Object.freeze([]),
  }),
  Object.freeze({
    id: 'agentsam-mcp-python', label: 'AgentSam MCP server (Python)', kind: 'mcp_server',
    language: 'python', adapter: null, protocol: 'mcp',
    dispatchable: false, maturity: 'live',
    source: 'python/agentsam_sdk/mcp/server.py',
    capabilities: Object.freeze([]),
  }),
  Object.freeze({
    id: 'provider-native', label: 'Provider plugin executor', kind: 'provider_native',
    language: null, adapter: 'provider_native', protocol: null,
    dispatchable: true, maturity: 'live',
    source: 'registered plugin tools',
    capabilities: Object.freeze([]),
  }),
]);

const BY_ID = new Map(DAEMON_IMPLEMENTATIONS.map((entry) => [entry.id, entry]));
const clean = (value) => String(value ?? '').trim().toLowerCase();

/**
 * Normalize a daemon's self-description (health receipt, enrollment report,
 * stored metadata) into the registry vocabulary. Unknown implementations
 * are preserved as custom entries — a daemon we have not catalogued is
 * still a daemon; it just carries no assumed capabilities.
 */
export function normalizeDaemonImplementation(input = {}) {
  const raw = input && typeof input === 'object' ? input : {};
  const declaredId = clean(raw.daemon_implementation || raw.daemonImplementation || raw.id);
  if (declaredId && BY_ID.has(declaredId)) return BY_ID.get(declaredId);
  const implementation = clean(raw.implementation || raw.service);
  const language = clean(raw.language || raw.runtime);
  if (implementation === 'agentsamd' && language === 'rust') return BY_ID.get('agentsam-machine-rust');
  if (implementation === 'agentsamd' && language === 'python') return BY_ID.get('agentsamd-python');
  if (implementation === 'agentsamd' && (language === 'go' || language === '')) return BY_ID.get('agentsamd-go');
  if (implementation === 'execos') return BY_ID.get('execos');
  if (!implementation && !declaredId) return null;
  return Object.freeze({
    id: declaredId || implementation, label: implementation || declaredId,
    kind: DAEMON_KINDS.includes(clean(raw.kind)) ? clean(raw.kind) : 'machine_daemon',
    language: language || null,
    adapter: clean(raw.adapter || raw.runtime_adapter) || null,
    protocol: clean(raw.protocol || raw.schema) || null,
    dispatchable: false, maturity: 'custom', source: null,
    capabilities: Object.freeze([]),
  });
}

/**
 * Describe the daemon behind a stored connection row, from whatever
 * evidence the row carries: explicit daemon metadata first, then the
 * adapter. Returns null only when the row names no daemon at all.
 */
export function connectionDaemon(connection = {}) {
  const metadata = connection.metadata && typeof connection.metadata === 'object'
    ? connection.metadata
    : connection.provider_metadata && typeof connection.provider_metadata === 'object'
      ? connection.provider_metadata
      : {};
  const declared = normalizeDaemonImplementation(metadata.daemon || metadata);
  if (declared) return declared;
  const adapter = clean(connection.runtime_adapter || connection.runtimeAdapter || connection.adapter);
  if (!adapter) return null;
  const match = DAEMON_IMPLEMENTATIONS.find((entry) => entry.adapter === adapter && entry.dispatchable)
    || DAEMON_IMPLEMENTATIONS.find((entry) => entry.adapter === adapter);
  if (match) return match;
  return normalizeDaemonImplementation({ implementation: adapter, adapter });
}

/** Speaks the machine runtime protocol, whatever language it is written in. */
export function isProtocolDaemon(connection = {}) {
  const adapter = clean(connection.runtime_adapter || connection.runtimeAdapter || connection.adapter);
  if (adapter === 'agentsamd') return true;
  const daemon = connectionDaemon(connection);
  return daemon?.protocol === RUNTIME_PROTOCOL_SCHEMA;
}

function capabilityMap(connection = {}) {
  const raw = connection.capabilities || connection.capabilities_json || {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try { const parsed = JSON.parse(raw); return parsed && typeof parsed === 'object' ? parsed : {}; }
    catch { return {}; }
  }
  return {};
}

export function connectionHasCapability(connection, capability) {
  const caps = capabilityMap(connection);
  if (caps[capability] === true) return true;
  if (capability === 'pty.sessions' && caps.pty === true) return true;
  const daemon = connectionDaemon(connection);
  // Registry capabilities qualify only a dispatchable implementation; a
  // foundation daemon's future capabilities never open a gate today.
  return Boolean(daemon?.dispatchable && daemon.capabilities.includes(capability));
}

/**
 * Behavior gates, replacing name gates. Management (rename/remove) is an
 * account-record operation: any account-owned connection qualifies.
 * Credential rotation/revocation and tunnel reporting require a
 * credential-bearing daemon connection. PTY session creation requires a
 * proven pty.sessions capability on a dispatchable daemon.
 */
export function daemonQualification(connection = {}) {
  const daemon = connectionDaemon(connection);
  const authMode = clean(connection.auth_mode || connection.authMode);
  const credentialBearing = isProtocolDaemon(connection)
    || authMode === 'connection_token'
    || Number(connection.activeCredentials ?? connection.active_credentials ?? 0) > 0;
  return Object.freeze({
    daemon,
    manageable: Boolean(clean(connection.connectionId || connection.connection_id || connection.id)),
    credentialBearing,
    tunnelReporting: credentialBearing,
    ptySessions: Boolean(daemon?.dispatchable) && connectionHasCapability(connection, 'pty.sessions'),
  });
}
