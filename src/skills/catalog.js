import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveNpmPackageRoot } from './package-source.js';
import { readLocalRegistry, skillsHome } from './local-store.js';

/**
 * Full offer catalog runtime.
 *
 * skills/catalog.json is generated from skill folders (see
 * catalog-generator.js) and ships in the tarball with metadata for EVERY
 * skill the SDK offers. Display never hides an offered skill because its
 * payload is not on this machine yet; each skill carries a truthful state:
 *
 *   included          payload bundled with this SDK install, works offline
 *   available         offered, installable via `agentsam skills setup`
 *   installed         installed in this user's ~/.agentsam/skills
 *   update-available  installed, but the catalog content hash moved
 *
 * Resolution layers, in order: installed payload in the user's skills home,
 * bundled payload relative to this package root, owning npm package if it is
 * installed, then a repo checkout's source_path (development only). Nothing
 * here reads another user's machine or account.
 */

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(moduleDir, '..', '..');
const skillsRoot = path.join(packageRoot, 'skills');
const catalogPath = path.join(skillsRoot, 'catalog.json');

let catalogCache = null;
function readCatalog() {
  if (!catalogCache) catalogCache = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  return catalogCache;
}

function normalizeSkillId(value) {
  return String(value ?? '').trim().toLowerCase();
}

function safeJoin(base, relativePath) {
  const resolved = path.resolve(base, relativePath);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw new Error('skill_path_outside_root');
  }
  return resolved;
}

/** Directory holding this skill's payload on this machine, or null. */
export function resolveSkillPayloadDir(skill, options = {}) {
  if (!skill?.id) return null;
  const candidates = [];
  // 1. Installed in the user's own skills home.
  candidates.push(path.join(skillsHome(options), 'installed', skill.id));
  candidates.push(path.join(skillsHome(options), 'user', skill.id));
  // 2. Bundled with this SDK install.
  if (skill.bundled) candidates.push(path.join(skillsRoot, skill.id));
  // 3. Owning npm package, when installed (optional peer or dependency).
  if (skill.fetch?.kind === 'npm' && skill.fetch.package) {
    try {
      candidates.push(path.join(resolveNpmPackageRoot(skill.fetch.package), skill.fetch.path || `skills/${skill.id}`));
    } catch { /* package not installed: skill stays "available" */ }
  }
  // 4. Repo checkout source (development; absent in a tarball install).
  if (skill.source_path) candidates.push(safeJoin(packageRoot, skill.source_path));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'SKILL.md'))) return dir;
  }
  return null;
}

export function resolveSkillFilePath(skill, options = {}) {
  if (!skill?.entry) throw new Error('skill_entry_required');
  if (options.skillsRoot) return safeJoin(path.resolve(options.skillsRoot), skill.entry);
  const payloadDir = resolveSkillPayloadDir(skill, options);
  if (payloadDir) return path.join(payloadDir, 'SKILL.md');
  // Not on this machine: return the bundled path shape so callers that only
  // probe existence get a truthful "not here" instead of a crash.
  return path.join(skillsRoot, skill.entry);
}

/** Truthful per-skill state on this machine. */
export function skillState(skill, options = {}) {
  const registry = options.registry || readLocalRegistry(options);
  const entry = registry.entries?.[skill.id];
  if (entry) {
    if (entry.contentHash && skill.content_hash && entry.contentHash !== skill.content_hash) {
      return 'update-available';
    }
    return 'installed';
  }
  return resolveSkillPayloadDir(skill, options) ? 'included' : 'available';
}

/** Every skill the SDK offers, with state. Never filtered by local payload. */
export function listSkills(options = {}) {
  const registry = readLocalRegistry(options);
  return readCatalog().skills.map((skill) => ({
    ...skill,
    state: skillState(skill, { ...options, registry }),
  }));
}

function resolveSkillRecord(idOrAlias) {
  const needle = normalizeSkillId(idOrAlias);
  if (!needle) return null;
  const skills = readCatalog().skills;
  // Exact id wins; aliases resolve in catalog order (collisions are recorded
  // in catalog.alias_collisions by the generator).
  return skills.find((s) => normalizeSkillId(s.id) === needle)
    || skills.find((s) => (s.aliases ?? []).some((a) => normalizeSkillId(a) === needle))
    || null;
}

export function getSkill(idOrAlias, options = {}) {
  const skill = resolveSkillRecord(idOrAlias);
  return skill ? { ...skill, state: skillState(skill, options) } : null;
}

export function loadSkill(idOrAlias, options = {}) {
  const skill = resolveSkillRecord(idOrAlias);
  if (!skill) throw new Error(`unknown_skill:${idOrAlias}`);
  const payloadDir = resolveSkillPayloadDir(skill, options);
  if (!payloadDir) {
    const error = new Error(
      `skill_not_installed:${skill.id} — offered by the SDK but not on this machine yet. `
      + `Install it with: agentsam skills setup --skill ${skill.id}`,
    );
    error.code = 'SKILL_NOT_INSTALLED';
    error.skillId = skill.id;
    throw error;
  }
  const result = {
    skill: { ...skill, state: skillState(skill, options) },
    instructions: fs.readFileSync(path.join(payloadDir, 'SKILL.md'), 'utf8'),
  };
  if (options.references === true) {
    result.references = (skill.references ?? [])
      .map((relativePath) => {
        const rel = relativePath.startsWith(`${skill.id}/`)
          ? relativePath.slice(skill.id.length + 1)
          : relativePath;
        const file = safeJoin(payloadDir, rel);
        return fs.existsSync(file)
          ? { path: relativePath, content: fs.readFileSync(file, 'utf8') }
          : null;
      })
      .filter(Boolean);
  }
  return result;
}

export const AGENTSAM_SKILLS_ROOT = skillsRoot;
