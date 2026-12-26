import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentSamError } from '../../src/errors/index.js';
import { discoverA2a, callA2a, createA2aServer } from '../../src/commands/a2a.js';
import { fetchAcpRegistry } from '../../src/commands/acp.js';
import { runMerklePersist, verifyMerkleStorageAccount } from '../../src/commands/merkle-persist.js';
import { runPackage } from '../../src/commands/package.js';
import { runResume, runSession } from '../../src/commands/resume.js';
import { runTerminal } from '../../src/commands/terminal.js';

function structured(reason, command, message, exitCode = 1) {
  return error => {
    assert.ok(error instanceof AgentSamError);
    assert.equal(error.envelope.reason, reason);
    assert.equal(error.cliContext.command, command);
    assert.equal(error.message, message);
    assert.equal(error.exitCode, exitCode);
    return true;
  };
}

test('command argument failures use canonical validation errors', async () => {
  await assert.rejects(runResume(['--cwd']), structured('input_invalid', 'agentsam resume', '--cwd requires a project path', 2));
  await assert.rejects(runSession(['bogus']), structured('input_invalid', 'agentsam session', 'Unknown session command: bogus. Use agentsam session --help.', 2));
  await assert.rejects(runPackage(['bogus']), structured('input_invalid', 'agentsam package', 'Unknown package subcommand: bogus', 2));
  await assert.rejects(runMerklePersist(['missing.json']), structured('input_invalid', 'agentsam merkle persist', 'explicit_wrangler_config_required', 2));
});

test('Merkle storage mismatch retains the authorization gate and canonical reason', async () => {
  await assert.rejects(verifyMerkleStorageAccount('a', '.', {
    contextLoader: async () => ({ authenticated: true, account_id: 'b' }),
  }), structured('permission_denied', 'agentsam merkle persist', 'merkle_storage_account_mismatch'));
});

test('ACP and A2A malformed peer responses are canonical upstream errors', async () => {
  await assert.rejects(fetchAcpRegistry(async () => Response.json({})), structured('upstream_invalid_response', 'agentsam acp', 'Invalid ACP registry response'));
  await assert.rejects(discoverA2a('https://example.invalid', { fetchImpl: async () => Response.json({}) }), structured('upstream_invalid_response', 'agentsam a2a', 'Agent Card does not advertise A2A 1.0 JSON-RPC'));
  await assert.rejects(callA2a('https://example.invalid', 'GetTask', {}, {
    fetchImpl: async (_url, options) => Response.json({
      jsonrpc: '2.0', id: JSON.parse(options.body).id, error: { code: -32602, message: 'Invalid task' },
    }),
  }), error => {
    assert.equal(error.rpcCode, -32602);
    return structured('input_invalid', 'agentsam a2a', 'Invalid task')(error);
  });
  assert.throws(() => createA2aServer({ client: { start() {}, getRun() {} }, token: '' }), structured('auth_missing', 'agentsam a2a', 'Set AGENTSAM_A2A_TOKEN to a dedicated service credential of at least 32 characters'));
});

test('terminal attach retains legacy JSON error text without contacting a daemon', async () => {
  const writes = [];
  const result = await runTerminal(['attach', '--json'], {
    write: line => writes.push(line),
    fetchImpl: () => assert.fail('invalid attach must not contact a daemon'),
  });
  assert.deepEqual(result, { ok: false, error: 'agentsam terminal attach <pty_id> requires an interactive terminal' });
  assert.deepEqual(JSON.parse(writes[0]), result);
});
