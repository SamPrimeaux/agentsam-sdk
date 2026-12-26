import fs from 'node:fs';
import path from 'node:path';
import { normalizeSkillManifest } from './manifest.js';
import { hashSkillDir } from './content-hash.js';

/**
 * Mechanical skill-catalog alignment.
 *
 * Truth lives in each skill folder: SKILL.md (frontmatter) +
 * agentsam.skill.json (manifest). This generator scans the convention
 * locations, validates, and emits skills/catalog.json — the full offer
 * catalog that ships in the SDK tarball so a stranger's machine can display
 * every offered skill before anything is installed. catalog.json is a
 * generated artifact; hand edits are overwritten and --check fails on drift.
 *
 * Convention locations (direct child directories only):
 *   skills/<id>/                 bundled with @inneranimalmedia/agentsam-sdk
 *   packages/<pkg>/skills/<id>/  owned by that package, fetched from npm
 *   apps/<app>/skills/<id>/      owned by that app's package, fetched from npm
 */

export const SKILL_GROUP_ORDER = ['Core', 'Architecture', 'Game development', 'PrimeTech procedures'];

function groupFor(id, manifest) {
  const domain = manifest?.metadata?.skill_domain;
  if (id.startsWith('agentsam-arch-')) return 'Architecture';
  if (id.startsWith('agentsam-game-')) return 'Game development';
  if (id.startsWith('primetech-')) return 'PrimeTech procedures';
  if (domain) return String(domain).replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return 'Core';
}

