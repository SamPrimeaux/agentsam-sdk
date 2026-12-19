import fs from 'node:fs';
import path from 'node:path';

/**
 * Host manifests for one plugin.
 *
 * Claude Code, Codex and AgentSam are peer coding-agent hosts. Each reads its
 * own manifest from a dot-folder holding only plugin.json, with every other
 * plugin file at the plugin root. The portable root plugin.json is the single
 * source; the three host manifests are generated from it and never hand-edited.
 */
export const PLUGIN_HOST_DIRS = Object.freeze({
  claude: '.claude-plugin',
  codex: '.codex-plugin',
  agentsam: '.agentsam-plugin',
});

function readJson(filename) { return JSON.parse(fs.readFileSync(filename, 'utf8')); }
function exists(root, relative) { return fs.existsSync(path.join(root, relative)); }
function pick(source, keys) {
  const output = {};
  for (const key of keys) if (source[key] !== undefined) output[key] = source[key];
  return output;
}

const IDENTITY = ['name', 'version', 'description', 'author', 'keywords', 'homepage', 'repository', 'license'];

export function readPluginSource(root) {
  const filename = path.join(path.resolve(root), 'plugin.json');
  if (!fs.existsSync(filename)) throw new Error(`plugin_source_missing:${filename}`);
  const source = readJson(filename);
  if (!source?.name || !source?.version) throw new Error('plugin_source_requires_name_and_version');
  return source;
}

/** Build the three host manifests from the portable source. Pure; writes nothing. */
export function buildHostManifests(root) {
  const base = path.resolve(root);
  const source = readPluginSource(base);
  const iface = source.extensions?.['com.openai']?.interface;
  const skills = exists(base, 'skills') ? './skills' : undefined;

  const claude = pick(source, IDENTITY);

  const codex = {
    ...(iface ? { interface: iface } : {}),
    ...pick(source, ['name', 'version', 'description', 'author', 'keywords']),
    ...(skills ? { skills } : {}),
  };

  const agentsam = {
    ...pick(source, IDENTITY),
    ...(skills ? { skills } : {}),
    ...(exists(base, 'mcp.json') ? { mcpServers: './mcp.json' } : {}),
    ...(exists(base, 'hooks/hooks.json') ? { hooks: './hooks/hooks.json' } : {}),
    ...(exists(base, 'agentsam.product.json') ? { product: './agentsam.product.json' } : {}),
    ...(iface ? { interface: iface } : {}),
  };

  return { claude, codex, agentsam };
}

function render(value) { return `${JSON.stringify(value, null, 2)}\n`; }

/**
 * Write (or, with check, verify) the host manifests. Returns one row per host:
 * `created`, `updated`, `unchanged` or, in check mode, `missing` / `drift`.
 */
export function syncHostManifests(root, options = {}) {
  const base = path.resolve(root);
  const manifests = buildHostManifests(base);
  const rows = [];
  for (const [host, directory] of Object.entries(PLUGIN_HOST_DIRS)) {
    const target = path.join(base, directory, 'plugin.json');
    const expected = render(manifests[host]);
    const present = fs.existsSync(target);
    const current = present ? fs.readFileSync(target, 'utf8') : null;
    if (current === expected) { rows.push({ host, file: path.join(directory, 'plugin.json'), status: 'unchanged' }); continue; }
    if (options.check) { rows.push({ host, file: path.join(directory, 'plugin.json'), status: present ? 'drift' : 'missing' }); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, expected);
    rows.push({ host, file: path.join(directory, 'plugin.json'), status: present ? 'updated' : 'created' });
  }
  return Object.freeze({ root: base, check: Boolean(options.check), ok: rows.every((row) => ['unchanged', 'created', 'updated'].includes(row.status)), hosts: rows });
}
