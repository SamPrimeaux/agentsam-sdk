import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { compileSuperbash, hashSuperbash, validateSuperbashInput } from '../src/superbash.js';

test('Superbash runs exact source in profile-free Bash with restricted environment', { skip: process.platform === 'win32' }, async () => {
  const script = "printf '%s' \"literal 'quote'\"; test -z \""+'$'+"{RC_TEST_SECRET-}\"";
  const { command, cwd } = compileSuperbash({ script, cwd: process.cwd() });
  const result = execFileSync('/bin/sh', ['-c', command], {
    cwd, env: { ...process.env, RC_TEST_SECRET: 'sentinel' }, encoding: 'utf8',
  });
  assert.equal(result, "literal 'quote'");
  assert.match(await hashSuperbash(script), /^[0-9a-f]{64}$/);
  assert.notEqual(await hashSuperbash(script), await hashSuperbash(script + '\n'));
});

test('Superbash rejects invalid inputs and encoded-size overflow before dispatch', () => {
  for (const script of ['', '  ', 'echo\0yes']) {
    assert.throws(() => compileSuperbash({ script, cwd: '/tmp' }), { code: 'script_source_invalid' });
  }
  for (const cwd of ['', '.', '../other', ' /tmp', '/tmp\0bad']) {
    assert.throws(() => compileSuperbash({ script: 'pwd', cwd }), { code: 'superbash_absolute_cwd_required' });
  }
  assert.throws(() => compileSuperbash({ script: "'".repeat(5000), cwd: '/tmp' }), { code: 'superbash_script_too_large' });
});

test('registered input rejects job injection, missing destinations, and invalid timeout', () => {
  const args = { connection_id: 'conn_test', cwd: '/tmp', script: 'pwd', timeout_ms: 2000 };
  assert.match(validateSuperbashInput(args).command, /bash --noprofile/);
  assert.throws(() => validateSuperbashInput({ ...args, job_id: 'tjob_other' }), { code: 'superbash_input_invalid' });
  assert.throws(() => validateSuperbashInput({ ...args, connection_id: ' ' }), { code: 'machine_connection_id_required' });
  assert.throws(() => validateSuperbashInput({ ...args, timeout_ms: 7200001 }), { code: 'superbash_timeout_invalid' });
});
