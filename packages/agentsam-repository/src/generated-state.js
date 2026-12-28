import fs from 'node:fs';
import path from 'node:path';

/**
 * Keep generated AgentSam state out of the user's `git status` by giving its
 * folder a .gitignore of its own, leaving the repository's ignore files alone.
 * An existing .gitignore is never changed. Best effort: state still works if
 * the marker cannot be written.
 */
export function ignoreGeneratedState(directory, rules = '*\n') {
  try { fs.writeFileSync(path.join(directory, '.gitignore'), rules, { flag: 'wx' }); } catch {}
}

// `.agentsam/` can also hold files a project commits, so only machine-local output is listed.
export const AGENTSAM_DIR_IGNORE = '# AgentSam generated state\n/.gitignore\n/cli.json\n/merkle.json\n/merkle/\n';
