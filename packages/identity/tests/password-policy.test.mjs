import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateNewPassword } from '../src/core/password-policy.js';
test('new password length counts Unicode code points, accepts spaces and imposes no composition rules', () => {
  for (const password of ['x'.repeat(15), 'x'.repeat(128), '🌿'.repeat(15), 'a simple phrase']) assert.equal(validateNewPassword(password).ok, true);
  for (const password of ['x'.repeat(14), '🌿'.repeat(14), 'x'.repeat(129), '', null, 12345]) assert.equal(validateNewPassword(password).ok, false);
});
