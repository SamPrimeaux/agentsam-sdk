import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(SHELL, file), 'utf8');

// The daemon sends iMessages by running osascript (an Apple event). Under the
// hardened runtime that is refused outright unless the app is signed with the
// entitlement, and the permission prompt needs the usage string.
test('entitlements carry Apple events next to the JIT entitlement', () => {
  const entitlements = read('src-tauri/entitlements.plist');
  assert.match(entitlements, /<key>com\.apple\.security\.automation\.apple-events<\/key><true\/>/);
  assert.match(entitlements, /<key>com\.apple\.security\.cs\.allow-jit<\/key><true\/>/);
  assert.doesNotMatch(entitlements, /app-sandbox/, 'the shell is not sandboxed; the boolean entitlement is the right form');
});

test('Info.plist (merged by Tauri from src-tauri) explains the Messages request', () => {
  const info = read('src-tauri/Info.plist');
  const text = info.match(/<key>NSAppleEventsUsageDescription<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
  assert.ok(text && text.length > 20, 'NSAppleEventsUsageDescription must be a real sentence');
  assert.doesNotMatch(text, /@|cloudflare|d1_|key path/i, 'user-facing text, no developer jargon');
});

test('every brand that builds the shell uses the same entitlements file', () => {
  const builder = read('scripts/build-brand.mjs');
  assert.match(builder, /entitlements: 'entitlements\.plist'/);
});
