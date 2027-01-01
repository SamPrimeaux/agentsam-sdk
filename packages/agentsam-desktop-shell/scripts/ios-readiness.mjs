#!/usr/bin/env node
// iOS readiness probe -- reports truth, never fabricates a green check.
// Exit 0 = scaffold present (blockers listed). --require-team also fails
// when APPLE_DEVELOPMENT_TEAM is unset (device/TestFlight builds need it).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireTeam = process.argv.includes('--require-team');
const rows = [];
const row = (name, ok, detail) => rows.push({ name, ok, detail });

const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifests/local-studio.json'), 'utf8'));
row('bundle id', manifest.bundle_identifier === 'com.inneranimalmedia.agentsam', manifest.bundle_identifier);
row('ios icon profile', Boolean(manifest.app_icon?.profiles?.ios), '1024 system-mask profile in manifest');
row('mobile profile', manifest.platform_profiles?.mobile?.targets?.includes('ios') === true, 'no sidecar dependency on mobile');
for (const f of ['src-tauri/Entitlements.ios.plist', 'src-tauri/Entitlements.ios.production.plist', 'src-tauri/ios/AgentSamPush.swift', 'src-tauri/src/push.rs']) {
  row(f, existsSync(path.join(ROOT, f)), existsSync(path.join(ROOT, f)) ? 'present' : 'MISSING');
}
const genApple = existsSync(path.join(ROOT, 'src-tauri/gen/apple'));
row('gen/apple Xcode project', genApple, genApple ? 'generated' : 'not generated -- run npm run ios:init on a Mac with Xcode');
const xcode = spawnSync('xcodebuild', ['-version'], { encoding: 'utf8' });
row('Xcode', xcode.status === 0, xcode.status === 0 ? xcode.stdout.split('\n')[0] : 'not found (Command Line Tools alone cannot build iOS)');
const team = process.env.APPLE_DEVELOPMENT_TEAM || '';
row('APPLE_DEVELOPMENT_TEAM', /^[A-Z0-9]{10}$/.test(team), team ? 'set (10-char)' : 'unset -- set after Apple Developer enrollment activates');
row('APNs backend', false, 'unbuilt -- no token-upload endpoint/schema agreed yet');

let failed = 0;
for (const r of rows) {
  console.log(`${r.ok ? 'OK  ' : 'GAP '} ${r.name}: ${r.detail}`);
  if (!r.ok && ['bundle id', 'ios icon profile', 'mobile profile'].includes(r.name)) failed++;
  if (!r.ok && r.name.startsWith('src-tauri/')) failed++;
}
if (requireTeam && !/^[A-Z0-9]{10}$/.test(team)) { console.error('ios-readiness: APPLE_DEVELOPMENT_TEAM required for this build'); failed++; }
process.exit(failed ? 1 : 0);
