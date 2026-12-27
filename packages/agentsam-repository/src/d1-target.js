/**
 * Which D1 database does *this project* use? Explicit arguments win, then the
 * project's own Wrangler config. There is deliberately no built-in default.
 */
import fs from 'node:fs';
import path from 'node:path';

const CONFIG_NAMES = ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml'];

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function parseJsonc(source) {
  const bare = source.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, text) => text || '');
  return JSON.parse(bare.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, text) => text || ''));
}

function databasesIn(file) {
  const source = readText(file);
  if (source === null) return [];
  if (file.endsWith('.toml')) {
    return source.split(/^\s*\[\[d1_databases\]\]\s*$/m).slice(1).map((block) => {
      const body = block.split(/^\s*\[/m)[0];
      const value = (key) => body.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']*)["']`, 'm'))?.[1];
      return { binding: value('binding'), database_name: value('database_name') };
    });
  }
  try { return parseJsonc(source).d1_databases || []; } catch { return []; }
}

function configuredPath(cwd) {
  const source = readText(path.join(cwd, '.agentsam', 'config.json'));
  try { return source ? JSON.parse(source)?.deployment?.cloudflare?.config || null : null; } catch { return null; }
}

export function resolveD1Target({ cwd = process.cwd(), databaseName = null, wranglerConfig = null } = {}) {
  const root = path.resolve(cwd);
  const relative = wranglerConfig
    || configuredPath(root)
    || CONFIG_NAMES.find((name) => fs.existsSync(path.join(root, name)));
  const configPath = relative ? path.resolve(root, relative) : null;
  let name = databaseName;
  if (!name && configPath) {
    const rows = databasesIn(configPath).filter((row) => row?.database_name);
    name = (rows.find((row) => row.binding === 'DB') || (rows.length === 1 ? rows[0] : null))?.database_name || null;
  }
  if (!name) {
    const error = new Error(
      'd1_database_not_configured: declare a d1_databases binding in this project\'s wrangler config, or pass databaseName',
    );
    error.code = 'd1_database_not_configured';
    throw error;
  }
  return { databaseName: name, configPath: configPath && fs.existsSync(configPath) ? configPath : null };
}
