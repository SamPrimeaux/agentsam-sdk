/** Legacy descriptor normalization; vocabulary is generated from agentsam-contracts. */
import { RUNTIME_PROTOCOL_SCHEMA, RUNTIME_TRANSPORTS } from "./vocabulary.generated.js";
export * from "./vocabulary.generated.js";

/**
 * Map legacy terminal_instances.kind → substrate.
 * @param {'local_device'|'vm'|'sandbox'|string} kind
 */
export function substrateFromLegacyKind(kind) {
  const k = String(kind || '').trim().toLowerCase();
  // Legacy kind describes the environment, never the infrastructure owner.
  // A VM is not necessarily Google Cloud; a sandbox is not necessarily Cloudflare.
  if (k === 'local_device') return { substrate: 'host', target_lane: 'local' };
  if (k === 'vm') return { substrate: 'vm', target_lane: 'remote' };
  if (k === 'sandbox') return { substrate: 'sandbox', target_lane: 'sandbox' };
  if (k === 'container') return { substrate: 'container', target_lane: null };
  return { substrate: null, target_lane: null };
}

/**
 * Map legacy connection transport + transport_provider → adapter + transport.
 * @param {{ transport?: string, transport_provider?: string, runtime_adapter?: string, provider?: string, provider_product?: string }} row
 */
export function normalizeLegacyConnection(row = {}) {
  const legacyTransport = String(row.transport || '').trim().toLowerCase();
  const legacyProvider = String(row.transport_provider || '').trim().toLowerCase();

  // Adapter identity is independent of compute provider and transport.
  // Preserve explicit adapter selections, including custom/unknown values for
  // the caller to validate. Infer only from unambiguous legacy product signals.
  const declaredAdapter = String(row.runtime_adapter || '').trim().toLowerCase();
  const provider = String(row.provider || '').trim().toLowerCase();
  const product = String(row.provider_product || '').trim().toLowerCase();
  let runtime_adapter = declaredAdapter || null;
  if (!runtime_adapter) {
    if (legacyTransport === 'execos') runtime_adapter = 'execos_legacy';
    else if (legacyTransport === 'container') runtime_adapter = 'provider_native';
    else if (product === 'agentsamd') runtime_adapter = 'agentsamd';
    else if (provider === 'cloudflare' && product === 'sandbox') runtime_adapter = 'cloudflare_sandbox';
    else if (product === 'cloudflare_sandbox') runtime_adapter = 'cloudflare_sandbox';
    else if (product === 'cloudflare_container') runtime_adapter = 'cloudflare_container';
    else if (product === 'docker') runtime_adapter = 'docker_engine';
    else if (product === 'apple_container') runtime_adapter = 'apple_container';
  }

  const declaredTransport = legacyProvider || legacyTransport;
  let transport = declaredTransport === 'platform_vpc'
    ? 'vpc_service'
    : RUNTIME_TRANSPORTS.includes(declaredTransport)
      ? declaredTransport
      : null;

  if (!transport && legacyTransport === 'container') transport = 'provider_api';
  // An absent/unknown transport is not proof that an HTTPS endpoint exists.

  return {
    protocol: RUNTIME_PROTOCOL_SCHEMA,
    runtime_adapter,
    transport,
  };
}

/**
 * Normalize arch vocabulary (live GCP still has x64).
 * @param {string|null|undefined} arch
 */
export function normalizeArch(arch) {
  const a = String(arch || '').trim().toLowerCase();
  if (!a) return null;
  if (a === 'x64' || a === 'amd64' || a === 'x86_64') return 'x86_64';
  if (a === 'arm64' || a === 'aarch64') return 'arm64';
  return a;
}

/**
 * Hard-constraint check: every required capability must be true on candidate.
 * @param {Record<string, boolean>} required
 * @param {Record<string, boolean>} available
 * @returns {{ ok: boolean, missing: string[] }}
 */
export function capabilitiesSatisfy(required = {}, available = {}) {
  const missing = [];
  for (const [key, need] of Object.entries(required)) {
    if (!need) continue;
    if (available[key] !== true) missing.push(key);
  }
  return { ok: missing.length === 0, missing };
}
