import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalSqliteDatabase } from '../../src/local/sqlite.js';
import { applyRuntimeMigrations } from '../../src/local/migrations.js';
import { HttpAgentControlClient } from '../../src/acp/client.js';
import { handleAgentControlRequest } from '../../apps/local-studio/backend/worker/agent-control-service.js';
import { createCliSpendController } from '../../src/agent/cli-spend-control.js';
import { createOpenAIResponsesAdapter } from '../../src/providers/openai-responses.js';
import { costUnits } from '../../src/agent/spend-control.js';
import { getModelRecord } from '../../src/models/index.js';

const model = getModelRecord('gpt-6-luna');

test('one provider call is reserved, observed and read back with identical numbers through the real HTTP boundary', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-spend-e2e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = await createLocalSqliteDatabase(path.join(dir, 'host.sqlite'));
  t.after(() => db.close());
  await applyRuntimeMigrations(db);
  await db.exec('CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY,max_cost_per_call_usd REAL,max_cost_per_session_usd REAL)');
  await db.prepare('INSERT INTO agentsam_account_policy VALUES (?,?,?)').bind('acct_cli', 1, 2).run();
  const env = { DB: db };
  const client = new HttpAgentControlClient({
    baseUrl: 'https://host.example.test/api/agent-control',
    fetchImpl: (url, init = {}) => handleAgentControlRequest(new Request(url, init), env, 'acct_cli'),
  });

  const state = { home: dir, cwd: dir, projectRoot: dir };
  const spend = await createCliSpendController(state, {
    authorityLoader: async () => ({ value: 'aak_fixture', kind: 'agentsam_api_key' }),
    clientFactory: async () => client,
  });
  const provider = createOpenAIResponsesAdapter({ apiKey: 'fixture', modelRecord: model, spendControl: spend, fetchImpl: async (url) =>
    url.endsWith('/input_tokens')
      ? Response.json({ object: 'response.input_tokens', input_tokens: 100 })
      : Response.json({ id: 'resp_e2e', status: 'completed', service_tier: 'default', output: [], usage: { input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 20 } } }) });

  const result = await provider.create({ model: model.provider_model_id, input: 'hello', maxOutputTokens: 100 });
  const root = state.hostedSpendRunId;
  assert.ok(root, 'the session root was created on the hosted ledger');

  const ledger = await client.getSpend(root);
  assert.equal(ledger.unit, 'usd_nano');
  assert.equal(ledger.root_run_id, root);
  assert.equal(ledger.reserved.count, 1);
  assert.equal(ledger.observed.count, 1);
  assert.equal(ledger.unobserved_reservations, 0);
  assert.equal(ledger.observed.units, costUnits(result.cost.total_usd), 'observed cost equals the cost the provider adapter computed');
  assert.deepEqual([ledger.observed.input_tokens, ledger.observed.output_tokens, ledger.observed.cached_input_tokens], [100, 10, 20]);
  assert.ok(ledger.observed.units < ledger.reserved.units, 'the reservation is an upper bound above what was used');
  assert.equal(ledger.remaining_units, 2e9 - ledger.reserved.units, 'observed usage never releases a reservation');
  assert.equal(ledger.limits.session_limit_units, 2e9);
  assert.deepEqual(ledger.by_model.map((m) => [m.model_key, m.reservations, m.observations]), [[model.model_key, 1, 1]]);

  const events = await client.events(root);
  const types = (events.events || events).map((e) => e.eventType ?? e.event_type);
  assert.ok(types.includes('spend.reserved') && types.includes('spend.observed'));
});
