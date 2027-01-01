import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

test('bundle id is the settled App ID everywhere', () => {
  const manifest = JSON.parse(read('manifests/local-studio.json'));
  assert.equal(manifest.bundle_identifier, 'com.inneranimalmedia.agentsam');
  assert.match(read('src-tauri/src/push.rs'), /com\.inneranimalmedia\.agentsam/);
});

test('APNs scaffold is truthful: entitlement + Swift + unbuilt backend', () => {
  assert.match(read('src-tauri/Entitlements.ios.plist'), /aps-environment[\s\S]*development/);
  assert.match(read('src-tauri/Entitlements.ios.production.plist'), /aps-environment[\s\S]*production/);
  assert.match(read('src-tauri/ios/AgentSamPush.swift'), /registerForRemoteNotifications/);
  assert.match(read('src-tauri/src/push.rs'), /not_registered/);
});

test('no Team ID or secret is hardcoded', () => {
  const buildBrand = read('scripts/build-brand.mjs');
  assert.match(buildBrand, /process\.env\.APPLE_DEVELOPMENT_TEAM/);
  assert.doesNotMatch(buildBrand, /developmentTeam:\s*['"][A-Z0-9]{10}['"]/);
});

test('ios scripts exist and gate device builds on Team ID', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const s of ['ios:check', 'ios:init', 'ios:dev', 'ios:build']) assert.ok(pkg.scripts[s], s);
  assert.match(pkg.scripts['ios:build'], /--require-team/);
  assert.ok(existsSync(path.join(ROOT, 'scripts/ios-readiness.mjs')));
});
