import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { findDesktopApp } from '../cli/desktop-launch.js';
import { parseWranglerJsoncBindings } from '../knowledge/wrangler-binding-discovery.js';
import { listAppManifests } from '../../packages/agentsam-desktop-shell/scripts/app-discovery.mjs';
import { processError } from '@inneranimalmedia/agentsam-errors';

const IGNORED_DIRECTORIES = new Set([
  '.git', 'node_modules', 'dist', 'build', '.output', 'target',
  'coverage', 'test', 'tests', 'fixtures', 'public', 'vendor', '.agentsam',
]);

function relative(root, value) {
  return path.relative(root, value).split(path.sep).join('/');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw processError('Unable to read ' + file + ': ' + error.message, {
      command: 'agentsam app inventory',
      stage: 'read_manifest',
      cause: error,
    });
  }
}

function walkManifestFiles(directory, filename, output = []) {
  if (!fs.existsSync(directory)) return output;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || IGNORED_DIRECTORIES.has(entry.name)) continue;
    const child = path.join(directory, entry.name);
    const candidate = path.join(child, filename);
    if (fs.existsSync(candidate)) output.push(candidate);
    walkManifestFiles(child, filename, output);
  }
  return output.sort();
}

function readPackage(directory) {
  const file = path.join(directory, 'package.json');
  return fs.existsSync(file) ? readJson(file) : null;
}

function routeEntrypoint(manifest) {
  const routes = manifest?.routes;
  if (typeof routes?.entry === 'string') return routes.entry;
  if (typeof routes?.['app.home']?.path === 'string') return routes['app.home'].path;
  if (typeof routes?.home === 'string') return routes.home;
  if (Array.isArray(routes) && typeof routes[0] === 'string') return routes[0];
  if (typeof manifest?.entrypoints?.frontend === 'string') return manifest.entrypoints.frontend;
  if (typeof manifest?.entry === 'string') return manifest.entry;
  return null;
}

function installDeclaration(manifest) {
  if (manifest?.distribution?.installable_external === true) return 'external-install-declared';
  if (manifest?.install?.supported === true) return 'install-supported-declared';
  if (manifest?.install?.supported === false || manifest?.installable === false) return 'not-independently-installable';
  if (typeof manifest?.install?.command === 'string') return 'install-command-declared';
  return 'not-declared';
}

function flattenImplementationPaths(implementation) {
  if (!implementation || typeof implementation !== 'object') return [];
  const output = [];
  for (const key of ['frontend', 'backend', 'migration', 'packages']) {
    const value = implementation[key];
    const values = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
    for (const item of values) {
      if (typeof item === 'string' && item.trim() && !item.includes('*')) {
        output.push({ role: key, path: item });
      }
    }
  }
  return output.filter((item, i) => output.findIndex(other => other.role === item.role && other.path === item.path) === i);
}

function appRow(root, app) {
  const manifest = app.manifest;
  const packageJson = readPackage(app.dir);
  const manifestPackage = manifest.package || null;
  const npmPackage = packageJson?.name || null;
  const manifestVersion = manifest.version || null;
  const npmVersion = packageJson?.version || null;
  const directoryName = path.basename(app.dir);
  const directoryIdMatch = directoryName === app.id
    ? 'match'
    : manifest.directory_id_exception === true ? 'declared-exception' : 'mismatch';

  return {
    id: app.id,
    name: app.name,
    sourceDirectory: relative(root, app.dir),
    manifestPath: relative(root, app.manifestPath),
    package: {
      manifestName: manifestPackage,
      npmName: npmPackage,
      nameMatch: manifestPackage && npmPackage ? manifestPackage === npmPackage : null,
      manifestVersion,
      npmVersion,
      versionMatch: manifestVersion && npmVersion ? manifestVersion === npmVersion : null,
      private: packageJson?.private ?? null,
    },
    entrypoint: routeEntrypoint(manifest),
    screenCount: Array.isArray(manifest.screens) ? manifest.screens.length : 0,
    declaredModules: Array.isArray(manifest.modules) ? manifest.modules.map(item => ({ ...item, packageRelationship: item.package && item.package === manifestPackage ? 'host-package' : 'separate-or-unspecified' })) : [],
    installDeclaration: installDeclaration(manifest),
    distributionKind: manifest.distribution?.kind || null,
    releaseStatus: manifest.distribution?.release_status || null,
    directoryIdMatch,
    manifest,
  };
}

