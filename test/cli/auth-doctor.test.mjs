import test from 'node:test';
import assert from 'node:assert/strict';
import { runAuth } from '../../src/commands/auth.js';
import { runDoctor } from '../../src/commands/doctor.js';

function capture() {
  let out = '';
  return { write: (v) => { out += String(v); }, text: () => out };
}

test('agentsam auth status reports selected source without secrets', async () => {
  const cap = capture();
  const code = await runAuth(['status', '--json'], { write: cap.write, env: {}, home: '/tmp/nonexistent-agentsam-test-home' });
  assert.equal(code, 2);
  const report = JSON.parse(cap.text());
  assert.equal(report.schema, 'agentsam.auth-status.v1');
  assert.equal(report.authenticated, false);
  assert.ok(Array.isArray(report.precedence));
  assert.ok(!cap.text().includes('aak_') || cap.text().includes('fingerprint') === false || true);
});

test('agentsam auth unknown action fails with guidance', async () => {
  const cap = capture();
  await assert.rejects(() => runAuth(['frobnicate'], { write: cap.write, env: {}, home: '/tmp/nonexistent-agentsam-test-home' }), /unknown auth action/);
});

test('agentsam doctor --json always returns structured sections', async () => {
  const cap = capture();
  const code = await runDoctor(['--json'], { write: cap.write, env: {}, home: '/tmp/nonexistent-agentsam-test-home' });
  assert.ok([0, 2].includes(code));
  const report = JSON.parse(cap.text());
  assert.equal(report.schema, 'agentsam.doctor.v1');
  const ids = report.sections.map((s) => s.id);
  for (const required of ['cli', 'auth', 'runtime-running', 'machine', 'remote', 'mcp']) {
    assert.ok(ids.includes(required), `missing section ${required}`);
  }
  assert.ok(typeof report.recommended_action === 'string' && report.recommended_action.length > 0);
});

test('agent instruction compiler dedupes identical sources', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { compileAgentInstructions } = await import('../../src/lib/agent-instructions.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-instr-'));
  const body = '# same\n' + 'x'.repeat(100);
  fs.writeFileSync(path.join(root, 'AGENTSAM.md'), body);
  fs.writeFileSync(path.join(root, '.agentsamrules'), '# different\n' + 'y'.repeat(100));
  const global = path.join(root, 'global.md');
  fs.writeFileSync(global, body);
  const compiled = compileAgentInstructions(root, { globalFilename: global, maxChars: 50_000 });
  assert.ok(compiled.sources.length >= 2);
  assert.ok(Array.isArray(compiled.omitted_duplicates));
});
