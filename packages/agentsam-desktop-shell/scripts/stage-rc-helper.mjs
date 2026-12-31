#!/usr/bin/env node
// Post-bundle staging for the AgentSam RC native helper.
//
// Tauri has no config for Contents/Library/LaunchAgents, so after the app
// bundle is built this step:
//   1. copies the helper binary into Contents/MacOS/agentsam-rc-helper
//   2. copies the LaunchAgent plist into Contents/Library/LaunchAgents/
//   3. re-signs inside-out: first-party sidecars, then the app bundle, so the
//      SMAppService agent and its host share one signing identity
//   4. verifies the result with codesign --verify --deep --strict
//
// Signing identity comes from signing-identity.mjs (APPLE_SIGNING_IDENTITY,
// else a valid keychain identity, else ad-hoc "-") so it always matches
// build-brand.mjs. Ad-hoc is honest for development: the
// helper reports signingIdentity=ad_hoc and requires_approval churn is
// expected. Developer ID signing is what makes Keychain ACLs, TCC grants,
// and Login Items approval stable; this script changes nothing about
// that requirement and must not claim otherwise.
//
// Usage:
//   node scripts/stage-rc-helper.mjs --app /path/AgentSam.app \
//     [--helper /path/agentsam-rc-helper] [--plist /path/agent.plist] \
//     [--identity "Developer ID Application: ..."] [--dry-run]
// --helper defaults to the copy Tauri already bundled into Contents/MacOS.
//
// Updater artifacts must be created after this step, not before: Tauri
// signs its updater archive over the bundle as built, and staging changes
// bundle contents. Wire this between `tauri build` (app only) and updater
// artifact creation in the release pipeline.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSigningIdentity } from './signing-identity.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.resolve(HERE, '..');
export const RC_SERVICE_LABEL = 'com.inneranimalmedia.agentsam-rc';
export const RC_HELPER_NAME = 'agentsam-rc-helper';
const MANIFEST = JSON.parse(readFileSync(path.join(SHELL, 'manifests', 'local-studio.json'), 'utf8'));
// Code-signing identities (not launchd labels). Keep dependencies such as Node
// truthful; Tauri signs those as dependencies, not as privacy-facing helpers.
export function nativeSigningPlan(contents, bundleId = MANIFEST.bundle_identifier) {
  return MANIFEST.native.sidecars
    .filter(sidecar => sidecar.macos_signing_suffix)
    .map(sidecar => ({
      name: sidecar.id,
      identifier: bundleId + '.' + sidecar.macos_signing_suffix,
      target: path.join(contents, 'MacOS', sidecar.id),
      required: sidecar.required_on.includes('macos'),
    }));
}
export const DEFAULT_PLIST = path.join(
  SHELL, 'swift-rc-helper', 'launchd', RC_SERVICE_LABEL + '.plist',
);

export function stagePlan({ app, helper, plist = DEFAULT_PLIST, identity }) {
  const contents = path.join(app, 'Contents');
  const nestedSigning = nativeSigningPlan(contents);
  return {
    helperDest: path.join(contents, 'MacOS', RC_HELPER_NAME),
    plistDest: path.join(contents, 'Library', 'LaunchAgents', RC_SERVICE_LABEL + '.plist'),
    identity: identity || resolveSigningIdentity().identity,
    // Inside-out signing order: nested code first, bundle last. Signing
    // the app before the helper invalidates the bundle seal.
    signOrder: [...nestedSigning.map(item => item.name), 'app'],
    nestedSigning,
    appIdentifier: MANIFEST.bundle_identifier,
    verify: ['codesign', '--verify', '--deep', '--strict', app],
    plist,
    helper,
    app,
  };
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') flags.dryRun = true;
    else if (arg.startsWith('--')) flags[arg.slice(2)] = argv[++i];
  }
  return flags;
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(command + ' ' + args.join(' ') + ' failed (exit ' + result.status + ')');
  }
}

// Re-signing must not strip what Tauri applied: a real identity keeps the
// hardened runtime and the existing identifier and entitlements (allow-jit).
// Ad-hoc has neither a runtime flag nor anything worth preserving.
export function signArgs(identity, target, identifier) {
  const real = identity && identity !== '-';
  return [
    '--force',
    ...(real ? ['--options', 'runtime', '--preserve-metadata=' + (identifier ? 'entitlements' : 'identifier,entitlements')] : []),
    ...(identifier ? ['--identifier', identifier] : []),
    '--sign', identity, target,
  ];
}

export function stageRcHelper({ app, helper, plist, identity, dryRun = false }) {
  if (!app) throw new Error('--app is required');
  helper = helper || path.join(app, 'Contents', 'MacOS', RC_HELPER_NAME);
  const plan = stagePlan({ app, helper, plist, identity });
  if (dryRun) return plan;
  if (process.platform !== 'darwin') {
    throw new Error('stage-rc-helper requires macOS (codesign/SMAppService bundle layout)');
  }
  for (const [label, file] of [['app', app], ['helper', helper], ['plist', plan.plist]]) {
    if (!existsSync(file)) throw new Error(label + ' not found: ' + file);
  }
  const info = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' });
  if (info.status !== 0 || info.stdout.trim() !== plan.appIdentifier) {
    throw new Error('application bundle ID does not match the Local Studio manifest');
  }
  mkdirSync(path.dirname(plan.helperDest), { recursive: true });
  mkdirSync(path.dirname(plan.plistDest), { recursive: true });
  // Tauri's externalBin already placed the helper here; copying a file onto
  // itself throws, and an explicit --helper elsewhere still replaces it.
  if (realpathSync(helper) !== realpathSync(plan.helperDest)) copyFileSync(helper, plan.helperDest);
  chmodSync(plan.helperDest, 0o755);
  copyFileSync(plan.plist, plan.plistDest);
  // Inside-out: native executables, then app. --force replaces the ad-hoc signature
  // Tauri applied so both carry the same identity.
  // Re-sign the first-party executable sidecars with stable, product-owned
  // identifiers. Required binaries are not silently omitted. No service
  // registration, permission grant, or credential operation occurs here.
  for (const item of plan.nestedSigning) {
    if (!existsSync(item.target)) {
      if (item.required) throw new Error('required native executable not found: ' + item.name);
      continue;
    }
    if (realpathSync(item.target) !== path.join(realpathSync(path.dirname(item.target)), item.name)) {
      throw new Error('native executable must not be a symlink: ' + item.name);
    }
    run('codesign', signArgs(plan.identity, item.target, item.identifier));
  }
  run('codesign', signArgs(plan.identity, app, plan.appIdentifier));
  run(plan.verify[0], plan.verify.slice(1));
  return plan;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const flags = parseArgs(process.argv.slice(2));
  try {
    const plan = stageRcHelper({
      app: flags.app,
      helper: flags.helper,
      plist: flags.plist,
      identity: flags.identity,
      dryRun: Boolean(flags.dryRun),
    });
    console.log('[stage-rc-helper] ' + (flags.dryRun ? 'dry-run plan: ' : 'staged: ')
      + JSON.stringify(plan, null, 2));
  } catch (error) {
    console.error('[stage-rc-helper] ' + error.message);
    process.exit(1);
  }
}
