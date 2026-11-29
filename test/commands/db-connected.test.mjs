import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeConnectedSources, runDb } from '../../src/commands/db.js';

const database = {
  uuid: '00000000-0000-4000-8000-000000000001',
  name: 'inneranimalmedia-business',
};

function bridgeFixture(queryResult = [{ results: [{ name: 'agentsam_chat_sessions' }] }], allowedTools = ['agentsam_cf_d1_list', 'agentsam_d1_query']) {
  const calls = [];
  return {
    calls,
    bridge: {
      available: true,
      source: 'mcp_oauth',
      allowedTools,
      async invoke(tool, args) {
        calls.push({ tool, args });
        if (tool === 'agentsam_cf_d1_list') return { ok: true, result: [database] };
        if (tool === 'agentsam_d1_query') return { ok: true, result: queryResult };
        if (tool === 'agentsam_d1_write' || tool === 'agentsam_d1_delete') return { success: true, meta: { changes: 1 }, result: { changes: 1 } };
        throw new Error('unexpected_tool:' + tool);
      },
    },
  };
}

test('agentsam db query routes a named connected D1 database through the authorized MCP bridge', async () => {
  const { bridge, calls } = bridgeFixture();
  const output = [];
  const result = await runDb(
    ['query', 'inneranimalmedia-business', 'SELECT name FROM sqlite_schema'],
    { mcpD1Bridge: bridge, write: (value) => output.push(value) },
  );
  assert.equal(result.database.name, 'inneranimalmedia-business');
  assert.equal(result.database.database_id, database.uuid);
  assert.equal(calls[0].tool, 'agentsam_cf_d1_list');
  assert.equal(calls[1].tool, 'agentsam_d1_query');
  assert.equal(calls[1].args.database_id, database.uuid);
  assert.equal(calls[1].args.sql, 'SELECT name FROM sqlite_schema');
  assert.equal(result.result.rows[0].name, 'agentsam_chat_sessions');
  assert.ok(output.join('').includes('inneranimalmedia-business'));
});

test('agentsam db inspect uses the connected D1 source and a read-only schema query', async () => {
  const { bridge, calls } = bridgeFixture();
  const result = await runDb(['inspect', 'inneranimalmedia-business'], {
    mcpD1Bridge: bridge,
    write: () => {},
  });
  assert.equal(result.database.name, 'inneranimalmedia-business');
  assert.equal(calls[1].tool, 'agentsam_d1_query');
  assert.match(calls[1].args.sql, /sqlite_schema/);
  assert.match(calls[1].args.sql, /^SELECT/);
});

test('connected D1 query rejects mutations before invoking the bridge', async () => {
  const { bridge, calls } = bridgeFixture();
  await assert.rejects(
    runDb(['query', 'inneranimalmedia-business', 'DELETE FROM agentsam_chat_sessions'], {
      mcpD1Bridge: bridge,
      write: () => {},
    }),
    /db_query_read_only_only/,
  );
  assert.equal(calls.length, 0);
});

test('connected D1 query reports when the MCP connection is unavailable', async () => {
  await assert.rejects(
    runDb(['query', 'inneranimalmedia-business', 'SELECT 1'], {
      mcpD1Bridge: { available: false, reason: 'mcp_oauth_required' },
      write: () => {},
    }),
    /connected Cloudflare D1 source is unavailable: mcp_oauth_required/,
  );
});


test('connected D1 query rejects multiple statements even when the first is a SELECT', async () => {
  const { bridge, calls } = bridgeFixture();
  await assert.rejects(
    runDb(['query', 'inneranimalmedia-business', 'SELECT 1; DELETE FROM agentsam_chat_sessions'], {
      mcpD1Bridge: bridge,
      write: () => {},
    }),
    /db_query_single_statement_only/,
  );
  assert.equal(calls.length, 0);
});


test('connected D1 sources merge duplicate project bindings into one selectable source', () => {
  const result = mergeConnectedSources(
    {
      root: '/project',
      candidates: [
        { id: 'wrangler-a:DB', driver: 'd1', name: 'shared-db', binding: 'DB', config: 'wrangler-a.jsonc' },
        { id: 'wrangler-b:DATABASE', driver: 'd1', name: 'shared-db', binding: 'DATABASE', config: 'wrangler-b.jsonc' },
      ],
    },
    {
      available: true,
      source: 'mcp_oauth',
      databases: [{ name: 'shared-db', database_id: 'db-uuid' }],
    },
  );
  const matches = result.candidates.filter((row) => row.driver === 'd1' && row.name === 'shared-db');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].selectable, true);
  assert.equal(matches[0].database_id, 'db-uuid');
  assert.deepEqual(matches[0].binding_names, ['DB', 'DATABASE']);
  assert.deepEqual(matches[0].declared_in, ['wrangler-a.jsonc', 'wrangler-b.jsonc']);
});


test('connected D1 write requires the resource-scoped write grant', async () => {
  const { bridge, calls } = bridgeFixture();
  await assert.rejects(
    runDb(['write', 'inneranimalmedia-business', 'CREATE TABLE cli_test (id TEXT)'], {
      mcpD1Bridge: bridge,
      write: () => {},
    }),
    /D1 write grant/,
  );
  assert.equal(calls.length, 0);
});

