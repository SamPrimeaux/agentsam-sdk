import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { invoke as agentsamdInvoke, parseResponse as agentsamdParse } from '../src/adapters/agentsamd.js';
import { parseResponse as execosParse } from '../src/adapters/execos-legacy.js';
import { createProviderNativeAdapter } from '../src/adapters/provider-native.js';
import { dispatch } from '../src/dispatch.js';
import { createRuntimeClient } from '../src/client.js';

const ok200 = (body) => ({ ok: true, status: 200, json: async () => body });
const conn = { id: 'c1', runtime_adapter: 'agentsamd', base_url: 'http://d.test', token: 't' };

describe('runtime enforcement: explicit success signals', () => {
  it('agentsamd invoke rejects an error payload without an explicit ok:true', async () => {
    const fetch = async () => ok200({ error: { code: 'fs_denied', message: 'no' } });
    const out = await agentsamdInvoke({ connection: conn, operation: 'filesystem.list', input: {}, fetch });
    assert.equal(out.ok, false);
    assert.equal(out.error.code, 'runtime_result_invalid');
    assert.equal(out.retryable, false);
  });

  it('agentsamd invoke rejects an empty body without an explicit ok:true', async () => {
    const fetch = async () => ok200(null);
    const out = await agentsamdInvoke({ connection: conn, operation: 'filesystem.list', input: {}, fetch });
    assert.equal(out.ok, false);
    assert.equal(out.error.code, 'runtime_result_invalid');
  });

  it('agentsamd invoke still accepts an explicit ok:true result envelope', async () => {
    const fetch = async () => ok200({ ok: true, entries: [] });
    const out = await agentsamdInvoke({ connection: conn, operation: 'filesystem.list', input: {}, fetch });
    assert.equal(out.ok, true);
    assert.deepEqual(out.result, { ok: true, entries: [] });
  });

  it('agentsamd invoke still accepts a bare result object without error signals', async () => {
    const fetch = async () => ok200({ entries: ['a'] });
    const out = await agentsamdInvoke({ connection: conn, operation: 'filesystem.list', input: {}, fetch });
    assert.equal(out.ok, true);
  });

  it('exec parseResponse rejects a signal-less body even on HTTP 200', async () => {
    for (const parse of [agentsamdParse, execosParse]) {
      const out = parse({ ok: true, status: 200 }, {});
      assert.equal(out.ok, false);
      assert.equal(out.error.code, 'runtime_result_invalid');
    }
  });

  it('exec parseResponse rejects an error payload on HTTP 200', async () => {
    const out = agentsamdParse({ ok: true, status: 200 }, { error: { code: 'x', message: 'y' } });
    assert.equal(out.ok, false);
    assert.equal(out.error.code, 'runtime_result_invalid');
  });

  it('exec parseResponse still accepts an exit code, a timeout report, or explicit ok:true', async () => {
    const res = { ok: true, status: 200 };
    assert.equal(agentsamdParse(res, { exit_code: 0 }).ok, true);
    assert.equal(agentsamdParse(res, { exit_code: 7 }).exit_code, 7);
    assert.equal(agentsamdParse(res, { timed_out: true }).ok, true);
    assert.equal(agentsamdParse(res, { ok: true }).ok, true);
  });
});

describe('runtime enforcement: provider-native result presence', () => {
  const base = { account_id: 'a', plugin_id: 'p', plugin_installation_id: 'i', runtime_adapter: 'provider_native', runtime_tools: { 'filesystem.list': 'fs.list' } };

  it('provider-native invoke refuses an empty tool result', async () => {
    const adapter = createProviderNativeAdapter(async () => undefined);
    await assert.rejects(
      adapter.invoke({ connection: base, operation: 'filesystem.list', input: {} }),
      { code: 'provider_native_result_invalid' },
    );
  });

  it('provider-native reports the refusal without retry through dispatch', async () => {
    const adapter = createProviderNativeAdapter(async () => undefined);
    const out = await dispatch({
      connections: [{ ...base, id: 'c9' }],
      job: { operation: 'filesystem.list', input: {} },
      fetch: async () => { throw new Error('must not fetch'); },
      adapters: { provider_native: adapter },
      maxAttempts: 3,
      sleep: async () => {},
    });
    assert.equal(out.ok, false);
    assert.equal(out.error.code, 'provider_native_result_invalid');
    assert.equal(out.attempts.length, 1);
  });

  it('provider-native still accepts a real tool result', async () => {
    const adapter = createProviderNativeAdapter(async () => ({ ok: true, result: { entries: [] } }));
    const out = await adapter.invoke({ connection: base, operation: 'filesystem.list', input: {} });
    assert.equal(out.ok, true);
  });
});

describe('runtime enforcement: fail-closed credentials', () => {
  const store = (connection) => async () => [connection];
  const noFetch = async () => { throw new Error('must not send an unauthenticated request'); };

  it('unknown auth_mode is refused before any request is sent', async () => {
    const client = createRuntimeClient({
      connectionStore: store({ id: 'c1', account_id: 'a', execution_lane: 'local', runtime_adapter: 'agentsamd', base_url: 'http://d.test', provider: 'local', substrate: 'host', transport: 'direct_https', auth_mode: 'magic_token', status: 'ready', is_active: 1,
        filesystem_capabilities: { schema: 'agentsam.machine-fs.v1', operations: ['list'] } }),
      adapters: { agentsamd: (await import('../src/adapters/agentsamd.js')) },
      fetch: noFetch,
    });
    await assert.rejects(client.invoke({ accountId: 'a', lane: 'local', operation: 'filesystem.list' }), {
      code: 'runtime_auth_mode_unsupported',
    });
  });

  it('absent auth config is refused before any request is sent', async () => {
    const client = createRuntimeClient({
      connectionStore: store({ id: 'c1', account_id: 'a', execution_lane: 'local', runtime_adapter: 'agentsamd', base_url: 'http://d.test', provider: 'local', substrate: 'host', transport: 'direct_https', status: 'ready', is_active: 1,
        filesystem_capabilities: { schema: 'agentsam.machine-fs.v1', operations: ['list'] } }),
      adapters: { agentsamd: (await import('../src/adapters/agentsamd.js')) },
      fetch: noFetch,
    });
    await assert.rejects(client.invoke({ accountId: 'a', lane: 'local', operation: 'filesystem.list' }), {
      code: 'runtime_auth_mode_required',
    });
  });

  it("explicit 'none' still runs without a credential", async () => {
    const client = createRuntimeClient({
      connectionStore: store({ id: 'c1', account_id: 'a', execution_lane: 'local', runtime_adapter: 'test', base_url: 'http://d.test', provider: 'local', substrate: 'host', transport: 'direct_https', auth_mode: 'none', status: 'ready', is_active: 1 }),
      adapters: { test: { supportsOperation: () => true, async invoke() { return { ok: true, result: {} }; } } },
      fetch: noFetch,
    });
    const out = await client.invoke({ accountId: 'a', lane: 'local', operation: 'filesystem.list' });
    assert.equal(out.connection_id, 'c1');
  });
});
