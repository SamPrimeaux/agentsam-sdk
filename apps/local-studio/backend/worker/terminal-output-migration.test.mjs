import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migration = readFileSync(
  new URL('../migrations/1434_agentsam_terminal_output_paging.sql', import.meta.url),
  'utf8',
);

const workerConfigs = [
  readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'),
  readFileSync(new URL('../wrangler.preview.jsonc', import.meta.url), 'utf8'),
];

const executionTools = [
  'agentsam_terminal_local',
  'agentsam_terminal_remote',
  'agentsam_terminal_sandbox',
];

test('terminal output uses the already-bound ARTIFACTS bucket in every Worker environment', () => {
  for (const config of workerConfigs) {
    assert.match(config, /\"TERMINAL_OUTPUT_STORAGE_PREFIX\"\s*:\s*\"terminal-outputs\/\"/);
    assert.match(config, /\"TERMINAL_OUTPUT_RETENTION_DAYS\"\s*:\s*\"3\"/);
    assert.match(config, /\"binding\"\s*:\s*\"ARTIFACTS\"\s*,\s*\"bucket_name\"\s*:\s*\"artifacts\"/);
    assert.doesNotMatch(config, /\"binding\"\s*:\s*\"TERMINAL_OUTPUTS\"/);
    assert.doesNotMatch(config, /TERMINAL_OUTPUTS_BUCKET/);
    assert.doesNotMatch(config, /TERMINAL_OUTPUT_STORAGE_RESOURCE_ID/);
  }
});

test('1434 updates registered terminal output contracts for encrypted, paginated ARTIFACTS output', () => {
  assert.match(migration, /^-- agentsam-engine: d1\n/);
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE agentsam_tools (
      tool_key TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      input_schema TEXT NOT NULL,
      output_schema TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    );`);
    const insert = db.prepare('INSERT INTO agentsam_tools(tool_key,description,input_schema,output_schema) VALUES(?,?,?,?)');
    for (const toolKey of [...executionTools, 'agentsam_terminal_output_get']) {
      insert.run(toolKey, 'old description', '{}', '{}');
    }

    db.exec(migration);

    for (const toolKey of executionTools) {
      const row = db.prepare('SELECT description,output_schema FROM agentsam_tools WHERE tool_key=?').get(toolKey);
      const schema = JSON.parse(row.output_schema);
      assert.match(row.description, /three days/);
      for (const field of ['stdout', 'stderr', 'stdout_truncated', 'stderr_truncated', 'output_available', 'output_retention_days']) {
        assert.ok(schema.properties[field], `${toolKey} output schema missing ${field}`);
      }
    }

    const output = db.prepare('SELECT description,input_schema,output_schema FROM agentsam_tools WHERE tool_key=?')
      .get('agentsam_terminal_output_get');
    const input = JSON.parse(output.input_schema);
    const result = JSON.parse(output.output_schema);
    assert.match(output.description, /bounded page/);
    assert.deepEqual(input.required, ['job_id']);
    assert.equal(input.properties.limit.maximum, 16000);
    assert.equal(input.additionalProperties, false);
    for (const field of ['output_available', 'output_expired', 'output_legacy', 'stream', 'offset', 'next_offset', 'total_chars', 'has_more', 'text']) {
      assert.ok(result.properties[field], `terminal output schema missing ${field}`);
    }

    db.exec(migration);
    assert.match(db.prepare('SELECT description FROM agentsam_tools WHERE tool_key=?').get('agentsam_terminal_local').description, /three days/);
  } finally {
    db.close();
  }
});
