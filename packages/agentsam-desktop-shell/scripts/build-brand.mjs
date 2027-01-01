#!/usr/bin/env node
// Reads one manifests/<brand>.json and writes src-tauri/tauri.conf.json.
// Usage:
//   node scripts/build-brand.mjs <brand> [--icon-url <url>]
//   node scripts/build-brand.mjs <brand> --config-only   (config only: no icons, no sidecar builds)
//   build-brand <brand> --icon-url https://asr…/icon.png

import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { composePlatformAppIcons } from './compose-app-icon.mjs';
import { resolveSigningIdentity, describeSigning } from './signing-identity.mjs';
import { validateNative, missingRequiredSidecars, targetOs } from './native-requirements.mjs';
import { buildSync as esbuildSync } from 'esbuild';
import { independentXcodeAppTargets } from './desktop-app-target.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function fail(message) {
  console.error(`[build-brand] ERROR: ${message}`);
  process.exit(1);
}

function loadJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    fail(`could not read/parse ${filePath}: ${err.message}`);
  }
}

function filesEqual(left, right) {
  if (!existsSync(left) || !existsSync(right)) return false;
  return readFileSync(left).equals(readFileSync(right));
}

function copyFileIfChanged(source, destination) {
  if (filesEqual(source, destination)) return false;
  copyFileSync(source, destination);
  return true;
}

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: {
    'icon-url': { type: 'string' },
    target: { type: 'string' },
    'node-sidecar': { type: 'string' },
    'config-only': { type: 'boolean' },
  },
  allowPositionals: true,
  strict: false,
});

// tauri.conf.json is generated and untracked. --config-only writes just that
// file from the manifest so tests and fresh clones never need a native build.
const configOnly = flags['config-only'] === true;

const arg = positionals[0];
if (!arg) fail('usage: build-brand <brand-name-or-path> [--icon-url <url>]');

const manifestPath =
  arg.endsWith('.json') || arg.includes('/')
    ? path.resolve(process.cwd(), arg)
    : path.join(ROOT, 'manifests', `${arg}.json`);

if (!existsSync(manifestPath)) fail(`manifest not found: ${manifestPath}`);
const manifest = loadJson(manifestPath);

if (manifest.app_id === 'local-studio') {
  const independentApps = independentXcodeAppTargets(ROOT);
  if (independentApps.length) fail('AgentSam.app must use its canonical desktop shell; independent macOS Xcode application target(s): ' + independentApps.join(', '));
}

// --- 2. minimal schema validation (mirrors manifests/schema.json) ---
const REQUIRED = [
  'app_id',
  'app_name',
  'bundle_identifier',
  'base_url',
  'deep_link_scheme',
  'identity_provider',
];
const VALID_IDENTITY_PROVIDERS = ['portable', 'agentsam', 'inneranimalmedia', 'google', 'github', 'gcp', 'email', 'google_desktop_and_cloudflare'];

for (const field of REQUIRED) {
  if (!manifest[field]) fail(`manifest missing required field: ${field}`);
}
if (!/^[a-z0-9-]+$/.test(manifest.app_id)) {
  fail(`app_id must match ^[a-z0-9-]+$, got: ${manifest.app_id}`);
}
if (!/^[a-z0-9.-]+$/.test(manifest.bundle_identifier)) {
  fail(`bundle_identifier must match ^[a-z0-9.-]+$, got: ${manifest.bundle_identifier}`);
}
if (!/^[a-z][a-z0-9]*$/.test(manifest.deep_link_scheme)) {
  fail(`deep_link_scheme must match ^[a-z][a-z0-9]*$, got: ${manifest.deep_link_scheme}`);
}
if (!VALID_IDENTITY_PROVIDERS.includes(manifest.identity_provider)) {
  fail(
    `identity_provider must be one of ${VALID_IDENTITY_PROVIDERS.join(', ')}, got: ${manifest.identity_provider}`,
  );
}
try {
  new URL(manifest.base_url);
} catch {
  fail(`base_url is not a valid URL: ${manifest.base_url}`);
}