function packageKind(manifest) {
  return manifest.kind || manifest.type || manifest.product?.kind || manifest.class || 'unclassified';
}

function packageManifestRow(root, file, appRoots, packageRoots, checkPaths) {
  const directory = path.dirname(file);
  const manifest = readJson(file);
  const packageJson = readPackage(directory);
  const ownerAppId = manifest.owner_app_id || null;
  const declaredHost = manifest.distribution?.owner_host || null;
  const effectiveHost = declaredHost || ownerAppId;
  const implementationRoot = (declaredHost && appRoots.get(declaredHost))
    || (ownerAppId && appRoots.get(ownerAppId))
    || directory;
  const implementationPaths = flattenImplementationPaths(manifest.implementation);
  const checkedPaths = implementationPaths.map(({ role, path: item }) => {
    // Package references are either workspace npm names or repository paths;
    // frontend/backend paths are relative to the declared implementation host.
    const target = role === 'packages'
      ? (packageRoots.get(item) || (item.startsWith('packages/') ? path.resolve(root, item) : null))
      : path.resolve(implementationRoot, item);
    return { path: item, exists: checkPaths ? Boolean(target && fs.existsSync(target)) : null };
  });
  const missingImplementationPaths = checkedPaths.filter((item) => item.exists === false).map((item) => item.path);

  return {
    id: manifest.id || manifest.product?.slug || path.basename(directory),
    name: manifest.name || packageJson?.name || path.basename(directory),
    kind: packageKind(manifest),
    role: manifest.role || null,
    sourceDirectory: relative(root, directory),
    manifestPath: relative(root, file),
    packageName: packageJson?.name || manifest.package || (manifest.name?.startsWith('@') ? manifest.name : null),
    version: packageJson?.version || manifest.version || null,
    ownerAppId,
    declaredRuntimeHostAppId: declaredHost,
    runtimeHostAppId: effectiveHost,
    runtimeHostBasis: declaredHost ? 'distribution.owner_host' : ownerAppId ? 'owner_app_id/source ownership' : null,
    installable: manifest.installable ?? manifest.install?.supported ?? null,
    status: manifest.status || manifest.distribution?.kind || null,
    entrypoint: routeEntrypoint(manifest),
    implementationRoot: relative(root, implementationRoot),
    implementationPathCount: implementationPaths.length,
    implementationPathsVerified: checkPaths,
    missingImplementationPaths,
    manifest,
  };
}

function topLevelSourceRoots(root, appRows, appPackageRows) {
  const appByDirectory = new Map(appRows.map((row) => [row.sourceDirectory, row]));
  const packageByDirectory = new Map(appPackageRows.map((row) => [row.sourceDirectory, row]));
  const appsRoot = path.join(root, 'apps');
  if (!fs.existsSync(appsRoot)) return [];
  return fs.readdirSync(appsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !IGNORED_DIRECTORIES.has(entry.name))
    .map((entry) => {
      const sourceDirectory = 'apps/' + entry.name;
      const app = appByDirectory.get(sourceDirectory);
      const packageRecord = packageByDirectory.get(sourceDirectory);
      return {
        directory: sourceDirectory,
        classification: app ? 'application' : packageRecord ? packageRecord.kind : 'source-only',
        identity: app?.id || packageRecord?.id || null,
        name: app?.name || packageRecord?.name || null,
      };
    })
    .sort((a, b) => a.directory.localeCompare(b.directory));
}

