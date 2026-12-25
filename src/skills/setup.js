import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveSkillPayloadDir } from './catalog.js';
import { installSkillFromPath, skillsHome } from './local-store.js';
import { hashSkillDir } from './content-hash.js';

/**
 * Skill setup/download engine.
 *
 * Canonical home is always AgentSam's own skills directory
 * (~/.agentsam/skills global, ./.agentsam/skills project). Other agents get
 * symlinks (or copies) FROM there — never the reverse, and never a write
 * outside the chosen scope plus the explicitly selected agent directories.
 */

export const AGENT_TARGETS = [
  { id: 'universal', label: 'Universal (.agents/skills)', detect: '.agents', skillsDir: '.agents/skills' },
  { id: 'claude-code', label: 'Claude Code', detect: '.claude', skillsDir: '.claude/skills' },
  { id: 'cursor', label: 'Cursor', detect: '.cursor', skillsDir: '.cursor/skills' },
  { id: 'antigravity', label: 'Antigravity', detect: '.antigravity', skillsDir: '.antigravity/skills' },
];

function homeDir(options = {}) {
  return path.resolve(String(options.home || options.env?.HOME || options.env?.USERPROFILE || os.homedir()));
}

export function detectAgents(options = {}) {
  const home = homeDir(options);
  return AGENT_TARGETS.map((target) => ({
    ...target,
    detected: fs.existsSync(path.join(home, target.detect)),
    absoluteSkillsDir: path.join(home, target.skillsDir),
  }));
}

export function setupDestination(options = {}) {
  if (options.scope === 'project') {
    return path.join(path.resolve(options.cwd || process.cwd()), '.agentsam', 'skills');
  }
  return skillsHome(options);
}

export function planSetup(skills, options = {}) {
  const destination = setupDestination(options);
  const agents = detectAgents(options).filter((a) => (options.agents || []).includes(a.id));
  return {
    scope: options.scope === 'project' ? 'project' : 'global',
    destination,
    method: options.method === 'copy' ? 'copy' : 'symlink',
    agents,
    items: skills.map((skill) => ({
      skill,
      state: skill.state || 'available',
      fileCount: skill.file_count ?? null,
      source: skill.bundled ? 'bundled with the SDK' : `npm ${skill.fetch?.package}@${skill.fetch?.version}`,
      installDir: path.join(destination, 'installed', skill.id),
    })),
  };
}

function linkIntoAgentDirs(plan, item, warnings) {
  const linked = [];
  for (const agent of plan.agents) {
    const target = path.join(agent.absoluteSkillsDir, item.skill.id);
    try {
      fs.mkdirSync(agent.absoluteSkillsDir, { recursive: true });
      const existing = fs.lstatSync(target, { throwIfNoEntry: false });
      if (existing) {
        const isOurLink = existing.isSymbolicLink()
          && path.resolve(path.dirname(target), fs.readlinkSync(target)) === item.installDir;
        if (!isOurLink) {
          warnings.push(`${agent.label}: ${target} already exists and is not ours — left untouched`);
          continue;
        }
        fs.rmSync(target, { force: true });
      }
      if (plan.method === 'copy') {
        fs.cpSync(item.installDir, target, { recursive: true });
      } else {
        fs.symlinkSync(item.installDir, target, 'dir');
      }
      linked.push(agent.id);
    } catch (error) {
      warnings.push(`${agent.label}: could not link ${item.skill.id} (${error.message})`);
    }
  }
  return linked;
}

/**
 * Execute a setup plan. `downloadPackage(spec)` must return a directory
 * containing the skill payload (or a package root containing skills/<id>);
 * the command layer injects the existing npm-pack resolver.
 * Per-item failures are reported, never half-hidden; nothing is written
 * before the caller confirms the plan.
 */
export async function executeSetup(plan, options = {}) {
  const installed = [];
  const failed = [];
  const warnings = [];
  for (const item of plan.items) {
    try {
      let payloadDir = resolveSkillPayloadDir(item.skill, options);
      const hashMatches = (dir) => !item.skill.content_hash
        || hashSkillDir(dir).contentHash === item.skill.content_hash;
      if (payloadDir && !hashMatches(payloadDir) && item.skill.fetch?.kind === 'npm') {
        // A locally installed peer at another version is not the catalog
        // payload; fetch the exact version instead of failing or lying.
        payloadDir = null;
      }
      if (!payloadDir && item.skill.fetch?.kind === 'npm') {
        if (!options.downloadPackage) throw new Error('download_unavailable');
        const spec = `${item.skill.fetch.package}@${item.skill.fetch.version}`;
        const downloaded = await options.downloadPackage(spec);
        const nested = path.join(downloaded, item.skill.fetch.path || `skills/${item.skill.id}`);
        payloadDir = fs.existsSync(path.join(nested, 'SKILL.md')) ? nested : downloaded;
      }
      if (!payloadDir || !fs.existsSync(path.join(payloadDir, 'SKILL.md'))) {
        throw new Error(`payload_not_found:${item.skill.id}`);
      }
      // Hash-verify against the shipped catalog before installing anything.
      if (item.skill.content_hash) {
        const { contentHash } = hashSkillDir(payloadDir);
        if (contentHash !== item.skill.content_hash) {
          throw new Error(`content_hash_mismatch:${item.skill.id}`);
        }
      }
      const result = installSkillFromPath(payloadDir, {
        ...options,
        skillsHome: plan.destination,
        contentHash: item.skill.content_hash,
        version: item.skill.version,
        package: item.skill.package_name,
      });
      const linked = linkIntoAgentDirs(plan, item, warnings);
      installed.push({ id: item.skill.id, trigger: result.trigger, fileCount: result.fileCount, linked });
    } catch (error) {
      failed.push({ id: item.skill.id, error: error.message });
    }
  }
  return { installed, failed, warnings, destination: plan.destination };
}