const VALID_SURFACES = ['workspace', 'app', 'store', 'portal', 'brand'];
if (manifest.surface && !VALID_SURFACES.includes(manifest.surface)) {
  fail(`surface must be one of ${VALID_SURFACES.join(', ')}, got: ${manifest.surface}`);
}
if (manifest.launch_path && (!manifest.launch_path.startsWith('/') || manifest.launch_path.includes(' '))) {
  fail(`launch_path must start with '/' and contain no spaces, got: ${manifest.launch_path}`);
}
if (manifest.allowed_web_origins) {
  if (!Array.isArray(manifest.allowed_web_origins)) {
    fail(`allowed_web_origins must be an array, got: ${typeof manifest.allowed_web_origins}`);
  }
  for (const origin of manifest.allowed_web_origins) {
    try {
      new URL(origin);
    } catch {
      fail(`allowed_web_origin is not a valid URL: ${origin}`);
    }
  }
}

{
  const nativeProblems = validateNative(manifest.native);
  if (nativeProblems.length) fail('manifest.native is invalid: ' + nativeProblems.join('; '));
}

console.log(`[build-brand] manifest OK: ${manifest.app_id} (${manifest.app_name})`);

// --- 3. load the update signing public key ---
// This is the ONLY thing read from the private/public keypair -- the
// .pub file's raw content is what tauri.conf.json's pubkey field wants,
// as-is, no further decoding. The private key is never touched here.
const pubkeyPath = path.join(ROOT, 'update-signing.key.pub');
let pubkey = null;
if (existsSync(pubkeyPath)) {
  pubkey = readFileSync(pubkeyPath, 'utf8').trim();
} else {
  console.warn(
    '[build-brand] WARNING: no update-signing.key.pub found -- updater plugin will be left unconfigured for this build.',
  );
}

// --- 4. resolve icon ---
// Precedence:
//   1. manifest.app_icon (SVG mark + surface profiles → platform masters)
//   2. --icon-url / manifest.icon_source_url (fallback raster)
//   3. manifest.icon_set/icon.png on disk
// Never use Cloudflare Images avatar/hero/public delivery variants as masters.
const srcTauriDir = path.join(ROOT, 'src-tauri');
const iconsDir = path.join(srcTauriDir, 'icons');
const targetIcon = path.join(iconsDir, 'icon.png');