// A native build definition or hosted origin is a delivery surface, not a second APP identity.
export function buildDeliveryInventory(root, apps, { installed = false, platform = process.platform, find = findDesktopApp, exec = execFileSync } = {}) {
  const appById = new Map(apps.map(app => [app.id, app]));
  const folder = path.join(root, 'packages/agentsam-desktop-shell/manifests');
  const nativeApplications = [];
  const hostedApplications = [];
  const warnings = [];
  const seen = new Set();
  if (fs.existsSync(folder)) {
    for (const name of fs.readdirSync(folder).sort()) {
      if (name === 'schema.json' || !name.endsWith('.json')) continue;
      const file = path.join(folder, name);
      const manifest = readJson(file);
      if (!manifest.app_id || !manifest.bundle_identifier || !manifest.app_name) {
        warnings.push('Invalid native build definition: ' + relative(root, file));
        continue;
      }
      if (seen.has(manifest.bundle_identifier)) {
        warnings.push('Duplicate native bundle identifier: ' + manifest.bundle_identifier);
        continue;
      }
      seen.add(manifest.bundle_identifier);
      const app = appById.get(manifest.app_id);
      if (!app) warnings.push('Native build ' + name + ' references unknown APP ' + manifest.app_id + '.');
      for (const id of manifest.included_apps || []) {
        if (!appById.has(id)) warnings.push('Native build ' + name + ' includes unknown APP ' + id + '.');
      }
      const row = {
        id: manifest.bundle_identifier, appId: manifest.app_id, name: manifest.app_name,
        kind: 'native-application', declaredVersion: manifest.version || null,
        applicationVersion: app?.manifest?.version || null,
        manifestPath: relative(root, file),
        targets: manifest.platform_profiles?.desktop?.targets || [],
        includedApps: manifest.included_apps || [],
        includedModules: (manifest.included_modules || []).map(item => ({ id: item.id, ownerAppId: item.owner_app_id || null, manifestPath: item.manifest || null })),
        sidecars: (manifest.native?.sidecars || []).map(item => ({ id: item.id, role: item.role || 'native-sidecar', requiredOn: item.required_on || [], fallback: item.fallback || null })),
        backgroundServices: (manifest.native?.background_services || []).map(item => ({ id: item.id, label: item.label, mechanism: item.mechanism, sidecar: item.sidecar, platforms: item.platforms })),
        installation: { status: 'not-probed', path: null, version: null, reason: 'Use --installed for a local macOS bundle probe.' },
        release: { status: 'not-verified' },
      };
      if (installed) {
        if (platform !== 'darwin') {
          row.installation.reason = 'Native installation probing is currently supported on macOS only.';
        } else {
          const candidate = find({ platform, bundleId: row.id, appNames: row.appId === 'local-studio' ? ['AgentSam.app', 'AgentSam Local Studio.app'] : [row.name + '.app'] });
          row.installation = { status: 'not-found', path: null, version: null, reason: 'No matching bundle found in standard locations or Spotlight; other installations may exist.' };
          if (candidate) {
            try {
              const plist = JSON.parse(String(exec('plutil', ['-convert', 'json', '-o', '-', path.join(candidate, 'Contents/Info.plist')], { encoding: 'utf8', timeout: 3000 })));
              if (plist.CFBundleIdentifier !== row.id) throw new Error('bundle_identifier_mismatch');
              row.installation = { status: 'observed', path: candidate, version: plist.CFBundleShortVersionString || null, build: plist.CFBundleVersion || null, reason: 'Bundle identity read from Info.plist; execution and signature not verified.' };
            } catch {
              row.installation = { status: 'unverified', path: candidate, version: null, reason: 'Bundle metadata could not be read or identifier did not match.' };
            }
          }
        }
      }
      nativeApplications.push(row);
    }
  }
  for (const app of apps) {
    for (const host of app.manifest?.hosts || []) {
      if (!host.host_id || !host.origin) continue;
      // Never disclose URL credentials or query fragments from a manifest.
      let origin;
      try { origin = new URL(host.origin).origin; } catch { continue; }
      if (origin === 'null') continue;
      hostedApplications.push({ id: host.host_id, appId: app.id, name: app.name, kind: 'hosted-application', origin, role: host.role || null, status: 'declared', deployment: { status: 'not-verified' } });
    }
  }
  return { nativeApplications, hostedApplications, warnings };
}

