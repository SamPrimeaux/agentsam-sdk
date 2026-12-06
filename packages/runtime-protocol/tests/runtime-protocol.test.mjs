import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RUNTIME_PROTOCOL_SCHEMA,
  RUNTIME_TRANSPORTS,
  capabilitiesSatisfy,
  normalizeLegacyConnection,
  normalizeArch,
  substrateFromLegacyKind,
} from '../src/index.js';

describe('agentsam.runtime.v1', () => {
  it('names the protocol schema', () => {
    assert.equal(RUNTIME_PROTOCOL_SCHEMA, 'agentsam.runtime.v1');
  });

  it('maps legacy terminal kinds to substrate without guessing their provider', () => {
    assert.deepEqual(substrateFromLegacyKind('local_device'), { substrate: 'host', target_lane: 'local' });
    assert.deepEqual(substrateFromLegacyKind('vm'), { substrate: 'vm', target_lane: 'remote' });
    assert.deepEqual(substrateFromLegacyKind('sandbox'), { substrate: 'sandbox', target_lane: 'sandbox' });
    assert.deepEqual(substrateFromLegacyKind('container'), { substrate: 'container', target_lane: null });
  });

  it('declares the native daemon loopback transport', () => {
    assert.ok(RUNTIME_TRANSPORTS.includes('loopback_http'));
  });

  it('maps legacy execos transport to adapter + transport', () => {
    const n = normalizeLegacyConnection({ transport: 'execos', transport_provider: 'direct_https' });
    assert.equal(n.runtime_adapter, 'execos_legacy');
    assert.equal(n.transport, 'direct_https');
    assert.equal(n.protocol, 'agentsam.runtime.v1');
  });

  it('maps legacy container connections to provider-native plugin execution regardless of vendor', () => {
    const docker = normalizeLegacyConnection({ transport: 'container', provider: 'local', provider_product: 'docker' });
    assert.equal(docker.runtime_adapter, 'provider_native');
    assert.equal(docker.transport, 'provider_api');

    const sandbox = normalizeLegacyConnection({ transport: 'container', provider: 'cloudflare', provider_product: 'sandbox' });
    assert.equal(sandbox.runtime_adapter, 'provider_native');
    assert.equal(sandbox.transport, 'provider_api');

    const custom = normalizeLegacyConnection({ transport: 'container', provider: 'custom', provider_product: 'machine' });
    assert.equal(custom.runtime_adapter, 'provider_native');
    assert.equal(custom.transport, 'provider_api');
  });

  it('preserves declared adapters and never invents an adapter or transport', () => {
    assert.equal(normalizeLegacyConnection({ transport: 'direct_https' }).runtime_adapter, null);
    assert.equal(normalizeLegacyConnection({ transport: 'unconfigured' }).transport, null);
    assert.equal(normalizeLegacyConnection({
      provider: 'cloudflare', provider_product: 'sandbox', transport: 'service_binding',
    }).runtime_adapter, 'cloudflare_sandbox');
    assert.equal(normalizeLegacyConnection({
      provider: 'local', provider_product: 'docker', transport: 'local_socket',
    }).runtime_adapter, 'docker_engine');
    assert.equal(normalizeLegacyConnection({
      runtime_adapter: 'agentsamd', provider: 'cloudflare', provider_product: 'sandbox', transport: 'direct_https',
    }).runtime_adapter, 'agentsamd');
  });

  it('normalizes arch vocabulary', () => {
    assert.equal(normalizeArch('x64'), 'x86_64');
    assert.equal(normalizeArch('arm64'), 'arm64');
  });

  it('hard-fails missing required capabilities', () => {
    const r = capabilitiesSatisfy(
      { pty: true, docker: true },
      { pty: true, docker: false },
    );
    assert.equal(r.ok, false);
    assert.deepEqual(r.missing, ['docker']);
  });
});
