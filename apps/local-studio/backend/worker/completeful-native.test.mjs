import assert from 'node:assert/strict';
import test from 'node:test';
import { executeCompletefulNative } from './completeful-native.js';
import { openVaultRow, mintVaultMasterKeyV1 } from '@inneranimalmedia/agentsam-vault';

async function withFetch(handler, run) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try { return await run(); } finally { globalThis.fetch = original; }
}

test('native Completeful design execution uses the shared CAPP client and invocation idempotency', async () => {
  let request = null;
  await withFetch(async (url, init) => {
    request = { url: String(url), init };
    return new Response(JSON.stringify({ id: 'design_1' }), { status: 201, headers: { 'x-request-id': 'req_design' } });
  }, async () => {
    const result = await executeCompletefulNative(
      { CAPP_KEY: 'capp_test_account_key' },
      { tool_key: 'completeful_design_create', handler_config: { operation: 'design.create' } },
      { body: { name: 'Test design', shop_id: 'shop_1' } },
      { accountId: 'acct_1', context: { agentRunId: 'run_1', callIndex: 3 } },
    );
    assert.deepEqual(result.output, { id: 'design_1' });
    assert.equal(request.init.headers.get('Authorization'), 'Bearer capp_test_account_key');
    assert.equal(request.init.headers.get('Idempotency-Key'), 'agentsam:run_1:completeful.design.create:3');
    assert.equal(new URL(request.url).pathname, '/v1/designs');
    assert.equal(JSON.parse(request.init.body).name, 'Test design');
  });
});

test('native Completeful order quote uses the shared quote endpoint without a customer API env binding', async () => {
  let request = null;
  await withFetch(async (url, init) => {
    request = { url: String(url), init };
    return new Response(JSON.stringify({ quote: { total: 12.5 } }), { status: 200 });
  }, async () => {
    const result = await executeCompletefulNative(
      { CAPP_KEY: 'capp_test_account_key' },
      { tool_key: 'completeful_order_quote', handler_config: { operation: 'order.quote' } },
      { shop_id: 'shop_1', body: { line_items: [{ variant_id: 'var_1', quantity: 1 }] } },
      { accountId: 'acct_1', context: {} },
    );
    assert.deepEqual(result.output, { quote: { total: 12.5 } });
    assert.equal(new URL(request.url).pathname, '/v1/shops/shop_1/orders/quote');
    assert.deepEqual(JSON.parse(request.init.body), { line_items: [{ variant_id: 'var_1', quantity: 1 }] });
  });
});


function makeVaultDb() {
  const rows = [];
  const webhookRows = [];
  return {
    rows,
    webhookRows,
    prepare(sql) {
      return {
        async all() { return { results: [] }; },
        bind(...args) {
          return {
            async all() { return { results: [] }; },
            async first() {
              if (sql.includes('SELECT id, events_json FROM agentsam_webhooks')) {
                return webhookRows.find((row) => row.id === args[0] && row.account_id === args[1]) || null;
              }
              if (sql.includes('FROM agentsam_webhooks')) {
                return webhookRows.find((row) => row.account_id === args[0]
                  && row.provider_resource_id === args[1]
                  && JSON.parse(row.events_json || '[]').includes(args[2])) || null;
              }
              if (sql.includes('SELECT id, kind, metadata_json FROM user_secrets')) {
                return rows.find((row) => row.account_id === args[0]
                  && row.service_name === args[1] && row.secret_name === args[2] && row.is_active === 1) || null;
              }
              if (sql.includes('SELECT id FROM user_secrets')) {
                return rows.find((row) => row.account_id === args[0]
                  && row.secret_name === args[1] && row.service_name === args[2]) || null;
              }
              return null;
            },
            async run() {
              if (sql.includes('INSERT INTO agentsam_webhooks')) {
                const [id, account_id, connection_ref, provider_webhook_id, provider_resource_id,
                  endpoint_url, secret_ref, events_json, metadata_json] = args;
                webhookRows.push({ id, account_id, provider: 'completeful', connection_ref,
                  provider_webhook_id, provider_resource_id, endpoint_url, secret_ref,
                  events_json, metadata_json, status: 'active' });
              }
              if (sql.includes('UPDATE agentsam_webhooks')) {
                const [connection_ref, provider_webhook_id, provider_resource_id, endpoint_url,
                  secret_ref, events_json, metadata_json, id, account_id] = args;
                const row = webhookRows.find((item) => item.id === id && item.account_id === account_id);
                if (row) Object.assign(row, { connection_ref, provider_webhook_id: provider_webhook_id || row.provider_webhook_id,
                  provider_resource_id, endpoint_url, secret_ref, events_json, metadata_json, status: 'active' });
              }
              if (sql.includes('INSERT INTO user_secrets')) {
                const [id, account_id, secret_name, secret_value_encrypted, secret_type, kind,
                  description, service_name, scopes_json, created_at, updated_at, metadata_json] = args;
                rows.push({ id, account_id, secret_name, secret_value_encrypted, secret_type, kind,
                  description, service_name, scopes_json, is_active: 1, created_at, updated_at, metadata_json });
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

test('Completeful webhook ensure generates and stores its signing secret in the account Vault', async () => {
  const DB = makeVaultDb();
  const env = { CAPP_KEY: 'capp_test_account_key', VAULT_MASTER_KEY: mintVaultMasterKeyV1(), DB };
  let posted = null;
  await withFetch(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (init.method === 'GET') return new Response(JSON.stringify({ items: [] }), { status: 200 });
    posted = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: 'wh_1', topic: posted.topic, url: posted.url, secret: 'provider-echo-secret' }), { status: 201 });
  }, async () => {
    const result = await executeCompletefulNative(
      env,
      { tool_key: 'completeful_webhook_ensure', handler_config: { operation: 'webhooks.ensure' } },
      { shop_id: 'shop_1', topic: 'order:created', url: 'https://example.com/hooks/completeful' },
      { accountId: 'acct_1', context: { agentRunId: 'run_webhook', callIndex: 1 } },
    );
    assert.equal(result.created, true);
    assert.equal(result.webhook.secret, undefined);
    assert.equal(JSON.stringify(result).includes(posted.secret), false);
  });
  assert.match(posted.secret, /^whsec_[a-f0-9]{64}$/);
  assert.equal(DB.rows.length, 1);
  assert.equal(DB.webhookRows.length, 1);
  assert.equal(DB.webhookRows[0].account_id, 'acct_1');
  assert.equal(DB.webhookRows[0].provider_resource_id, 'shop_1');
  assert.deepEqual(JSON.parse(DB.webhookRows[0].events_json), ['order:created']);
  assert.equal(DB.webhookRows[0].secret_ref, DB.rows[0].id);
  const row = DB.rows[0];
  assert.equal(row.account_id, 'acct_1');
  assert.equal(row.service_name, 'completeful');
  assert.equal(row.kind, 'credential_bundle');
  assert.notEqual(row.secret_value_encrypted, posted.secret);
  const aad = `acct_1:completeful:${row.secret_name}`;
  const opened = await openVaultRow(env, row, aad);
  assert.equal(opened.value, posted.secret);
  const metadata = JSON.parse(row.metadata_json);
  assert.equal(metadata.purpose, 'webhook_signing');
});