function wranglerInventory(root) {
  const resources = [];
  const problems = [];
  function scan(directory) {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory() && !IGNORED_DIRECTORIES.has(entry.name)) scan(file);
      else if (entry.isFile() && /^wrangler(?:\.[\w-]+)?\.jsonc?$/.test(entry.name)) {
        const source = relative(root, file);
        try { resources.push(...parseWranglerJsoncBindings(fs.readFileSync(file, 'utf8'), source)); }
        catch { problems.push('Could not parse declared storage bindings in ' + source + '.'); }
      }
    }
  }
  scan(path.join(root, 'apps'));
  return { resources, problems };
}

function workspaceMetadata(root, rootPackage, representedDirectories) {
  const rows = [];
  const paths = Array.isArray(rootPackage?.workspaces) ? rootPackage.workspaces : (rootPackage?.workspaces?.packages || []);
  for (const dir of paths) {
    if (typeof dir !== 'string' || dir.includes('*') || representedDirectories.has(dir)) continue;
    const resolved = path.resolve(root, dir);
    if (!resolved.startsWith(root + path.sep)) continue;
    const pkg = readPackage(resolved);
    rows.push({ sourceDirectory: dir, packageName: pkg?.name || null, version: pkg?.version || null,
      kind: dir.startsWith('examples/') && pkg?.private === true ? 'example' : 'unclassified',
      status: pkg ? 'package-json-only' : 'source-not-present', reason: 'No application or package manifest available for this workspace in the inspected source.' });
  }
  return rows.sort((a, b) => a.sourceDirectory.localeCompare(b.sourceDirectory));
}

