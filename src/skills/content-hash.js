import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** List every file under a skill directory, repo-style relative paths, sorted. */
export function listSkillFiles(skillDir) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) out.push(path.relative(skillDir, abs).split(path.sep).join('/'));
    }
  };
  walk(skillDir);
  return out.sort();
}

/**
 * Deterministic content hash over a skill's instruction payload: relative
 * path + bytes for every file except agentsam.skill.json. The manifest is
 * metadata whose catalog projection ships in the SDK; excluding it lets a
 * payload downloaded from an already-published package verify against a
 * catalog generated after manifest-only edits. Used by the catalog
 * generator, install receipts, and update-available detection so all three
 * agree mechanically.
 */
export function hashSkillDir(skillDir) {
  const allFiles = listSkillFiles(skillDir);
  const files = allFiles.filter((f) => f !== 'agentsam.skill.json');
  const hash = crypto.createHash('sha256');
  for (const rel of files) {
    hash.update(rel);
    hash.update('\0');
    hash.update(fs.readFileSync(path.join(skillDir, rel)));
    hash.update('\0');
  }
  return { contentHash: `sha256:${hash.digest('hex')}`, fileCount: allFiles.length, files: allFiles };
}
