// Checks a built <App>.app against its brand manifest: everything the manifest
// says must be inside (manifest.native) is there, the background-service files
// say what the manifest says, the identity matches, and the signature is
// valid. One source of truth: nothing is listed here that the manifest does
// not declare.
//
// Evidence holds digests only. It never records a signing certificate name,
// which embeds the signer's Apple ID email.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import nodeFs from 'node:fs';
import path from 'node:path';
import { inspectArtifactBoundary } from '../../../scripts/lib/artifact-boundary.mjs';

const sha256 = (fs, file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Paths (inside the .app) the manifest requires on macOS. */
export function requiredBundleEntries(manifest) {
  const native = manifest.native ?? {};
  const executables = (native.sidecars ?? [])
    .filter((sidecar) => (sidecar.required_on ?? []).includes('macos'))
    .map((sidecar) => ({ id: sidecar.id, path: 'Contents/MacOS/' + sidecar.id }));
  const launchAgents = (native.background_services ?? [])
    .filter((service) => service.mechanism === 'smappservice' && service.platforms.includes('macos'))
    .map((service) => ({
      id: service.id,
      label: service.label,
      program: 'Contents/MacOS/' + service.sidecar,
      path: 'Contents/Library/LaunchAgents/' + service.plist,
    }));
  return { executables, launchAgents };
}

function plistJson(run, file) {
  const result = run('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8', timeout: 15000 });
  if (result.status !== 0) throw new Error('plutil_failed:' + path.basename(file));
  return JSON.parse(result.stdout);
}

/**
 * @returns {{ ok: boolean, problems: string[], evidence: object }}
 */
