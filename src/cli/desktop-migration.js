/**
 * Metadata-only macOS bundle-identity cutover preflight.
 *
 * Except for the bounded continuity receipt, this module must never open, copy, move, delete, or enumerate the contents of
 * identity databases, OS credential stores, browser profiles, or WebKit data.
 * Only the immediate Application Support root is listed to classify known
 * app-owned paths. Unknown entry names are never disclosed. The old app remains usable
 * while an explicit migration is unresolved.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectDesktopContinuity, CURRENT_BUNDLE_ID, LEGACY_BUNDLE_ID } from './desktop-continuity.js';

const DATA_ROOT = ['Library', 'Application Support'];
const WEBKIT_ROOT = ['Library', 'WebKit'];
const PREFS_ROOT = ['Library', 'Preferences'];
const APP_DATA_ENTRIES = new Set([
  '.agentsam', 'cad', 'browser', 'identity.sqlite', 'identity.sqlite-wal',
  'identity.sqlite-shm', 'handoffs',
]);
const DURABLE = new Set(['present']);
const UNSAFE = new Set(['unreadable', 'unexpected_type', 'symlink']);

/** Inspect path components without following symlinks or opening files. */
function probePath(home, segments, kind, fsImpl, { appData = false } = {}) {
  let location = home;
  for (const [index, segment] of segments.entries()) {
    location = path.join(location, segment);
    let stat;
    try {
      stat = fsImpl.lstatSync(location);
    } catch (error) {
      return { state: error.code === 'ENOENT' ? 'missing' : 'unreadable' };
    }
    if (stat.isSymbolicLink()) return { state: 'symlink' };
    const final = index === segments.length - 1;
    const expected = final ? kind : 'directory';
    if (expected === 'directory' ? !stat.isDirectory() : !stat.isFile()) {
      return { state: 'unexpected_type' };
    }
    if (!final) continue;
    if (kind === 'file' || !appData) return { state: 'present' };
    // Do not inspect any child contents. Only Application Support's immediate
    // names are classified against known native consumers.
    let entries;
    try {
      entries = fsImpl.readdirSync(location, { withFileTypes: true });
    } catch {
      return { state: 'unreadable' };
    }
    if (entries.length === 1 && entries[0].name === 'handoffs' && entries[0].isDirectory()) {
      return { state: 'handoffs_only', unknownEntryCount: 0 };
    }
    return {
      state: entries.length ? 'present' : 'empty',
      unknownEntryCount: entries.filter(entry => !APP_DATA_ENTRIES.has(entry.name)).length,
    };
  }
  return { state: 'unreadable' };
}

const COMPONENTS = Object.freeze([
  {
    id: 'content_library', path: ['.agentsam', 'content-library'], kind: 'directory',
    owner: 'Native LocalContentHost',
    action: 'Eligible for explicit user-content migration after quiescence, manifest verification and no-overwrite validation.',
  },
  {
    id: 'content_grants', path: ['.agentsam', 'content-grants.json'], kind: 'file',
    owner: 'Native LocalContentHost authorization',
    action: 'Revalidate existing granted roots and user authority; never blindly copy grants.',
  },
  {
    id: 'cad_projects', path: ['cad', 'projects'], kind: 'directory',
    owner: 'Native CAD engine',
    action: 'Eligible for explicit checkpoint-aware project migration after CAD processes stop and destination is conflict-free.',
  },
  {
    id: 'cad_artifacts', path: ['cad', 'artifacts'], kind: 'directory',
    owner: 'Native CAD artifacts',
    action: 'Eligible for explicit user-artifact migration after quiescence and no-overwrite validation.',
  },
  {
    id: 'identity_database', path: ['identity.sqlite'], kind: 'file',
    owner: 'AgentSam Identity local SQLite',
    action: 'Use the identity-owned backup/import procedure with SQLite quiescent; never copy a live database or its credentials.',
  },
  {
    id: 'identity_wal', path: ['identity.sqlite-wal'], kind: 'file',
    owner: 'AgentSam Identity local SQLite',
    action: 'Checkpoint using the identity owner; never copy a live write-ahead log.',
  },
  {
    id: 'identity_shm', path: ['identity.sqlite-shm'], kind: 'file',
    owner: 'AgentSam Identity local SQLite',
    action: 'Quiesce SQLite; never migrate a live shared-memory file.',
  },
  {
    id: 'chrome_profile', path: ['browser', 'chrome-profile'], kind: 'directory',
    owner: 'Dedicated Chrome profile',
    action: 'OS/browser-managed sensitive profile; preserve in place, no raw copy, use supported reauthentication/import.',
  },
  {
    id: 'workspace_handoffs', path: ['handoffs'], kind: 'directory',
    owner: 'Desktop launch protocol',
    action: 'Ephemeral one-time capabilities, excluded from migration; use the selected bundle ID for fresh handoffs.',
  },
]);