/** Minimal YAML-frontmatter reader for the shapes our SKILL.md files use. */
export function parseSkillFrontmatter(markdown) {
  const match = String(markdown).match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const lines = match[1].split('\n');
  const out = { metadata: {} };
  let section = null;
  let foldedKey = null;
  const unquote = (v) => v.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  for (const line of lines) {
    if (foldedKey) {
      if (/^\s{2,}\S/.test(line)) {
        out[foldedKey] = `${out[foldedKey]} ${line.trim()}`.trim();
        continue;
      }
      foldedKey = null;
    }
    const top = line.match(/^([a-z][a-z0-9-]*):\s*(.*)$/);
    if (top) {
      section = null;
      const [, key, value] = top;
      if (key === 'metadata') { section = 'metadata'; continue; }
      if (value === '>' || value === '|') { out[key] = ''; foldedKey = key; continue; }
      out[key] = unquote(value);
      continue;
    }
    const nested = line.match(/^\s{2}([a-z][a-z0-9-]*):\s*(.*)$/);
    if (nested && section === 'metadata') {
      const [, key, value] = nested;
      if (value === '') { out.metadata[key] = []; section = `metadata.${key}`; continue; }
      out.metadata[key] = unquote(value);
      continue;
    }
    const item = line.match(/^\s+-\s+(\S+)\s*$/);
    if (item && section?.startsWith('metadata.')) {
      out.metadata[section.slice('metadata.'.length)].push(unquote(item[1]));
    }
  }
  return out;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function nearestPackage(root, dir) {
  let current = dir;
  while (current.startsWith(root)) {
    const candidate = path.join(current, 'package.json');
    if (fs.existsSync(candidate)) {
      const pkg = readJson(candidate);
      return { name: pkg.name || null, version: pkg.version || null, dir: current };
    }
    if (current === root) break;
    current = path.dirname(current);
  }
  return { name: null, version: null, dir: root };
}

/** Every convention location that can hold skill folders, relative to root. */
function isStagedOutput(packageDir) {
  const ignore = path.join(packageDir, '.gitignore');
  return fs.existsSync(ignore) && fs.readFileSync(ignore, 'utf8').split(/\r?\n/).some(line => line.trim() === '/skills/');
}

export function skillCollectionRoots(root) {
  const roots = [{ dir: path.join(root, 'skills'), bundled: true }];
  for (const parent of ['packages', 'apps']) {
    const parentDir = path.join(root, parent);
    if (!fs.existsSync(parentDir)) continue;
    for (const entry of fs.readdirSync(parentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const skillsDir = path.join(parentDir, entry.name, 'skills');
      // A gitignored skills/ is a build projection of canonical skills (packages/geaux), not a second source.
      if (fs.existsSync(skillsDir) && !isStagedOutput(path.join(parentDir, entry.name))) roots.push({ dir: skillsDir, bundled: false });
    }
  }
  return roots;
}

export function scanSkills(root) {
  const found = [];
  const problems = [];
  for (const collection of skillCollectionRoots(root)) {
    if (!fs.existsSync(collection.dir)) continue;
    for (const entry of fs.readdirSync(collection.dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const skillDir = path.join(collection.dir, entry.name);
      const skillMd = path.join(skillDir, 'SKILL.md');
      const manifestFile = path.join(skillDir, 'agentsam.skill.json');
      const hasMd = fs.existsSync(skillMd);
      const hasManifest = fs.existsSync(manifestFile);
      if (!hasMd && !hasManifest) continue;
      const rel = path.relative(root, skillDir).split(path.sep).join('/');
      if (!hasMd || !hasManifest) {
        problems.push(`${rel}: skill folder must contain both SKILL.md and agentsam.skill.json (missing ${!hasMd ? 'SKILL.md' : 'agentsam.skill.json'})`);
        continue;
      }
      found.push({ skillDir, skillMd, manifestFile, rel, bundled: collection.bundled });
    }
  }
  return { found, problems };
}

/**
 * Build the full offer catalog from skill folders under `root`.
 * Throws with every validation problem listed; alias collisions that already
 * exist in shipped data are reported (not fatal) and recorded in the catalog
 * so resolution order stays deterministic and visible.
 */
export function buildSkillCatalog(root) {
  const rootPkg = readJson(path.join(root, 'package.json'));
  const { found, problems } = scanSkills(root);
  const skills = [];
  const byId = new Map();
  const slashOwners = new Map();

  for (const item of found) {
    const rawManifest = readJson(item.manifestFile);
    let manifest;
    try {
      manifest = normalizeSkillManifest(rawManifest);
    } catch (error) {
      problems.push(`${item.rel}: invalid manifest (${error.message})`);
      continue;
    }
    const frontmatter = parseSkillFrontmatter(fs.readFileSync(item.skillMd, 'utf8'));
    const dirId = path.basename(item.skillDir);
    if (manifest.id !== dirId) problems.push(`${item.rel}: manifest id ${manifest.id} != folder ${dirId}`);
    if (frontmatter.name && frontmatter.name !== manifest.id && frontmatter.name !== manifest.name) {
      problems.push(`${item.rel}: SKILL.md name "${frontmatter.name}" matches neither manifest id ${manifest.id} nor title "${manifest.name}"`);
    }
    if (byId.has(manifest.id)) problems.push(`${item.rel}: duplicate skill id ${manifest.id} (also ${byId.get(manifest.id)})`);
    byId.set(manifest.id, item.rel);

    const description = manifest.description || frontmatter.description || '';
    if (!description) problems.push(`${item.rel}: no description in manifest or SKILL.md frontmatter`);
    const shortDescription = frontmatter.metadata?.['short-description'] || description;

    const aliases = [...new Set([
      ...(manifest.aliases || []),
      ...(Array.isArray(frontmatter.metadata?.aliases) ? frontmatter.metadata.aliases : []),
    ].map((a) => String(a).trim().toLowerCase()).filter((a) => a && a !== manifest.id))].sort();

    const slash = manifest.slash?.suggested || null;
    if (slash) {
      if (slashOwners.has(slash)) problems.push(`${item.rel}: slash ${slash} also claimed by ${slashOwners.get(slash)}`);
      slashOwners.set(slash, manifest.id);
    }

    const owner = item.bundled
      ? { name: rootPkg.name, version: rootPkg.version }
      : nearestPackage(root, item.skillDir);
    if (!owner.name) problems.push(`${item.rel}: no owning package.json name found`);
    if (rawManifest.package && owner.name && rawManifest.package !== owner.name) {
      problems.push(`${item.rel}: manifest package ${rawManifest.package} != owning package ${owner.name}`);
    }

    const { contentHash, fileCount, files } = hashSkillDir(item.skillDir);
    const skillMdText = fs.readFileSync(item.skillMd, 'utf8');
    const references = files
      .filter((f) => f.startsWith('references/'))
      .sort((a, b) => {
        const ia = skillMdText.indexOf(a); const ib = skillMdText.indexOf(b);
        return (ia < 0 ? Number.MAX_SAFE_INTEGER : ia) - (ib < 0 ? Number.MAX_SAFE_INTEGER : ib)
          || a.localeCompare(b);
      })
      .map((f) => `${manifest.id}/${f}`);
    const userInvocable = frontmatter['user-invocable'] != null
      ? frontmatter['user-invocable'] === 'true'
      : true;

    skills.push({
      id: manifest.id,
      aliases,
      title: manifest.name,
      description,
      short_description: shortDescription,
      group: groupFor(manifest.id, rawManifest),
      entry: `${manifest.id}/SKILL.md`,
      references,
      user_invocable: userInvocable,
      slash,
      package_name: owner.name,
      ...(item.bundled ? {} : { package_root: owner.name }),
      package_version: owner.version,
      version: manifest.version || owner.version,
      bundled: item.bundled,
      distribution: item.bundled ? 'bundled' : 'package',
      source_path: item.rel,
      fetch: item.bundled
        ? { kind: 'bundled', path: `skills/${manifest.id}` }
        : { kind: 'npm', package: owner.name, version: owner.version, path: `skills/${manifest.id}` },
      content_hash: contentHash,
      file_count: fileCount,
    });
  }

  // Alias collisions: deterministic resolution is catalog order (group, then
  // id); record them so the collision is visible instead of silent.
  const aliasOwners = new Map();
  const aliasCollisions = [];
  const ordered = [...skills].sort(compareSkills);
  for (const skill of ordered) {
    for (const alias of skill.aliases) {
      const owner = aliasOwners.get(alias);
      if (owner && owner !== skill.id) aliasCollisions.push({ alias, resolves_to: owner, also_claimed_by: skill.id });
      else aliasOwners.set(alias, skill.id);
    }
  }

  if (problems.length) {
    throw new Error(`skill_catalog_invalid:\n- ${problems.join('\n- ')}`);
  }

  return {
    schema_version: 2,
    generated: true,
    generator: 'scripts/skills/generate-catalog.mjs',
    note: 'Generated from skill folders (SKILL.md + agentsam.skill.json). Do not hand-edit; run npm run skills:catalog.',
    counts: {
      total: ordered.length,
      bundled: ordered.filter((s) => s.bundled).length,
      package: ordered.filter((s) => !s.bundled).length,
    },
    alias_collisions: aliasCollisions,
    skills: ordered,
  };
}

export function compareSkills(a, b) {
  const groupDelta = SKILL_GROUP_ORDER.indexOf(a.group) - SKILL_GROUP_ORDER.indexOf(b.group);
  if (groupDelta) return groupDelta;
  return a.id.localeCompare(b.id);
}

/**
 * The package.json `files` entries the generator owns: every bundled skill
 * folder must ship, or it silently vanishes from a stranger's tarball while
 * working in this checkout. Returns the full desired files array.
 */
export function desiredPackageFiles(root, catalog) {
  const pkg = readJson(path.join(root, 'package.json'));
  const files = Array.isArray(pkg.files) ? pkg.files : [];
  const owned = new Set(catalog.skills.filter((s) => s.bundled).map((s) => `skills/${s.id}`));
  const kept = files.filter((f) => !(String(f).startsWith('skills/') && f !== 'skills/README.md' && f !== 'skills/catalog.json'));
  const anchor = kept.indexOf('skills/catalog.json');
  const insertAt = anchor >= 0 ? anchor + 1 : kept.length;
  return [...kept.slice(0, insertAt), ...[...owned].sort(), ...kept.slice(insertAt)];
}
