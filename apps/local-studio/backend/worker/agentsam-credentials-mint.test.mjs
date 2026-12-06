import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mintStudioCredential,
  resolveCredentialScopes,
  rotateStudioCredential,
} from './agentsam-credentials-mint.js';

const CAPABILITIES = [
  { capability_key: 'models.list', domain: 'models', is_mutating: 0 },
  { capability_key: 'models.invoke', domain: 'models', is_mutating: 1 },
  { capability_key: 'mcp.servers.read', domain: 'mcp.servers', is_mutating: 0 },
  { capability_key: 'mcp.servers.write', domain: 'mcp.servers', is_mutating: 1 },
  { capability_key: 'terminal.manage', domain: 'terminal', is_mutating: 1 },
];

function scopeDb(rows = CAPABILITIES) {
  return {
    prepare(sql) {
      return {
        async all() {
          assert.match(sql, /agentsam_capabilities/);
          return { results: rows };
        },
      };
    },
  };
}

test('personal API keys retain account-wide default authority', async () => {
  assert.deepEqual(await resolveCredentialScopes(scopeDb(), 'account', {}), ['*']);
  assert.deepEqual(await resolveCredentialScopes(scopeDb(), 'account', { permissions: 'all' }), ['*']);
});

test('custom keys cannot silently fall back to wildcard authority', async () => {
  await assert.rejects(
    resolveCredentialScopes(scopeDb(), 'account', { permissions: 'custom' }),
    /scopes_required/,
  );
  await assert.rejects(
    resolveCredentialScopes(scopeDb(), 'account', { permissions: 'restricted' }),
    /scopes_required/,
  );
});

test('service bridge keys require explicit scopes and cannot receive wildcard authority', async () => {
  await assert.rejects(
    resolveCredentialScopes(scopeDb(), 'service', { permissions: 'all' }),
    /scopes_required/,
  );
  await assert.rejects(
    resolveCredentialScopes(scopeDb(), 'service', { scopes: ['*'] }),
    /service_wildcard_forbidden/,
  );
  assert.deepEqual(
    await resolveCredentialScopes(scopeDb(), 'service', { scopes: ['mcp.servers.read'] }),
    ['mcp.servers.read'],
  );
  assert.deepEqual(
    await resolveCredentialScopes(scopeDb(), 'service', { scopes: ['terminal.manage'] }),
    ['terminal.manage'],
  );
  await assert.rejects(
    resolveCredentialScopes(scopeDb(), 'service', { scopes: ['terminal.not-real'] }),
    /unknown_scopes/,
  );
});

test('service read-only preset includes only active non-mutating capabilities', async () => {
  assert.deepEqual(
    await resolveCredentialScopes(scopeDb(), 'service', { permissions: 'read-only' }),
    ['mcp.servers.read', 'models.list'],
  );
});