export function verifyAppBundle({ appPath, manifest, fs = nodeFs, run = spawnSync }) {
  const problems = [];
  const evidence = { app: path.basename(appPath), executables: {}, launch_agents: {} };
  const { executables, launchAgents } = requiredBundleEntries(manifest);

  const infoPath = path.join(appPath, 'Contents/Info.plist');
  if (!fs.existsSync(infoPath)) {
    problems.push('Info.plist is missing');
  } else {
    try {
      const info = plistJson(run, infoPath);
      if (info.CFBundleIdentifier !== manifest.bundle_identifier) {
        problems.push('bundle identifier is ' + info.CFBundleIdentifier + ', manifest says ' + manifest.bundle_identifier);
      }
      if (manifest.version && info.CFBundleShortVersionString !== manifest.version) {
        problems.push('app version is ' + info.CFBundleShortVersionString + ', manifest says ' + manifest.version);
      }
      if (manifest.bundle_identifier === 'com.inneranimalmedia.agentsam' && info.AgentSamDesktopContinuityContract !== 'agentsam.desktop.bundle-continuity.v1') {
        problems.push('Info.plist missing the native bundle continuity contract');
      }
      evidence.bundle_identifier = info.CFBundleIdentifier;
      evidence.version = info.CFBundleShortVersionString;
    } catch (error) {
      problems.push('Info.plist unreadable: ' + error.message);
    }
  }

  for (const entry of executables) {
    const file = path.join(appPath, entry.path);
    if (!fs.existsSync(file)) {
      problems.push('required sidecar missing from the app: ' + entry.id);
    } else if ((fs.statSync(file).mode & 0o111) === 0) {
      problems.push('sidecar is not executable: ' + entry.id);
    } else {
      evidence.executables[entry.id] = sha256(fs, file);
    }
  }

  if (executables.some((entry) => entry.id === 'agentsam-app-server')) {
    const file = path.join(appPath, 'Contents/Resources/runtime/native/app-server.json');
    try {
      const provenance = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (provenance.schema !== 'agentsam.native.app-server.v1' ||
          !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(provenance.version) ||
          !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(provenance.machine_version) ||
          !/^(aarch64|x86_64)-apple-darwin$/.test(provenance.target) ||
          !/^[0-9a-f]{40}$/.test(provenance.source_commit) ||
          typeof provenance.source_dirty !== 'boolean' ||
          !/^[0-9a-f]{64}$/.test(provenance.cargo_lock_sha256)) {
        throw new Error('invalid provenance');
      }
      evidence.app_server = provenance;
    } catch (error) {
      problems.push('app-server build provenance missing or invalid: ' + error.message);
    }
  }

  // Verify the identity of every declared executable that is present. A
  // valid bundle seal alone does not establish a shared developer team or
  // the manifest's explicit first-party signing identifiers.
  const signingMetadata = (file) => {
    const result = run('codesign', ['-d', '--verbose=4', file], { encoding: 'utf8', timeout: 30000 });
    const output = (result.stdout ?? '') + '\n' + (result.stderr ?? '');
    const identifier = /^Identifier=(.+)$/m.exec(output)?.[1]?.trim();
    const team = /^TeamIdentifier=(.+)$/m.exec(output)?.[1]?.trim();
    return result.status === 0 && identifier && team ? { identifier, team } : null;
  };
  const mainSignature = signingMetadata(appPath);
  if (!mainSignature || mainSignature.identifier !== manifest.bundle_identifier) {
    problems.push('app signing identifier does not match the manifest');
  }
  evidence.native_code_signing = {};
  for (const sidecar of manifest.native?.sidecars ?? []) {
    const file = path.join(appPath, 'Contents/MacOS', sidecar.id);
    if (!fs.existsSync(file)) continue;
    const signed = signingMetadata(file);
    if (!signed || !mainSignature || signed.team !== mainSignature.team) {
      problems.push(sidecar.id + ' signing team does not match the application');
    }
    if (sidecar.macos_signing_suffix &&
        signed?.identifier !== manifest.bundle_identifier + '.' + sidecar.macos_signing_suffix) {
      problems.push(sidecar.id + ' signing identifier does not match the manifest');
    }
    if (signed) evidence.native_code_signing[sidecar.id] = signed;
  }

  for (const agent of launchAgents) {
    const file = path.join(appPath, agent.path);
    if (!fs.existsSync(file)) {
      problems.push('background-service file missing for ' + agent.id + ' (macOS cannot register it)');
      continue;
    }
    try {
      const plist = plistJson(run, file);
      if (plist.Label !== agent.label) problems.push(agent.id + ' plist Label is ' + plist.Label + ', manifest says ' + agent.label);
      if (plist.BundleProgram !== agent.program) problems.push(agent.id + ' plist BundleProgram is ' + plist.BundleProgram + ', manifest says ' + agent.program);
      evidence.launch_agents[agent.id] = sha256(fs, file);
    } catch (error) {
      problems.push(agent.id + ' plist unreadable: ' + error.message);
    }
  }

  // The daemon sends iMessages through osascript, which is an Apple event. A
  // hardened-runtime app is refused (no prompt at all) unless it carries the
  // Apple-events entitlement, and the prompt needs the usage string.
  if (executables.some((entry) => entry.id === 'agentsamd')) {
    const infoFile = path.join(appPath, 'Contents/Info.plist');
    const signed = [];
    if (fs.existsSync(infoFile)) {
      try {
        const info = plistJson(run, infoFile);
        if (!info.NSAppleEventsUsageDescription) {
          problems.push('Info.plist has no NSAppleEventsUsageDescription (macOS cannot ask for Messages automation)');
        }
        if (info.CFBundleExecutable) signed.push({ id: 'app', file: path.join(appPath, 'Contents/MacOS', info.CFBundleExecutable) });
      } catch { /* already reported above */ }
    }
    for (const entry of executables.filter((e) => e.id === 'agentsamd')) signed.push({ id: entry.id, file: path.join(appPath, entry.path) });
    evidence.apple_events_entitlement = {};
    for (const entry of signed) {
      if (!fs.existsSync(entry.file)) {
        if (entry.id === 'app') problems.push('the app executable named by Info.plist is missing');
        continue;
      }
      const result = run('codesign', ['-d', '--entitlements', ':-', entry.file], { encoding: 'utf8', timeout: 30000 });
      const has = /com\.apple\.security\.automation\.apple-events/.test((result.stdout ?? '') + (result.stderr ?? ''));
      evidence.apple_events_entitlement[entry.id] = has;
      if (!has) problems.push(entry.id + ' is signed without com.apple.security.automation.apple-events (iMessage sending would be refused)');
    }
  }

  // The real bundle contains more than its signed executable: scan the
  // packaged resources before reporting distribution acceptance.
  if (fs === nodeFs && fs.existsSync(appPath)) {
    const boundary = inspectArtifactBoundary(appPath, { surface: 'distribution' });
    evidence.artifact_boundary = { checked: boundary.checked, ok: boundary.ok };
    for (const item of boundary.findings) problems.push('artifact exposure: ' + item.rule + ': ' + item.path);
  }

  const signature = run('codesign', ['--verify', '--deep', '--strict', appPath], { encoding: 'utf8', timeout: 120000 });
  if (signature.status !== 0) problems.push('codesign --verify --deep --strict failed');
  evidence.signature_valid = signature.status === 0;

  return { ok: problems.length === 0, problems, evidence };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const [appPath, manifestPath] = process.argv.slice(2);
  if (!appPath || !manifestPath) {
    console.error('usage: verify-app-bundle.mjs <App.app> <manifest.json>');
    process.exit(2);
  }
  const result = verifyAppBundle({ appPath: path.resolve(appPath), manifest: JSON.parse(nodeFs.readFileSync(manifestPath, 'utf8')) });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
