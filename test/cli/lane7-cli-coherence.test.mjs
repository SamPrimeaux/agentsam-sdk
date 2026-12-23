import test from 'node:test';
import assert from 'node:assert/strict';

import { getCliCommand } from '../../src/cli/command-catalog.js';
import { assertExecutionLane } from '../../src/lib/setup/execution-lane.js';
import { runResume } from '../../src/commands/resume.js';

test('skill and skills are distinct catalog entries (no alias collision)', () => {
  assert.equal(getCliCommand('skill')?.id, 'skill');
  assert.equal(getCliCommand('skills')?.id, 'skills');
});

test('model, session, and lane commands expose their real grammar via the catalog', () => {
  for (const id of ['models', 'providers', 'resume', 'run', 'skill', 'skills']) {
    const usage = getCliCommand(id)?.usage || [];
    assert.ok(usage.length > 0, `${id} must carry catalog usage`);
  }
  assert.ok(getCliCommand('resume').usage.some((line) => line.includes('--list')));
  assert.ok(getCliCommand('models').usage.some((line) => line.includes('--setup')));
  assert.ok(getCliCommand('providers').usage.some((line) => line.includes('add <provider>')));
  assert.ok(getCliCommand('run').usage.some((line) => line.includes('--runtime-connection')));
  assert.ok(getCliCommand('skill').usage.some((line) => line.includes('invoke')));
});

test('resume --help prints usage instead of throwing unknown option', async () => {
  let output = '';
  const result = await runResume(['--help'], { write(value) { output += value; } });
  assert.equal(result, null);
  assert.match(output, /agentsam resume \[session-id\]/);
  assert.match(output, /--list/);
});

test('shared lane validator keeps each command subject wording', () => {
  assert.throws(
    () => assertExecutionLane({ lane: 'everywhere', substrate: 'host' }, { command: 'agentsam rc', subject: 'machine', requireLane: false }),
    /machine lane must be local, remote, or sandbox/,
  );
  assert.throws(
    () => assertExecutionLane({ lane: 'local', substrate: 'bare-metal' }, { command: 'agentsam setup', subject: 'runtime' }),
    /runtime substrate must be host, vm, container, or sandbox/,
  );
  assert.throws(
    () => assertExecutionLane({ lane: 'sandbox', substrate: 'host' }, { command: 'agentsam remote', subject: 'remote' }),
    /Sandbox execution requires a container, VM, or sandbox substrate\./,
  );
  assert.deepEqual(
    assertExecutionLane({ lane: 'remote', substrate: 'container' }, { command: 'agentsam rc', subject: 'machine' }),
    { lane: 'remote', substrate: 'container' },
  );
});

test('rc update keeps its create-only sandbox/substrate gate', () => {
  assert.doesNotThrow(() =>
    assertExecutionLane({ lane: 'sandbox', substrate: 'host' }, { command: 'agentsam rc', subject: 'machine', requireLane: false, checkSandboxSubstrate: false }),
  );
});
