// Generated from packages/agentsam-contracts/src/runtime-vocabulary.ts. Do not edit.
const RUNTIME_PROTOCOL_SCHEMA = "agentsam.runtime.v1";
const RUNTIME_PROVIDERS = Object.freeze([
  "local",
  "google_cloud",
  "cloudflare",
  "aws",
  "azure",
  "fly",
  "github",
  "custom"
]);
const RUNTIME_SUBSTRATES = Object.freeze([
  "host",
  "vm",
  "container",
  "sandbox",
  "workstation",
  "microvm",
  "kubernetes",
  "isolate"
]);
const RUNTIME_LIFECYCLES = Object.freeze([
  "persistent",
  "scale_to_zero",
  "ephemeral",
  "job"
]);
const RUNTIME_ADAPTERS = Object.freeze([
  "agentsamd",
  "execos_legacy",
  "cloudflare_sandbox",
  // Vocabulary only: a discovered Cloudflare Containers application is
  // registered under this adapter with exec/pty false until a deployed
  // Worker/Durable Object binding actually backs it. Naming the adapter
  // never makes it dispatchable (see ADAPTERS in dispatch.js).
  "cloudflare_container",
  "docker_engine",
  "apple_container",
  "ssh",
  "provider_native"
]);
const RUNTIME_OWNERSHIP = Object.freeze(["localized", "remote", "sandbox"]);
const RUNTIME_TRANSPORTS = Object.freeze([
  "direct_https",
  "direct_wss",
  "loopback_http",
  "cloudflare_tunnel",
  "vpc_service",
  "vpc_network",
  "service_binding",
  "local_socket",
  "provider_api",
  "ssh"
]);
const RUNTIME_AUTH_MODES = Object.freeze([
  "connection_token",
  "platform_bridge",
  "bridge_key",
  "service_binding"
]);
const RUNTIME_CAPABILITY_KEYS = Object.freeze([
  "exec",
  "pty",
  "filesystem",
  "filesystem.list",
  "filesystem.read",
  "filesystem.write",
  "filesystem.preview",
  "persistent_filesystem",
  "process",
  "pty.sessions",
  "git",
  "container",
  "container.list",
  "container.inspect",
  "container.create",
  "container.start",
  "container.stop",
  "container.connect",
  "container.delete",
  "container.logs",
  "container.exec",
  "container.apple_container",
  "container.docker",
  "container.filesystem",
  "docker",
  "gpu",
  "browser",
  "gui",
  "ports",
  "snapshot"
]);
const RUNTIME_KINDS = RUNTIME_ADAPTERS;
export {
  RUNTIME_ADAPTERS,
  RUNTIME_AUTH_MODES,
  RUNTIME_CAPABILITY_KEYS,
  RUNTIME_KINDS,
  RUNTIME_LIFECYCLES,
  RUNTIME_OWNERSHIP,
  RUNTIME_PROTOCOL_SCHEMA,
  RUNTIME_PROVIDERS,
  RUNTIME_SUBSTRATES,
  RUNTIME_TRANSPORTS
};