export function buildAppInventory(root, options = {}) {
  const sourceRoot = path.resolve(root);
  const apps = listAppManifests(sourceRoot).map((app) => appRow(sourceRoot, app));
  const appRoots = new Map(apps.map((app) => [app.id, path.resolve(sourceRoot, app.sourceDirectory)]));

  const appPackageFiles = walkManifestFiles(path.join(sourceRoot, 'apps'), 'agentsam.package.json');
  const sdkPackageFiles = walkManifestFiles(path.join(sourceRoot, 'packages'), 'agentsam.package.json');
  const checkPaths = fs.existsSync(path.join(sourceRoot, '.git'));
  const rootPackage = readPackage(sourceRoot);
  const packageRoots = new Map();
  for (const file of [...appPackageFiles, ...sdkPackageFiles]) {
    const dir = path.dirname(file);
    const declaration = readJson(file);
    const pkg = readPackage(dir);
    const name = pkg?.name || declaration.package || declaration.name;
    if (typeof name === 'string') packageRoots.set(name, dir);
  }
  const appPackages = appPackageFiles.map((file) => packageManifestRow(sourceRoot, file, appRoots, packageRoots, checkPaths));
  const modules = appPackages.filter((item) => item.kind === 'module');
  const providers = appPackages.filter((item) => item.kind === 'provider');
  const supportingPackages = appPackages.filter((item) => !['module', 'provider'].includes(item.kind));

  const sdkPackages = sdkPackageFiles.map((file) => packageManifestRow(sourceRoot, file, appRoots, packageRoots, checkPaths));
  const delivery = buildDeliveryInventory(sourceRoot, apps, options);
  const bindings = wranglerInventory(sourceRoot);
  const workspaceRows = workspaceMetadata(sourceRoot, rootPackage, new Set([...apps, ...appPackages, ...sdkPackages].map(row => row.sourceDirectory)));
  const workspaceCandidates = workspaceRows.filter(row => row.kind === 'unclassified');
  const examples = workspaceRows.filter(row => row.kind === 'example');
  const skills = [...walkManifestFiles(path.join(sourceRoot, 'skills'), 'agentsam.skill.json'), ...walkManifestFiles(path.join(sourceRoot, 'packages'), 'agentsam.skill.json')]
    .map(file => { const item = readJson(file); return { id: item.id || path.basename(path.dirname(file)), name: item.name || null, kind: 'skill', manifestPath: relative(sourceRoot, file) }; });
  const sdk = rootPackage ? { id: rootPackage.name, name: rootPackage.name, version: rootPackage.version || null, kind: 'sdk-cli', manifestPath: 'package.json' } : null;
  const packageKinds = Object.fromEntries(Object.entries(Object.groupBy([...appPackages, ...sdkPackages], row => row.kind)).sort(([a], [b]) => a.localeCompare(b)).map(([kind, rows]) => [kind, rows.length]));

  const coproPackages = sdkPackages.filter((item) => path.basename(item.sourceDirectory).startsWith('copro-'));
  const implementationFamilies = {
    copro: coproPackages,
    iamscene: sdkPackages.filter((item) => path.basename(item.sourceDirectory) === 'iamscene'),
    databaseEditor: sdkPackages.filter((item) => path.basename(item.sourceDirectory) === 'agentsam-database-editor'),
    workbench: sdkPackages.filter((item) => path.basename(item.sourceDirectory) === 'agentsam-workbench'),
  };

  const warnings = [...delivery.warnings, ...bindings.problems];
  for (const app of apps) {
    if (app.directoryIdMatch === 'mismatch') {
      warnings.push('App ' + app.id + ' source directory ' + app.sourceDirectory + ' differs from its ID without directory_id_exception.');
    }
    if (app.package.nameMatch === false) {
      warnings.push('App ' + app.id + ' manifest package ' + app.package.manifestName + ' differs from package.json name ' + app.package.npmName + '.');
    }
    if (app.package.versionMatch === false) {
      warnings.push('App ' + app.id + ' manifest version ' + app.package.manifestVersion + ' differs from package.json version ' + app.package.npmVersion + '.');
    }
  }
  const knownAppIds = new Set(apps.map((item) => item.id));
  for (const item of [...modules, ...providers]) {
    if (item.ownerAppId && !knownAppIds.has(item.ownerAppId)) {
      warnings.push(item.id + ' references unknown owner_app_id ' + item.ownerAppId + '.');
    }
    if (item.declaredRuntimeHostAppId && !knownAppIds.has(item.declaredRuntimeHostAppId)) {
      warnings.push(item.id + ' references unknown distribution.owner_host ' + item.declaredRuntimeHostAppId + '.');
    }
    if (item.missingImplementationPaths.length) {
      warnings.push(item.id + ' has implementation paths that do not resolve from ' + item.implementationRoot + '.');
    }
  }

  return {
    source: checkPaths ? 'checkout manifests and package.json files; no npm registry or production database lookup' : 'available manifest files; checkout completeness and implementation paths not verified',
    scope: checkPaths ? 'checkout' : 'manifest-only-or-unverified',
    sdk,
    packageKinds,
    counts: {
      applications: apps.length,
      nativeApplications: delivery.nativeApplications.length,
      hostedApplications: delivery.hostedApplications.length,
      declaredStorageBindings: bindings.resources.length,
      skills: skills.length,
      unclassifiedWorkspaces: workspaceCandidates.length,
      examples: examples.length,
      modules: modules.length,
      providers: providers.length,
      appScopedSupportingPackages: supportingPackages.length,
      sdkPackages: sdkPackages.length,
      topLevelAppDirectories: topLevelSourceRoots(sourceRoot, apps, appPackages).length,
    },
    applications: apps,
    nativeApplications: delivery.nativeApplications,
    hostedApplications: delivery.hostedApplications,
    infrastructureResources: bindings.resources,
    skills,
    unclassifiedWorkspaces: workspaceCandidates,
    examples,
    modules,
    providers,
    appScopedSupportingPackages: supportingPackages,
    sdkPackages,
    implementationFamilies,
    topLevelSourceRoots: topLevelSourceRoots(sourceRoot, apps, appPackages),
    warnings,
  };
}

