import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import {
  encryptVaultSecret,
  importVaultMasterKey,
  mintVaultMasterKeyV1,
} from '@inneranimalmedia/agentsam-vault';
import { handleCompletefulWebhook } from './completeful.js';

function makeDb({ webhooks = [], secrets = [] } = {}) {
  const events = [];
  const audits = [];
  const usage = [];
  const webhookUpdates = [];
  return {
    events,
    audits,
    usage,
    webhookUpdates,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (sql.includes('FROM agentsam_webhooks')) {
                const [topic, providerWebhookId, resourceId] = args;
                return {
                  results: webhooks.filter((row) => row.provider === 'completeful'
                    && row.status === 'active'
                    && JSON.parse(row.events_json).includes(topic)
                    && (!providerWebhookId || row.provider_webhook_id === providerWebhookId)
                    && (!resourceId || row.provider_resource_id === resourceId)),
                };
              }
              if (sql.includes('FROM user_secrets')) {
                const [accountId, provider, kind] = args;
                return { results: secrets.filter((row) => row.account_id === accountId
                  && row.service_name === provider && row.kind === kind && row.is_active === 1) };
              }
              return { results: [] };
            },
            async first() {
              if (sql.includes('FROM agentsam_webhook_events')) {
                const [accountId, provider, dedupeKey] = args;
                return events.find((row) => row.account_id === accountId
                  && row.provider === provider && row.dedupe_key === dedupeKey) || null;
              }
              return null;
            },
            async run() {
              if (sql.includes('INSERT INTO agentsam_webhook_events')) {
                const [id, tenant_id, account_id, webhook_id, provider, event_type,
                  event_id, provider_event_id, provider_object_id, dedupe_key, status,
                  signature_valid, payload_json, headers_json, metadata_json, error_code,
                  error_message, processing_error, provider_created_at_unix,
                  received_at_unix, processed_at_unix, payload_expires_at_unix, expires_at_unix] = args;
                if (events.some((row) => row.account_id === account_id && row.provider === provider && row.dedupe_key === dedupe_key)) {
                  return { meta: { changes: 0 } };
                }
                events.push({ id, tenant_id, account_id, webhook_id, provider, event_type,
                  event_id, provider_event_id, provider_object_id, dedupe_key, status,
                  signature_valid, payload_json, headers_json, metadata_json, error_code,
                  error_message, processing_error, provider_created_at_unix,
                  received_at_unix, processed_at_unix, payload_expires_at_unix, expires_at_unix });
                return { meta: { changes: 1 } };
              }
              if (sql.includes('UPDATE agentsam_webhooks')) webhookUpdates.push(args);
              if (sql.includes('UPDATE user_secrets')) usage.push(args);
              if (sql.includes('INSERT INTO secret_audit_log')) audits.push(args);
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

async function makeVaultSecret(masterKey, accountId, secretName, value) {
  return {
    id: 'usec_completeful_webhook',
    account_id: accountId,
    secret_name: secretName,
    service_name: 'completeful',
    secret_value_encrypted: await encryptVaultSecret(
      await importVaultMasterKey(masterKey), value,
      `${accountId}:completeful:${secretName}`,
    ),
    secret_type: 'token',
    kind: 'credential_bundle',
    scopes_json: '[]',
    expires_at: null,
    is_active: 1,
    metadata_json: JSON.stringify({ key_version: 1, aad_bound: true, purpose: 'webhook_signing', last4: value.slice(-4) }),
  };
}

function signedRequest(body, secret, providerWebhookId = 'wh_1') {
  const rawBody = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return new Request('https://agentsam.example/api/webhooks/completeful', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-capp-signature': `t=${timestamp},v1=${signature}`,
      'x-capp-webhook-id': providerWebhookId,
    },
    body: rawBody,
  });
}

test('Completeful receiver resolves the exact account Vault secret and records an account-owned event', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const signingSecret = 'whsec_account_a_only';
  const secretName = 'webhook:shop_1:order:created';
  const db = makeDb({
    webhooks: [{ id: 'awh_account_a', account_id: 'acct_a', provider: 'completeful',
      provider_webhook_id: 'wh_1', provider_resource_id: 'shop_1',
      events_json: '["order:created"]', secret_ref: 'usec_completeful_webhook', status: 'active' }],
    secrets: [await makeVaultSecret(masterKey, 'acct_a', secretName, signingSecret)],
  });
  const body = { id: 'evt_1', type: 'order:created', created: Math.floor(Date.now() / 1000), data: { shop_id: 'shop_1', order_id: 'order_1' } };
  const response = await handleCompletefulWebhook(signedRequest(body, signingSecret), {
    DB: db,
    VAULT_MASTER_KEY: masterKey,
    COMPLETEFUL_WEBHOOK_SECRET: 'must-not-be-used',
  });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.received, true);
  assert.equal(db.events.length, 1);
  assert.equal(db.events[0].account_id, 'acct_a');
  assert.equal(db.events[0].webhook_id, 'awh_account_a');
  assert.equal(db.events[0].status, 'received');
  assert.equal(db.events[0].signature_valid, 1);
  assert.equal(db.webhookUpdates.length, 1);
  assert.equal(db.usage.length, 1);
  assert.equal(db.audits.length, 1);
});

test('Completeful receiver rejects ambiguous cross-account registrations and never falls back to a Worker secret', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const signingSecret = 'whsec_account_a_only';
  const secretName = 'webhook:shop_1:order:created';
  const secretA = await makeVaultSecret(masterKey, 'acct_a', secretName, signingSecret);
  const db = makeDb({
    webhooks: [
      { id: 'awh_account_a', account_id: 'acct_a', provider: 'completeful', provider_webhook_id: 'wh_1',
        provider_resource_id: 'shop_1', events_json: '["order:created"]', secret_ref: secretA.id, status: 'active' },
      { id: 'awh_account_b', account_id: 'acct_b', provider: 'completeful', provider_webhook_id: 'wh_1',
        provider_resource_id: 'shop_1', events_json: '["order:created"]', secret_ref: secretA.id, status: 'active' },
    ],
    secrets: [secretA],
  });
  const body = { id: 'evt_2', type: 'order:created', data: { shop_id: 'shop_1' } };
  const response = await handleCompletefulWebhook(signedRequest(body, signingSecret), {
    DB: db, VAULT_MASTER_KEY: masterKey, COMPLETEFUL_WEBHOOK_SECRET: signingSecret,
  });
  assert.equal(response.status, 401);
  assert.equal(db.events.length, 0);

  const noRegistry = makeDb();
  const missing = await handleCompletefulWebhook(signedRequest(body, signingSecret), {
    DB: noRegistry, VAULT_MASTER_KEY: masterKey, COMPLETEFUL_WEBHOOK_SECRET: signingSecret,
  });
  assert.equal(missing.status, 401);
  assert.equal(noRegistry.events.length, 0);
});
