import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

// The identity router has no implicit adapter. Every host call site must name its own.
test('Local Studio selects its identity adapter profile explicitly', () => {
  const src = fs.readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  const calls = [...src.matchAll(/handleIdentityWorkerRequest\(request, env, \{([\s\S]*?)\n\s{6}\}\);/g)];
  assert.ok(calls.length >= 1, 'host call site found');
  for (const [, body] of calls) assert.match(body, /identityProfile:\s*["']iam-compat["']|adapter:/);
});
