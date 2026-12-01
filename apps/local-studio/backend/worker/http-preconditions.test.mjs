import test from 'node:test';
import assert from 'node:assert/strict';
import { ifMatches } from './http-preconditions.js';

const hash = 'a'.repeat(64);

test('If-Match accepts strong, weak, listed and content-hash revision tokens', () => {
  assert.equal(ifMatches(`"${hash}"`, hash), true);
  assert.equal(ifMatches(`W/"${hash}"`, hash), true);
  assert.equal(ifMatches(`"${'b'.repeat(64)}", W/"${hash}"`, hash), true);
  assert.equal(ifMatches(hash, hash), true);
  assert.equal(ifMatches('*', hash), true);
});

test('If-Match rejects missing, stale and malformed preconditions', () => {
  assert.equal(ifMatches(null, hash), false);
  assert.equal(ifMatches('', hash), false);
  assert.equal(ifMatches(`"${'b'.repeat(64)}"`, hash), false);
  assert.equal(ifMatches(`W/"${hash}`, hash), false);
  assert.equal(ifMatches('*', ''), false);
});
