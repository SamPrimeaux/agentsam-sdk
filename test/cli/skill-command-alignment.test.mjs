import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Mechanical skill↔CLI alignment guard. Every `agentsam <command>` a skill
 * names must resolve in the CLI command catalog / dispatch, and every CAD
 * subcommand named in the cad/arch-bim skills must exist in the Node CAD
 * dispatch or the Python package. Skill text describing yesterday's CLI
 * fails here instead of on a user's machine.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

function skillFiles() {
  const files = [];
  for (const dir of fs.readdirSync(path.join(root, 'skills'))) {
    const skill = path.join(root, 'skills', dir, 'SKILL.md');
    if (fs.existsSync(skill)) files.push(skill);
    const refs = path.join(root, 'skills', dir, 'references');
    if (fs.existsSync(refs)) {
      for (const name of fs.readdirSync(refs)) {
        if (name.endsWith('.md')) files.push(path.join(refs, name));
      }
    }
  }
  return files;
}

test('every agentsam top-level command named in any skill resolves in the CLI', () => {
  const catalog = read('src/cli/command-catalog.js');
  const cli = read('src/cli.js');
  const known = new Set([
    ...[...catalog.matchAll(/id: '([a-z0-9-]+)'/g)].map(m => m[1]),
    ...[...catalog.matchAll(/aliases: \[([^\]]*)\]/g)]
      .flatMap(m => [...m[1].matchAll(/'([a-z0-9-]+)'/g)].map(x => x[1])),
    ...[...cli.matchAll(/command === '([a-z0-9-]+)'/g)].map(m => m[1]),
  ]);
  const missing = [];
  for (const file of skillFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/`agentsam ([a-z][a-z0-9-]*)/g)) {
      const command = match[1];
      // Explicit negations ("There is no `agentsam invoke` verb") are truth, not drift.
      const before = text.slice(Math.max(0, match.index - 40), match.index);
      if (/no\s+$/.test(before) || before.includes('no `')) continue;
      if (!known.has(command)) missing.push(`${path.relative(root, file)}: agentsam ${command}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('cad/arch-bim skill subcommands exist in Node CAD dispatch or Python package', () => {
  const cadCommand = read('src/commands/cad.js');
  const projectCli = read('src/lib/cad/project-cli.js');
  const ifcCli = read('src/lib/cad/ifc-cli.js');
  const pythonCli = read('python/agentsam_sdk/cli.py');
  const nodeCad = new Set([
    ...[...cadCommand.matchAll(/argv\[0\] === '([a-z-]+)'/g)].map(m => m[1]),
    'blender',
  ]);
  const blenderActions = new Set(['status', 'inspect', 'build', 'render-preview', 'export']);
  const ifcActions = new Set(
    [...ifcCli.matchAll(/agentsam cad ifc ([a-z]+)/g)].map(m => m[1]));
  const projectActions = new Set([
    ...[...projectCli.matchAll(/^\s+(\w+): 'design_/gm)].map(m => m[1]),
    'tools', 'workflows', 'workflow', 'invoke',
  ]);
  const pythonCad = new Set(
    [...pythonCli.matchAll(/cad_sub\.add_parser\("([a-z-]+)"/g)].map(m => m[1]));

  const files = skillFiles().filter(f =>
    f.includes('skills/agentsam-cad/') || f.includes('skills/agentsam-arch-bim/'));
  const missing = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/agentsam cad ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/g)) {
      const [, sub, action] = match;
      const before = text.slice(Math.max(0, match.index - 40), match.index);
      if (/no (separate )?`?$/.test(before)) continue;
      if (!nodeCad.has(sub)) { missing.push(`${path.relative(root, file)}: agentsam cad ${sub}`); continue; }
      if (sub === 'blender' && action && !blenderActions.has(action))
        missing.push(`${path.relative(root, file)}: agentsam cad blender ${action}`);
      if (sub === 'ifc' && action && !ifcActions.has(action))
        missing.push(`${path.relative(root, file)}: agentsam cad ifc ${action}`);
      if (sub === 'project' && action && !projectActions.has(action))
        missing.push(`${path.relative(root, file)}: agentsam cad project ${action}`);
    }
    for (const match of text.matchAll(/agentsam py cad ([a-z][a-z-]*)/g)) {
      if (!pythonCad.has(match[1]))
        missing.push(`${path.relative(root, file)}: agentsam py cad ${match[1]}`);
    }
    for (const match of text.matchAll(/python -m agentsam_sdk\.cli cad ([a-z][a-z-]*)/g)) {
      if (!pythonCad.has(match[1]))
        missing.push(`${path.relative(root, file)}: python -m agentsam_sdk.cli cad ${match[1]}`);
    }
  }
  assert.deepEqual(missing, []);
});