async function fetchIconFromUrl(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`icon URL HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 64) throw new Error('icon URL returned empty/too-small body');
  mkdirSync(iconsDir, { recursive: true });
  if (existsSync(dest) && readFileSync(dest).equals(buf)) return false;
  writeFileSync(dest, buf);
  return true;
}

async function resolveIcon() {
  mkdirSync(iconsDir, { recursive: true });

  if (manifest.app_icon && (manifest.app_icon.mark || manifest.icon_mark_svg)) {
    try {
      const composed = await composePlatformAppIcons({
        manifest,
        shellRoot: ROOT,
        iconsDir,
        targetIcon,
      });
      if (composed.composed) {
        console.log(
          `[build-brand] app_icon composed from SVG mark → ${composed.masters.macos || targetIcon}`,
        );
        console.log(
          `[build-brand] icon previews: ${path.join(iconsDir, 'composed', 'preview')} (1024…32)`,
        );
        return {
          forceRegen: Boolean(composed.tauriInputChanged),
          source: 'app_icon_compose',
          composed,
        };
      }
      console.warn(
        `[build-brand] WARNING: app_icon compose skipped (${composed.reason}) — falling back.`,
      );
    } catch (error) {
      console.warn(
        `[build-brand] WARNING: app_icon compose failed (${error.message}) — falling back to raster.`,
      );
    }
  }

  const iconUrl = String(
    flags['icon-url'] ||
      manifest.app_icon?.fallback_master ||
      manifest.icon_source_url ||
      '',
  ).trim();

  if (iconUrl) {
    try {
      const changed = await fetchIconFromUrl(iconUrl, targetIcon);
      console.log(
        changed
          ? `[build-brand] icon downloaded from ${iconUrl} (fallback raster)`
          : `[build-brand] fallback icon unchanged: ${iconUrl}`,
      );
      return { forceRegen: changed, source: 'fallback_url' };
    } catch (error) {
      console.warn(
        `[build-brand] WARNING: icon URL failed (${error.message}) — falling back to icon_set/placeholder.`,
      );
    }
  }

  if (manifest.icon_set) {
    const brandIconPath = path.resolve(ROOT, manifest.icon_set, 'icon.png');
    if (existsSync(brandIconPath)) {
      const changed = copyFileIfChanged(brandIconPath, targetIcon);
      console.log(
        changed
          ? `[build-brand] icon copied from ${brandIconPath}`
          : `[build-brand] icon_set unchanged: ${brandIconPath}`,
      );
      return { forceRegen: changed, source: 'icon_set' };
    }
    console.warn(
      `[build-brand] WARNING: icon_set "${manifest.icon_set}" has no icon.png at ${brandIconPath} -- keeping existing placeholder icon.`,
    );
  } else {
    console.warn(
      `[build-brand] WARNING: no icon source. Set app_icon, manifest.icon_source_url, or pass --icon-url.`,
    );
  }
  return { forceRegen: false, source: 'none' };
}

const signing = resolveSigningIdentity();
if (process.platform === 'darwin') console.log('[build-brand] ' + describeSigning(signing));
const iconResolve = configOnly ? { forceRegen: false } : await resolveIcon();
const forceIconRegen = Boolean(iconResolve.forceRegen);
const trayIconPath = existsSync(path.join(iconsDir, 'tray-32.png'))
  ? 'icons/tray-32.png'
  : 'icons/32x32.png';

// Tauri macOS bundler needs icns + sized PNGs — a lone 1024 PNG → "No matching IconType".
const BUNDLE_ICONS = [
  'icons/32x32.png',
  'icons/128x128.png',
  'icons/128x128@2x.png',
  'icons/icon.icns',
  'icons/icon.ico',
];

function generateIconSet({ force = false } = {}) {
  if (!existsSync(targetIcon)) {
    console.warn('[build-brand] WARNING: no icons/icon.png — skipping icon set generation');
    return;
  }
  const icns = path.join(iconsDir, 'icon.icns');
  const master = path.join(iconsDir, 'icon-1024-master.png');
  const sourceChanged = !filesEqual(targetIcon, master);
  const needsRegen =
    force ||
    sourceChanged ||
    !existsSync(icns) ||
    !existsSync(path.join(iconsDir, '32x32.png')) ||
    !existsSync(path.join(iconsDir, 'icon.ico'));
  if (!needsRegen) {
    console.log('[build-brand] icon set up to date (content unchanged; outputs present)');
    return;
  }
  // Keep one stable content-addressed master. Never use mtimes as icon authority.
  if (sourceChanged) {
    copyFileSync(targetIcon, master);
  }
  console.log('[build-brand] generating Tauri icon set from', master);
  const r = spawnSync(
    'npx',
    ['tauri', 'icon', master, '--output', iconsDir],
    { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  if (r.status !== 0) {
    fail(`tauri icon failed (exit ${r.status}) — macOS bundle needs icon.icns`);
  }
  // Restore tray/app PNG only if Tauri rewrote it to different bytes.
  if (existsSync(master)) copyFileIfChanged(master, targetIcon);
  // Verify expected bundle icons exist.
  for (const rel of BUNDLE_ICONS) {
    const p = path.join(srcTauriDir, rel);
    if (!existsSync(p)) fail(`missing bundle icon after generation: ${rel}`);
  }
  console.log('[build-brand] icon set ready:', BUNDLE_ICONS.join(', '));
}

if (!configOnly) generateIconSet({ force: forceIconRegen });

// --- 5. build the updater endpoint ---
// {{target}}/{{arch}}/{{current_version}} are Tauri's own runtime
// placeholders, substituted by the updater plugin itself. app_id is
// baked in statically here since tauri.conf.json is already per-brand.
//
// The signed updater Worker is already deployed at the canonical
// InnerAnimalMedia update authority. Keep one constant here so generated
// per-brand Tauri configs cannot drift back to a retired host.
const UPDATES_DOMAIN = 'https://updates.inneranimalmedia.com';
const updaterEndpoint = `${UPDATES_DOMAIN}/updates/${manifest.app_id}/{{target}}/{{arch}}/{{current_version}}`;

// --- 6. assemble tauri.conf.json ---
const offlineShell = manifest.feature_flags?.offline_shell === true;
const desktopSpa = manifest.feature_flags?.desktop_spa === true;
const launchUrl = offlineShell || desktopSpa
  ? 'index.html'
  : new URL(manifest.launch_path || '/', manifest.base_url).toString();
const rawPlatform = String(flags.target || process.env.TAURI_ENV_PLATFORM || '').toLowerCase();
const targetFamily = rawPlatform === 'ios' || rawPlatform === 'android' ? 'mobile' : 'desktop';

const agentsamdSidecar = targetFamily === 'desktop'
  && manifest.feature_flags?.agentsamd_sidecar === true;

// Identity config comes from the manifest only -- no environment variables.
const identityAuthority = String(manifest.auth?.authority || 'service').toLowerCase();
const configuredServiceOrigin = String(manifest.auth?.service_origin || '').trim().replace(/\/$/, '');

if (!['service', 'standalone'].includes(identityAuthority)) {
  fail('identity authority must be service or standalone, got: ' + identityAuthority);
}
if (desktopSpa && identityAuthority === 'service' && !configuredServiceOrigin) {
  fail('manifest auth.service_origin is required for service-authority desktop builds (e.g. "https://your-identity-service.example.com")');
}
if (identityAuthority === 'service' && configuredServiceOrigin) {
  try {
    const parsed = new URL(configuredServiceOrigin);
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('unsupported protocol');
  } catch {
    fail('manifest auth.service_origin is not a valid HTTP(S) origin: ' + configuredServiceOrigin);
  }
}

const generatedDir = path.join(ROOT, 'src-tauri', 'generated');
mkdirSync(generatedDir, { recursive: true });
const identityRuntimeConfig = {
  schema: 'agentsam.identity-runtime.v1',
  authority: identityAuthority,
  service_origin: configuredServiceOrigin || null,
  native_session: manifest.auth?.native_session || 'bearer',
  local_state: manifest.local_state || { adapter: 'sqlite', authority: 'device' },
  target_family: targetFamily,
};
writeFileSync(
  path.join(generatedDir, 'identity-runtime.json'),
  JSON.stringify(identityRuntimeConfig, null, 2) + '\n',
);

if (desktopSpa && targetFamily === 'desktop') {
  esbuildSync({
    entryPoints: [path.join(ROOT, 'scripts', 'local-provider-bridge.mjs')],
    outfile: path.join(generatedDir, 'local-provider-bridge.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'silent',
  });
}

if (agentsamdSidecar && !configOnly) {
  const sidecarArgs = [path.join(__dirname, 'prepare-sidecars.mjs')];
  if (flags.target) sidecarArgs.push('--target', flags.target);
  if (flags['node-sidecar']) sidecarArgs.push('--node-sidecar', flags['node-sidecar']);
  const prep = spawnSync(process.execPath, sidecarArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  if (prep.status !== 0) fail(`agentsamd sidecar build failed (exit ${prep.status})`);
}

const swiftIslandTriple =
  flags.target ||
  process.env.TAURI_ENV_TARGET_TRIPLE ||
  (process.platform === 'darwin'
    ? process.arch === 'arm64'
      ? 'aarch64-apple-darwin'
      : 'x86_64-apple-darwin'
    : null);
const swiftIslandSidecar =
  agentsamdSidecar &&
  swiftIslandTriple !== null &&
  swiftIslandTriple.endsWith('-apple-darwin') &&
  existsSync(path.join(ROOT, 'src-tauri', 'binaries', 'agentsam-swift-island-' + swiftIslandTriple));
if (agentsamdSidecar) {
  console.log(
    swiftIslandSidecar
      ? '[build-brand] Swift island sidecar bundled for ' + swiftIslandTriple
      : '[build-brand] Swift island not bundled (no binary for target); tray fallback',
  );
}
// With --config-only nothing was built, so a sidecar the manifest requires on
// this OS is declared from the manifest instead of from what exists on disk.
const manifestRequiresAppServer = (manifest.native?.sidecars || []).some(
  (sidecar) => sidecar.id === 'agentsam-app-server' && sidecar.required_on.includes(targetOs(swiftIslandTriple)),
);
const manifestRequiresHelper = (manifest.native?.sidecars || []).some(
  (sidecar) => sidecar.id === 'agentsam-rc-helper' && sidecar.required_on.includes(targetOs(swiftIslandTriple)),
);
const rcHelperSidecar =
  agentsamdSidecar &&
  swiftIslandTriple !== null &&
  swiftIslandTriple.endsWith('-apple-darwin') &&
  (existsSync(path.join(ROOT, 'src-tauri', 'binaries', 'agentsam-rc-helper-' + swiftIslandTriple))
    || (configOnly && manifestRequiresHelper));
if (agentsamdSidecar) {
  console.log(
    rcHelperSidecar
      ? '[build-brand] RC native helper bundled for ' + swiftIslandTriple
        + ' (run scripts/stage-rc-helper.mjs post-bundle for LaunchAgents plist)'
      : '[build-brand] RC native helper not bundled (no binary for target); device-key status unavailable',
  );
}

const declaredAppManifest = String(manifest.app_manifest || '').trim();
let appManifestRel = null;
if (desktopSpa) {
  if (!declaredAppManifest) {
    fail('desktop_spa builds require manifest.app_manifest (path to this product agentsam.app.json)');
  }
  const appManifestAbs = path.resolve(path.dirname(manifestPath), declaredAppManifest);
  if (!existsSync(appManifestAbs)) {
    fail('manifest.app_manifest not found: ' + appManifestAbs);
  }
  appManifestRel = path.relative(srcTauriDir, appManifestAbs).split(path.sep).join('/');
}

const config = {
  $schema: 'https://schema.tauri.app/config/2',
  productName: manifest.app_name,
  version: manifest.version || '0.1.0',
  identifier: manifest.bundle_identifier,
  build: {
    frontendDist: '../dist',
  },
  app: {
    withGlobalTauri: true,
    windows: [
      {
        label: 'main',
        title: manifest.app_name,
        width: 1200,
        height: 800,
        url: launchUrl,
        ...(targetFamily === 'desktop' && manifest.feature_flags?.integrated_titlebar === true
          ? { titleBarStyle: 'Overlay', hiddenTitle: true, trafficLightPosition: { x: 16, y: 21 }, minWidth: 920, minHeight: 560 }
          : {}),
      },
    ],
    trayIcon: targetFamily === 'desktop' && manifest.feature_flags?.tray !== false ? { iconPath: trayIconPath } : undefined,
  },
  bundle: {
    active: true,
    icon: BUNDLE_ICONS,
    // Tauri must emit the signed updater archive alongside the app/DMG. Keep
    // this aligned with the updater plugin and the desktop release gate.
    ...(targetFamily === 'desktop' && manifest.feature_flags?.auto_update !== false
      ? { createUpdaterArtifacts: true }
      : {}),
    ...(targetFamily === 'desktop' ? { macOS: { signingIdentity: signing.identity, entitlements: 'entitlements.plist' } } : {}),
    // iOS: Team ID comes from the environment after Apple Developer
    // enrollment activates -- never hardcode it, never commit a placeholder.
    // Absent team = unsigned simulator-only config; ios-readiness reports it.
    ...(rawPlatform === 'ios'
      ? {
          iOS: {
            minimumSystemVersion: '15.0',
            ...(process.env.APPLE_DEVELOPMENT_TEAM
              ? { developmentTeam: process.env.APPLE_DEVELOPMENT_TEAM }
              : {}),
          },
        }
      : {}),
    ...(agentsamdSidecar
      ? {
          externalBin: [
            'binaries/agentsamd',
            // Rust daemon: prepare-sidecars builds it unconditionally (build
            // fails without it), so it is always declared here. Go stays the
            // default; Rust runs only on the advanced Runtime choice.
            'binaries/agentsamd-rust',
            ...(manifestRequiresAppServer ? ['binaries/agentsam-app-server'] : []),
            'binaries/node',
            // Swift island rides along only when prepare-sidecars built it
            // for this target (macOS + Swift toolchain); otherwise the
            // shell's Tauri tray is the menu bar presence.
            ...(swiftIslandSidecar ? ['binaries/agentsam-swift-island'] : []),
            // RC native helper rides along only when prepare-sidecars
            // built it; stage-rc-helper.mjs installs its LaunchAgents
            // plist and re-signs inside-out after bundling.
            ...(rcHelperSidecar ? ['binaries/agentsam-rc-helper'] : []),
          ],
        }
      : {}),
    ...(desktopSpa
      ? {
          resources: {
            'generated/identity-runtime.json': 'runtime/identity/runtime.json',
            [appManifestRel]: 'runtime/identity/app.json',
            ...(targetFamily === 'desktop'
              ? {
                  'generated/runtime/cad/': 'runtime/cad/',
                  ...(manifestRequiresAppServer ? { 'generated/runtime/native/app-server.json': 'runtime/native/app-server.json' } : {}),
                  '../../agentsam-database-editor/scripts/local-sqlite-bridge.mjs':
                    'runtime/database/scripts/local-sqlite-bridge.mjs',
                  '../../agentsam-database-editor/src/adapters/sqlite.js':
                    'runtime/database/src/adapters/sqlite.js',
                  '../../../migrations/runtime': 'runtime/migrations',
                  '../../identity/scripts/local-identity-bridge.mjs':
                    'runtime/identity/scripts/local-identity-bridge.mjs',
                  '../../identity/src': 'runtime/identity/src',
                  '../../identity/migrations/sqlite': 'runtime/identity/migrations/sqlite',
                  'generated/local-provider-bridge.mjs': 'runtime/provider/local-provider-bridge.mjs',
                  // Native LSP requires BOTH the IPC entrypoint and portable
                  // agentsam-ide host. Keep these in generated config so every
                  // white-label/release build contains them.
                  '../scripts/native-lsp-bridge.mjs': 'runtime/lsp/native-lsp-bridge.mjs',
                  '../../agentsam-ide/src/lsp/host.mjs': 'runtime/lsp/host.mjs',
                }
              : {}),
          },
        }
      : {}),
  },
  plugins: {
    'deep-link': {
      desktop: {
        schemes: [manifest.deep_link_scheme],
      },
      mobile: [{ scheme: [manifest.deep_link_scheme] }],
    },
    ...(targetFamily === 'desktop' && pubkey && manifest.feature_flags?.auto_update !== false
      ? {
          updater: {
            pubkey,
            endpoints: [updaterEndpoint],
          },
        }
      : {}),
  },
};

// The manifest declares what must be inside the app; a build that is missing
// any of it fails here rather than shipping without it.
if (manifest.native && agentsamdSidecar && !configOnly) {
  const bundledSidecars = (config.bundle.externalBin || []).map((bin) => bin.replace(/^binaries\//, ''));
  const os = targetOs(swiftIslandTriple);
  const missing = missingRequiredSidecars(manifest.native, bundledSidecars, os);
  if (missing.length) {
    fail(
      'required native sidecar(s) not bundled for ' + os + ': ' + missing.join(', ')
        + '. They are required by manifest.native.sidecars; build them (macOS needs the Swift toolchain from Xcode) and retry.',
    );
  }
}

const outPath = path.join(srcTauriDir, 'tauri.conf.json');
writeFileSync(outPath, JSON.stringify(config, null, 2) + '\n');
console.log(`[build-brand] wrote ${outPath}`);
console.log('[build-brand] target family: ' + targetFamily + '; identity authority: ' + identityAuthority + (configuredServiceOrigin ? ' @ ' + configuredServiceOrigin : ''));
console.log(`[build-brand] window url: ${launchUrl}${desktopSpa ? ' (desktop_spa)' : offlineShell ? ' (recovery_shell)' : ''}`);
console.log(
  `[build-brand] done. Next: cd src-tauri && cargo check   (or: npm run build, once a real dist/ exists)`,
);