test('connected D1 write invokes the authorized MCP write tool when iam:agent is granted', async () => {
  const allowed = ['agentsam_cf_d1_list', 'agentsam_d1_query', 'agentsam_d1_write', 'agentsam_d1_delete'];
  const { bridge, calls } = bridgeFixture(undefined, allowed);
  const result = await runDb(['write', 'inneranimalmedia-business', 'CREATE TABLE cli_test (id TEXT)'], {
    mcpD1Bridge: bridge,
    write: () => {},
  });
  assert.equal(result.database.database_id, database.uuid);
  assert.equal(calls[1].tool, 'agentsam_d1_write');
  assert.equal(calls[1].args.sql, 'CREATE TABLE cli_test (id TEXT)');
});

test('connected D1 delete requires a WHERE clause', async () => {
  const allowed = ['agentsam_cf_d1_list', 'agentsam_d1_query', 'agentsam_d1_write', 'agentsam_d1_delete'];
  const { bridge, calls } = bridgeFixture(undefined, allowed);
  await assert.rejects(
    runDb(['delete', 'inneranimalmedia-business', 'DELETE FROM cli_test'], { mcpD1Bridge: bridge, write: () => {} }),
    /db_delete_where_required/,
  );
  assert.equal(calls.length, 0);
});

test('connected D1 delete uses the dedicated delete tool and requires the write grant', async () => {
  const allowed = ['agentsam_cf_d1_list', 'agentsam_d1_query', 'agentsam_d1_write', 'agentsam_d1_delete'];
  const { bridge, calls } = bridgeFixture(undefined, allowed);
  await runDb(['delete', 'inneranimalmedia-business', 'DELETE FROM cli_test WHERE id = 1'], {
    mcpD1Bridge: bridge,
    write: () => {},
  });
  assert.equal(calls[1].tool, 'agentsam_d1_delete');
  assert.match(calls[1].args.sql, /^DELETE FROM/);
});

test('connected D1 write rejects destructive and multi-statement SQL before calling MCP', async () => {
  const allowed = ['agentsam_cf_d1_list', 'agentsam_d1_query', 'agentsam_d1_write', 'agentsam_d1_delete'];
  const { bridge, calls } = bridgeFixture(undefined, allowed);
  await assert.rejects(
    runDb(['write', 'inneranimalmedia-business', 'DROP TABLE cli_test'], { mcpD1Bridge: bridge, write: () => {} }),
    /db_write_statement_not_supported/,
  );
  await assert.rejects(
    runDb(['write', 'inneranimalmedia-business', 'CREATE TABLE a (id TEXT); CREATE TABLE b (id TEXT)'], { mcpD1Bridge: bridge, write: () => {} }),
    /db_write_single_statement_only/,
  );
  assert.equal(calls.length, 0);
});


test('connected D1 SQL parser preserves semicolons and comment markers inside string literals', async () => {
  const { bridge, calls } = bridgeFixture();
  await runDb(['query', 'inneranimalmedia-business', "SELECT 'one; two', '-- literal', '/* literal */'"], {
    mcpD1Bridge: bridge,
    write: () => {},
  });
  assert.equal(calls[1].args.sql, "SELECT 'one; two', '-- literal', '/* literal */'");
});

test('connected D1 SQL parser keeps token boundaries around SQL comments', async () => {
  const { bridge, calls } = bridgeFixture();
  await runDb(['query', 'inneranimalmedia-business', 'SELECT/* comment */1 -- trailing comment\n'], {
    mcpD1Bridge: bridge,
    write: () => {},
  });
  assert.equal(calls[1].args.sql, 'SELECT 1');
});

test('connected D1 SQL parser strips trailing comments but rejects a second statement', async () => {
  const { bridge, calls } = bridgeFixture();
  await runDb(['query', 'inneranimalmedia-business', 'SELECT 1; -- trailing comment'], {
    mcpD1Bridge: bridge,
    write: () => {},
  });
  assert.equal(calls[1].args.sql, 'SELECT 1');
  await assert.rejects(
    runDb(['query', 'inneranimalmedia-business', "SELECT 'one; two'; DELETE FROM cli_test WHERE id = 1"], {
      mcpD1Bridge: bridge,
      write: () => {},
    }),
    /db_query_single_statement_only/,
  );
  assert.equal(calls.length, 2);
});

test('connected D1 update requires a WHERE clause', async () => {
  const allowed = ['agentsam_cf_d1_list', 'agentsam_d1_query', 'agentsam_d1_write', 'agentsam_d1_delete'];
  const { bridge, calls } = bridgeFixture(undefined, allowed);
  await assert.rejects(
    runDb(['write', 'inneranimalmedia-business', 'UPDATE cli_test SET enabled = 1'], {
      mcpD1Bridge: bridge,
      write: () => {},
    }),
    /db_write_update_where_required/,
  );
  assert.equal(calls.length, 0);
});