function credentialDb({ current, revokeChanges = 1, subjects = {} } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        async all() {
          if (/agentsam_capabilities/.test(sql)) return { results: CAPABILITIES };
          return { results: [] };
        },
        bind(...values) {
          calls.push({ sql, values });
          return {
            async first() {
              if (/SELECT id, account_id, label/.test(sql)) return current || null;
              if (/FROM code_repositories/.test(sql)) return subjects.repo || null;
              if (/FROM terminal_instances/.test(sql)) return subjects.instance || null;
              if (/FROM terminal_connections/.test(sql)) return subjects.connection || null;
              return null;
            },
            async all() {
              if (/agentsam_capabilities/.test(sql)) return { results: CAPABILITIES };
              return { results: [] };
            },
            async run() {
              if (/UPDATE agentsam_api_credentials[\\s\\S]*SET revoked_at_unix/.test(sql)) {
                return { meta: { changes: revokeChanges } };
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

test('minted service credentials are account-bound, explicitly scoped and hash-only at rest', async () => {
  const db = credentialDb();
  const minted = await mintStudioCredential({ DB: db }, {
    accountId: 'account_123',
    kind: 'service',
    name: 'CI bridge',
    clientType: 'ci',
    scopes: ['mcp.servers.read'],
    permissions: 'custom',
  });
  const insert = db.calls.find((call) => /INSERT INTO agentsam_api_credentials/.test(call.sql));
  assert.ok(insert);
  assert.equal(minted.kind, 'service');
  assert.equal(minted.env, 'AGENTSAM_BRIDGE_KEY');
  assert.match(minted.secret_once, /^brk_/);
  assert.equal(insert.values[7], 'account');
  assert.equal(insert.values[8], 'account_123');
  assert.equal(insert.values[9], JSON.stringify(['mcp.servers.read']));
  assert.equal(insert.values[13], null);
  assert.equal(insert.values[2].length, 64);
  assert.notEqual(insert.values[2], minted.secret_once);
});

test('service credentials can bind to account-owned repositories, machine instances and connections', async () => {
  for (const [subjectType, subjectId, subjectRow] of [
    ['repo', 'repo_123', { id: 'repo_123' }],
    ['instance', 'tinst_123', { id: 'tinst_123' }],
    ['connection', 'conn_123', { id: 'conn_123' }],
  ]) {
    const db = credentialDb({ subjects: { [subjectType]: subjectRow } });
    const minted = await mintStudioCredential({ DB: db }, {
      accountId: 'account_123',
      kind: 'service',
      name: `Scoped ${subjectType}`,
      clientType: 'agent',
      subjectType,
      subjectId,
      scopes: ['terminal.manage'],
      permissions: 'custom',
    });
    const insert = db.calls.find((call) => /INSERT INTO agentsam_api_credentials/.test(call.sql));
    assert.equal(minted.subject_type, subjectType);
    assert.equal(minted.subject_id, subjectId);
    assert.equal(insert.values[7], subjectType);
    assert.equal(insert.values[8], subjectId);
  }
});

test('resource-bound credentials reject subjects that are not owned by the issuing account', async () => {
  const db = credentialDb({ subjects: { instance: null } });
  await assert.rejects(
    mintStudioCredential({ DB: db }, {
      accountId: 'account_123', kind: 'service', subjectType: 'instance', subjectId: 'tinst_other',
      scopes: ['terminal.manage'], permissions: 'custom',
    }),
    /credential_subject_not_found/,
  );
});

test('rotation mints a replacement with the same scopes and revokes the old key', async () => {
  const db = credentialDb({
    current: {
      id: 'aakcred_old',
      account_id: 'account_123',
      label: 'Local CLI',
      authority_type: 'delegated',
      client_type: 'cli',
      subject_type: 'account',
      subject_id: 'account_123',
      scopes_json: JSON.stringify(['models.list']),
      expires_at_unix: null,
      revoked_at_unix: null,
    },
  });
  const rotated = await rotateStudioCredential({ DB: db }, {
    accountId: 'account_123',
    credentialId: 'aakcred_old',
  });
  assert.match(rotated.secret_once, /^aak_/);
  assert.equal(rotated.rotated_from, 'aakcred_old');
  assert.deepEqual(rotated.scopes, ['models.list']);
  assert.ok(db.calls.some((call) => call.sql.includes("UPDATE agentsam_api_credentials") &&
    call.sql.includes("SET revoked_at_unix") && call.values[1] === "aakcred_old"));
});

test('rotation preserves the original resource subject and actor metadata', async () => {
  const db = credentialDb({
    current: {
      id: 'brkcred_old', account_id: 'account_123', label: 'Machine agent',
      authority_type: 'service', client_type: 'agent', subject_type: 'instance', subject_id: 'tinst_123',
      scopes_json: JSON.stringify(['terminal.manage']), expires_at_unix: null, revoked_at_unix: null,
    },
    subjects: { instance: { id: 'tinst_123' } },
  });
  const rotated = await rotateStudioCredential({ DB: db }, {
    accountId: 'account_123', credentialId: 'brkcred_old', mintedBy: 'actor_user_123',
  });
  assert.equal(rotated.subject_type, 'instance');
  assert.equal(rotated.subject_id, 'tinst_123');
  assert.equal(rotated.minted_by, 'actor_user_123');
});

test('rotation refuses malformed scope records rather than broadening them', async () => {
  const db = credentialDb({
    current: {
      id: 'brkcred_old',
      account_id: 'account_123',
      label: 'Bridge',
      authority_type: 'service',
      client_type: 'integration',
      subject_type: 'account',
      subject_id: 'account_123',
      scopes_json: '{invalid',
      expires_at_unix: null,
      revoked_at_unix: null,
    },
  });
  await assert.rejects(
    rotateStudioCredential({ DB: db }, { accountId: 'account_123', credentialId: 'brkcred_old' }),
    /credential_scopes_invalid/,
  );
});