/**
 * Caller supplies its existing bundle IDs, not an arbitrary destination.
 * No file contents or credential values are read, and no state is created.
 */
export function inspectDesktopMigration({
  platform = process.platform,
  home = os.homedir(),
  fsImpl = fs,
  currentBundleId,
  legacyBundleId,
} = {}) {
  if (!currentBundleId || !legacyBundleId
    || ![currentBundleId, legacyBundleId].every(id => /^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(id))) {
    throw new TypeError('Desktop migration preflight requires valid bundle identities.');
  }
  const base = {
    schema_version: 'agentsam-desktop-migration-v1',
    platform,
    currentBundleId,
    legacyBundleId,
    readOnly: true,
  };
  if (platform !== 'darwin') {
    return { ...base, status: 'not_applicable', safeToSwitchBundleIdentity: true, stores: [], components: [],
      next: 'No macOS bundle-identity migration is applicable on this platform.' };
  }

  const stores = [
    { id: 'application_support', prefix: DATA_ROOT, kind: 'directory', appData: true,
      action: 'Preserve both trees. Migrate only after classifying app-owned durable state and validating destination conflicts.' },
    { id: 'webkit', prefix: WEBKIT_ROOT, kind: 'directory',
      action: 'OS-managed website data. Do not copy cookie, storage, or credential databases; validate signed app sign-in and supported state import.' },
    { id: 'preferences', prefix: PREFS_ROOT, kind: 'file', suffix: '.plist',
      action: 'OS preferences. Use an application-supported settings migration, not raw plist overwrite.' },
  ].map(store => {
    const inspect = id => probePath(home, [...store.prefix, id + (store.suffix || '')],
      store.kind, fsImpl, { appData: store.appData });
    return { id: store.id, legacy: inspect(legacyBundleId), current: inspect(currentBundleId), action: store.action };
  });

  const components = COMPONENTS.map(component => {
    // Browser and handoff directory names are not enumerated. Their existence
    // is all we need to identify the owner and avoid a raw-state migration.
    const inspect = id => probePath(home, [...DATA_ROOT, id, ...component.path], component.kind, fsImpl,
      { appData: false });
    return { id: component.id, owner: component.owner, legacy: inspect(legacyBundleId),
      current: inspect(currentBundleId), action: component.action };
  });

  const blocked = [...stores, ...components].some(entry =>
    UNSAFE.has(entry.legacy.state) || UNSAFE.has(entry.current.state));
  const legacyPresent = stores.some(entry => DURABLE.has(entry.legacy.state));
  const currentPresent = stores.some(entry => DURABLE.has(entry.current.state));
  const continuity = currentBundleId === CURRENT_BUNDLE_ID && legacyBundleId === LEGACY_BUNDLE_ID
    ? inspectDesktopContinuity({ home, fsImpl }) : { status: 'absent' };
  const status = blocked || continuity.status === 'invalid' ? 'inspection_blocked'
    : continuity.status === 'conflict' ? 'conflict'
      : continuity.status === 'prepared' ? 'migration_prepared'
    : legacyPresent && currentPresent ? 'conflict'
      : legacyPresent ? 'migration_required'
        : currentPresent ? 'current_state_only' : 'clean';
  const safeToSwitchBundleIdentity = status === 'current_state_only' || status === 'clean' || status === 'migration_prepared';

  return {
    ...base, status, safeToSwitchBundleIdentity, stores, components, continuity,
    keychain: {
      state: 'not_probed',
      action: 'Preserve the existing native Keychain service; validate signed-app access with user consent. Never copy, read or recreate credentials in this preflight.',
    },
    processQuiescence: {
      state: 'not_verified',
      requiredBeforeMigration: [
        'Quit both old and new AgentSam desktop processes and their app-owned helpers.',
        'Stop app-owned CAD/identity workers and dedicated Chrome-profile processes; checkpoint SQLite through its owning service.',
        'Drain in-flight workspace handoffs and account/runtime operations; do not stop unrelated persistent user CLI sessions.',
      ],
    },
    next: status === 'migration_prepared'
      ? 'Native continuity is prepared without copying data. Verify signed application compatibility, Keychain/TCC and supported OS sign-in separately before installation.'
      : safeToSwitchBundleIdentity
      ? 'No legacy durable-state conflict observed. Verify signed application and Keychain/TCC continuity separately before release.'
      : 'Keep the existing installation and both data trees intact. If migration is required and conflicts are absent, quit app-owned writers and prepare explicit signed-bundle continuity; see agentsam open --prepare-identity-migration.',
  };
}
