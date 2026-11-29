import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listCloudflareConnectionRecords } from '../src/credential.js';

const owner = 'au_local_media';
const account = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function databaseWith(rows) {
  let lastSql = '';
  return {
    get lastSql() { return lastSql; },
    DB: {
      prepare(sql) {
        lastSql = sql;
        return {
          bind(value) {
            assert.equal(value, owner);
            return {
              async all() {
                const activeOnly = /COALESCE\(is_active, 1\) = 1/.test(lastSql);
                const excludeRevoked = /revoked_at IS NULL OR revoked_at = 0/.test(lastSql);
                return {
                  results: rows.filter((row) =>
                    (!activeOnly || Number(row.is_active ?? 1) === 1) &&
                    (!excludeRevoked || row.revoked_at == null || Number(row.revoked_at) === 0),
                  ),
                };
              },
            };
          },
        };
      },
    },
  };
}

function connectionRow(overrides = {}) {
  return {
    account_id: owner,
    provider: 'cloudflare',
    account_identifier: account,
    account_display: 'Test Cloudflare account',
    scopes: 'd1.read d1.write',
    expires_at: 1,
    metadata_json: JSON.stringify({ is_preferred: true, status: 'connected' }),
    is_active: 0,
    revoked_at: null,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

test('inactive expired Cloudflare grants remain diagnosable without being listed as active', async () => {
  const env = databaseWith([connectionRow()]);

  assert.deepEqual(await listCloudflareConnectionRecords(env, owner), []);
  assert.match(env.lastSql, /COALESCE\(is_active, 1\) = 1/);

  const inactive = await listCloudflareConnectionRecords(env, owner, { includeInactive: true });
  assert.equal(inactive.length, 1);
  assert.equal(inactive[0].status, 'expired');
  assert.equal(inactive[0].preferred, true);
  assert.doesNotMatch(env.lastSql, /COALESCE\(is_active, 1\) = 1/);
});

test('inactive rows explicitly revoked by the provider are never exposed as recoverable', async () => {
  const env = databaseWith([connectionRow({ revoked_at: Math.floor(Date.now() / 1000) })]);
  assert.deepEqual(
    await listCloudflareConnectionRecords(env, owner, { includeInactive: true }),
    [],
  );
  assert.match(env.lastSql, /revoked_at IS NULL OR revoked_at = 0/);
});
