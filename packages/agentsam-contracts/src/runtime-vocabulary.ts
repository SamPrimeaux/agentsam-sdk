/** Canonical portable runtime vocabulary. Transport, adapter and substrate are independent. */
export const RUNTIME_PROTOCOL_SCHEMA = 'agentsam.runtime.v1';

/** Provider of compute, independent of who operates it. A label does not imply a working adapter. */
export const RUNTIME_PROVIDERS = Object.freeze([
  'local',
  'google_cloud',
  'cloudflare',
  'aws',
  'azure',
  'fly',
  'github',
  'custom',
] as const);

/** What kind of computer/environment. */
export const RUNTIME_SUBSTRATES = Object.freeze([
  'host',
  'vm',
  'container',
  'sandbox',
  'workstation',
  'microvm',
  'kubernetes',
  'isolate',
] as const);

export const RUNTIME_LIFECYCLES = Object.freeze([
  'persistent',
  'scale_to_zero',
  'ephemeral',
  'job',
] as const);

/**
 * What speaks agentsam.runtime.v1 on the instance.
 * ExecOS is an adapter implementation — never a transport.
 */
export const RUNTIME_ADAPTERS = Object.freeze([
  'agentsamd',
  'execos_legacy',
  'cloudflare_sandbox',
  // Vocabulary only: a discovered Cloudflare Containers application is
  // registered under this adapter with exec/pty false until a deployed
  // Worker/Durable Object binding actually backs it. Naming the adapter
  // never makes it dispatchable (see ADAPTERS in dispatch.js).
  'cloudflare_container',
  'docker_engine',
  'apple_container',
  'ssh',
  'provider_native',
] as const);

/**
 * @deprecated Legacy persisted target labels, not hosting ownership.
 * Never infer an agent environment type from one of these labels.
 */
export const RUNTIME_OWNERSHIP = Object.freeze(['localized', 'remote', 'sandbox'] as const);

/** How Studio/IAM reaches the adapter. */
export const RUNTIME_TRANSPORTS = Object.freeze([
  'direct_https',
  'direct_wss',
  'loopback_http',
  'cloudflare_tunnel',
  'vpc_service',
  'vpc_network',
  'service_binding',
  'local_socket',
  'provider_api',
  'ssh',
] as const);

export const RUNTIME_AUTH_MODES = Object.freeze([
  'connection_token',
  'platform_bridge',
  'bridge_key',
  'service_binding',
] as const);

/** Capability keys — discovered, never inferred from provider alone. */
export const RUNTIME_CAPABILITY_KEYS = Object.freeze([
  'exec',
  'pty',
  'filesystem',
  'filesystem.list',
  'filesystem.read',
  'filesystem.write',
  'filesystem.preview',
  'persistent_filesystem',
  'process',
  'pty.sessions',
  'git',
  'container',
  'container.list',
  'container.inspect',
  'container.create',
  'container.start',
  'container.stop',
  'container.connect',
  'container.delete',
  'container.logs',
  'container.exec',
  'container.apple_container',
  'container.docker',
  'container.filesystem',
  'docker',
  'gpu',
  'browser',
  'gui',
  'ports',
  'snapshot',
] as const);

/** @deprecated use RUNTIME_ADAPTERS */
export const RUNTIME_KINDS = RUNTIME_ADAPTERS;