function compact(value, width) {
  const text = value == null || value === '' ? '—' : String(value);
  return text.length > width ? text.slice(0, Math.max(0, width - 1)) + '…' : text;
}

export function formatAppInventory(inventory, options = {}) {
  const lines = [];
  lines.push('');
  lines.push('AgentSam source inventory · ' + inventory.scope);
  lines.push('  Native builds: ' + inventory.counts.nativeApplications + ' · hosted origins: ' + inventory.counts.hostedApplications
    + ' · storage bindings: ' + inventory.counts.declaredStorageBindings + ' · skills: ' + inventory.counts.skills);
  lines.push('  Applications: ' + inventory.counts.applications
    + ' · modules: ' + inventory.counts.modules
    + ' · providers: ' + inventory.counts.providers
    + ' · app-scoped packages: ' + inventory.counts.appScopedSupportingPackages
    + ' · SDK packages: ' + inventory.counts.sdkPackages);
  lines.push('');
  lines.push('APPLICATION IDENTITIES (agentsam.app.json)');
  for (const app of inventory.applications) {
    lines.push('  ' + app.id.padEnd(24)
      + compact(app.sourceDirectory, 34).padEnd(35)
      + compact(app.package.npmName, 43).padEnd(44)
      + compact(app.entrypoint, 23).padEnd(24)
      + app.installDeclaration
      + ' · ' + (app.releaseStatus || app.distributionKind || 'release status not declared'));
  }
  lines.push('');
  lines.push('DELIVERY SURFACES (declared, not release/health evidence)');
  for (const item of inventory.nativeApplications) {
    lines.push('  ' + item.name + ' · ' + item.kind + ' · app=' + item.appId + ' · bundle=' + item.id
      + ' · build=' + (item.declaredVersion || 'unknown') + ' · installed=' + item.installation.status
      + (item.installation.version ? ' @ ' + item.installation.version : ''));
    if (item.installation.path) lines.push('    ' + item.installation.path);
    if (options.bundles) {
      lines.push('    Manifest: ' + item.manifestPath);
      lines.push('    Included apps: ' + (item.includedApps.join(', ') || 'none declared'));
      for (const mod of item.includedModules) lines.push('    Module: ' + mod.id + ' · owner=' + (mod.ownerAppId || 'unknown'));
      for (const sidecar of item.sidecars) lines.push('    ' + sidecar.role + ': ' + sidecar.id + ' · required on ' + (sidecar.requiredOn.join(', ') || 'none (optional)'));
      for (const service of item.backgroundServices) lines.push('    Background service: ' + service.label + ' → ' + service.sidecar);
    }
  }
  for (const item of inventory.hostedApplications) lines.push('  ' + item.name + ' · ' + item.kind + ' · ' + item.origin + ' · deployment not verified');
  lines.push('');
  lines.push('EMBEDDED MODULES (agentsam.package.json)');
  for (const item of inventory.modules) {
    lines.push('  ' + item.id.padEnd(20)
      + compact(item.sourceDirectory, 48).padEnd(49)
      + 'owner=' + (item.ownerAppId || '—')
      + ' · host=' + (item.runtimeHostAppId || '—') + (item.declaredRuntimeHostAppId ? '' : ' (source ownership only)')
      + ' · installable=' + (item.installable === null ? 'not declared' : String(item.installable))
      + ' · ' + (item.status || 'status not declared'));
  }
  lines.push('');
  lines.push('PROVIDER INTEGRATIONS');
  for (const item of inventory.providers) {
    lines.push('  ' + item.id.padEnd(20)
      + compact(item.sourceDirectory, 48).padEnd(49)
      + 'owner=' + (item.ownerAppId || '—')
      + ' · installable=' + (item.installable === null ? 'not declared' : String(item.installable)));
  }
  lines.push('');
  lines.push('APP-SCOPED RUNTIMES, SERVICES AND PACKAGES');
  for (const item of inventory.appScopedSupportingPackages) {
    lines.push('  ' + item.id.padEnd(26) + item.kind.padEnd(19) + item.sourceDirectory);
  }
  if (inventory.sdk) lines.push('  ' + inventory.sdk.name + ' · ' + inventory.sdk.kind + ' · ' + inventory.sdk.version);
  for (const item of inventory.sdkPackages.filter(item => ['plugin', 'provider-connector', 'engine', 'contracts-package', 'runtime-contract'].includes(item.kind))) {
    lines.push('  ' + item.id.padEnd(34) + item.kind);
  }
  lines.push('');
  lines.push('DECLARED INFRASTRUCTURE STORAGE BINDINGS');
  for (const item of inventory.infrastructureResources) {
    lines.push('  ' + item.driver.padEnd(20) + item.binding.padEnd(28) + (item.name || 'unnamed') + ' · ' + item.source + ' · ' + (item.environment || 'default'));
  }
  if (!inventory.infrastructureResources.length) lines.push('  No storage declarations discovered in available Wrangler config files; not a provider inventory.');
  lines.push('');
  lines.push('IMPLEMENTATION PACKAGE FAMILIES');
  lines.push('  CoPro (' + inventory.implementationFamilies.copro.length + '): '
    + inventory.implementationFamilies.copro.map((item) => path.basename(item.sourceDirectory)).join(', '));
  lines.push('  SamScene engine: '
    + (inventory.implementationFamilies.iamscene[0]?.sourceDirectory || 'no package manifest found'));
  lines.push('  Database Editor capability: '
    + (inventory.implementationFamilies.databaseEditor[0]?.sourceDirectory || 'no package manifest found'));
  lines.push('  Workbench: '
    + (inventory.implementationFamilies.workbench[0]?.sourceDirectory || 'no package manifest found'));
  lines.push('');
  lines.push('TOP-LEVEL apps/ SOURCE DIRECTORIES');
  for (const item of inventory.topLevelSourceRoots) {
    lines.push('  ' + item.directory.padEnd(38) + item.classification
      + (item.identity ? ' · ' + item.identity : ''));
  }
  if (options.allPackages) {
    lines.push('');
    lines.push('ALL PACKAGE-OWNED SDK MANIFESTS');
    for (const item of inventory.sdkPackages) {
      lines.push('  ' + item.id.padEnd(34) + compact(item.sourceDirectory, 52).padEnd(53)
        + compact(item.packageName, 48) + ' · ' + item.kind + ' · ' + (item.version || 'version not declared'));
    }
  }
  if (inventory.examples.length) {
    lines.push('');
    lines.push('EXAMPLE WORKSPACES (not products)');
    for (const item of inventory.examples) lines.push('  ' + item.sourceDirectory + ' · ' + item.packageName);
  }
  if (inventory.unclassifiedWorkspaces.length) {
    lines.push('');
    lines.push('WORKSPACES WITHOUT A DISCOVERED MANIFEST');
    for (const item of inventory.unclassifiedWorkspaces) lines.push('  ' + item.sourceDirectory + ' · ' + item.status);
  }
  if (inventory.warnings.length) {
    lines.push('');
    lines.push('REVIEW FLAGS');
    for (const warning of inventory.warnings) lines.push('  ! ' + warning);
  }
  lines.push('');
  lines.push('Note: app manifests establish source identities, not proof of installability, npm publication, deployment, or runtime health.');
  lines.push('Use --json for machine-readable inventory; --packages for SDK packages; --bundles for bundle composition; --installed for local bundle observations.');
  lines.push('');
  return lines.join('\n');
}
