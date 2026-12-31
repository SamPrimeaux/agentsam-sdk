/** Explicit update preview and verified installation-scoped apply. */
import { BINARY_UPDATE_HINT, PACKAGE_NAME, applyGlobalUpdate, compareVersions, detectInstall, fetchLatest, releaseNotesUrl } from '../cli/update-check.js';
import pkg from '../../package.json' with { type: 'json' };

const FLAGS = new Set(['--apply', '-y', '--yes', '--json', '--dry-run', '--help', '-h', '--no-color', '--non-interactive', '--quiet', '-q', '--verbose', '--debug']);
const GUIDANCE = {
  binary: BINARY_UPDATE_HINT,
  source: 'Update the source checkout and dependencies; this command will not modify a global npm installation.',
  'npm-local': 'Update AgentSam in the owning project or rerun npx; this command will not modify a global npm installation.',
  'npm-global': 'Apply to this verified global npm installation with agentsam update --apply.',
};

export async function runUpdate(argv = [], options = {}) {
  const write = options.write || ((s) => process.stdout.write(s));
  const env = options.env || process.env;
  const json = argv.includes('--json');
  const apply = argv.some(arg => ['--apply', '-y', '--yes'].includes(arg));
  const dryRun = argv.includes('--dry-run');
  const install = options.install || detectInstall();
  const current = pkg.version;
  const payload = {
    schema_version: 'agentsam-update-v1',
    current: { sdk: current, package: PACKAGE_NAME },
    available: { sdk: null },
    installation: install,
    changes: [],
    // Preview has not inspected release notes or verified migrations.
    breaking_changes: [], migration: [], native_notes: [],
    installer_note: 'npm updates the CLI/SDK package only. Update AgentSam.app and its bundled runtimes through the compatible desktop release.',
    applied: false,
  };
  function finish(status, message, exit = 0) {
    Object.assign(payload, { ok: exit === 0, status, message });
    if (json) write(JSON.stringify(payload, null, 2) + '\n');
    else {
      write('\n  AgentSam update\n\n');
      write('  CLI / SDK: ' + current + (payload.available.sdk ? ' → ' + payload.available.sdk : '') + '\n');
      write('  Installation: ' + install + '\n\n  ' + message + '\n');
      if (payload.release_notes) write('  Release notes: ' + payload.release_notes + '\n');
      write('  ' + payload.installer_note + '\n\n');
    }
    return exit;
  }
  if (argv.some(arg => !FLAGS.has(arg))) return finish('invalid_options', 'Usage: agentsam update [--apply | --dry-run] [--json]', 2);
  if (apply && dryRun) return finish('invalid_options', '--dry-run and --apply cannot be combined.', 2);
  if (argv.includes('--help') || argv.includes('-h')) return finish('help', 'Usage: agentsam update [--apply | --dry-run] [--json]. Preview is the default.');
  const available = await fetchLatest({ fetchImpl: options.fetchImpl });
  payload.available.sdk = available;
  if (!available) return finish('registry_unavailable', 'Could not verify the latest npm release. Check registry connectivity and retry.', 1);
  const comparison = compareVersions(available, current);
  if (comparison <= 0) return finish(comparison === 0 ? 'current' : 'ahead_of_registry', comparison === 0 ? 'Already on the latest published SDK.' : 'Installed version is newer than the registry release; no downgrade will be attempted.');
  payload.release_notes = releaseNotesUrl(available);
  payload.changes.push({ component: 'AgentSam CLI / SDK', from: current, to: available });
  if (!apply) return finish('available', 'Update available. Review release notes. ' + GUIDANCE[install]);
  if (install !== 'npm-global') return finish('apply_unsupported', GUIDANCE[install], 1);
  const result = await (options.applyGlobalUpdate || applyGlobalUpdate)(available, { env, current });
  if (!result.ok) return finish(result.status, 'Update could not be verified. Check npm installation and registry, then run agentsam update again.', 1);
  payload.applied = true;
  payload.installed_version = result.installedVersion;
  return finish('applied', 'Update verified. Restart the CLI to use version ' + result.installedVersion + '.');
}
