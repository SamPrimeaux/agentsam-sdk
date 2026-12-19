import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { findProjectRules } from './project-rules.js';

export const AGENT_RUNTIME_FILENAME = 'AGENTSAM.md';
// Optional, user-owned policy. Never scaffold or bundle an operator's rules for customers.
export const AGENT_USER_GLOBAL_RULES_PATH = '.agentsam/AGENTSAM.md';
export const AGENT_INSTRUCTION_PRECEDENCE = Object.freeze(['~/.agentsam/AGENTSAM.md', 'AGENTSAM.md', '.agentsamrules']);

/** Provider/editor adapters that must redirect to AGENTSAM.md — never compiled as policy. */
export const AGENT_INSTRUCTION_COMPAT_SHIMS = Object.freeze(['AGENTS.md', 'CLAUDE.md']);

function sha256(value) {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function findUp(startDir, filename) {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 16; i += 1) {
    const candidate = path.join(dir, filename);
    if (fs.existsSync(candidate)) return candidate;
    const boundary = fs.existsSync(path.join(dir, '.git')) || fs.existsSync(path.join(dir, '.agentsam', 'config.json'));
    if (boundary) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Instruction files are opt-in: nothing is injected into a turn unless the caller
 * passes `autoloadInstructions: true` or `.agentsam/config.json` sets
 * `"instructions": { "autoload": true }`. */
export function agentInstructionsAutoloadEnabled(startDir = process.cwd(), options = {}) {
  if (typeof options.autoloadInstructions === 'boolean') return options.autoloadInstructions;
  let dir = path.resolve(startDir);
  for (let i = 0; i < 16; i += 1) {
    const file = path.join(dir, '.agentsam', 'config.json');
    if (fs.existsSync(file)) {
      try { return JSON.parse(fs.readFileSync(file, 'utf8'))?.instructions?.autoload === true; } catch { return false; }
    }
    if (fs.existsSync(path.join(dir, '.git'))) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return false;
}

export const NO_AGENT_INSTRUCTIONS = Object.freeze({
  found: false, path: null, content: '', chars: 0, budget_chars: 0, source_chars: 0,
  truncated: false, hash: null, precedence: AGENT_INSTRUCTION_PRECEDENCE,
  sources: Object.freeze([]), omitted_duplicates: Object.freeze([]), shed_sources: Object.freeze([]),
  degraded: false, over_budget: false, warnings: Object.freeze([]),
});

export function findAgentRuntimeContract(startDir = process.cwd()) {
  return findUp(startDir, AGENT_RUNTIME_FILENAME);
}

export function compileAgentInstructions(startDir = process.cwd(), options = {}) {
  const maxChars = Number(options.maxChars ?? 24_000);
  if (!Number.isInteger(maxChars) || maxChars < 1) throw new RangeError('agent instructions maxChars must be a positive integer');
  // Task-appropriate loading: lightweight CLI paths (auth/status/doctor) must
  // never compile instructions. Agent turns keep all three sources by default;
  // callers may opt out per-source instead of silently dropping content.
  const includeGlobal = options.includeGlobal !== false && options.globalFilename !== false;
  const includeRuntime = options.includeRuntime !== false && options.runtimeFilename !== false;
  const includeProject = options.includeProject !== false && options.projectFilename !== false;

  // The caller can explicitly disable user-global policy for isolated/hosted contexts
  // or point it at the authenticated user's chosen policy file.
  const globalPath = !includeGlobal || options.globalFilename === null
    ? null
    : path.resolve(options.globalFilename || path.join(os.homedir(), AGENT_USER_GLOBAL_RULES_PATH));
  const runtimePath = !includeRuntime
    ? null
    : (options.runtimeFilename ? path.resolve(options.runtimeFilename) : findAgentRuntimeContract(startDir));
  const projectPath = !includeProject
    ? null
    : (options.projectFilename ? path.resolve(options.projectFilename) : findProjectRules(startDir));
  const descriptors = [
    { id: 'global', filename: '~/.agentsam/AGENTSAM.md', path: globalPath },
    { id: 'runtime', filename: AGENT_RUNTIME_FILENAME, path: runtimePath },
    { id: 'project', filename: '.agentsamrules', path: projectPath },
  ];
  const sections = [];
  const sources = [];
  const omitted = [];
  const seenHashes = new Set();
  let sourceChars = 0;

  for (const descriptor of descriptors) {
    if (!descriptor.path || !fs.existsSync(descriptor.path)) continue;
    const source = fs.readFileSync(descriptor.path, 'utf8');
    const hash = sha256(source);
    // Deduplicate identical content (e.g. global file copied into repo root).
    // Keep the first occurrence; record the duplicate so diagnostics stay honest.
    if (seenHashes.has(hash)) {
      omitted.push(Object.freeze({
        id: descriptor.id,
        filename: descriptor.filename,
        path: descriptor.path,
        chars: source.length,
        hash,
        reason: 'duplicate_content',
      }));
      continue;
    }
    seenHashes.add(hash);
    sourceChars += source.length;
    sources.push(Object.freeze({
      id: descriptor.id,
      filename: descriptor.filename,
      path: descriptor.path,
      chars: source.length,
      hash,
    }));
    sections.push(`<!-- agentsam:${descriptor.id}:${descriptor.filename} -->\n${source.trim()}\n`);
  }

  // Default budget only: shed whole lower-precedence sources (global, then
  // runtime) with an explicit receipt instead of bricking every model turn.
  // Project rules are never shed. An explicit maxChars stays strict.
  const shedOrder = ['global', 'runtime'];
  const shed = [];
  const fullCombined = sections.join('\n');
  const fullSources = [...sources];
  // warn mode: the user wrote these files, so agent turns load all of them and
  // report the overage. Nothing is dropped and nothing blocks the turn.
  const warnOnly = options.warn === true && options.strict !== true;
  if (!warnOnly && (options.maxChars == null || options.shed === true) && options.strict !== true) {
    for (const id of shedOrder) {
      if (sections.join('\n').length <= maxChars) break;
      const index = sources.findIndex((entry) => entry.id === id);
      if (index < 0 || sources.length === 1) continue;
      const [dropped] = sources.splice(index, 1);
      sections.splice(index, 1);
      sourceChars -= dropped.chars;
      shed.push(Object.freeze({ ...dropped, reason: 'budget_exceeded_lower_precedence' }));
    }
  }
  const combined = sections.join('\n');
  // Fail closed instead of trimming a global-first concatenation: truncation used
  // to silently remove the *repository's* rules from real model requests.
  const overBudget = combined.length > maxChars;
  const warnings = overBudget && warnOnly
    ? [`Instruction files total ${combined.length} chars, over the ${maxChars} budget for this model (${fullSources.map((s) => `${s.filename}=${s.chars}`).join(', ')}). All were loaded; shorten them to save context.`]
    : [];
  if (overBudget && !warnOnly) {
    const perSource = fullSources.map((s) => `${s.id}=${s.chars}`).join(' ');
    const error = new RangeError(`agent_instructions_budget_exceeded:${fullCombined.length}>${maxChars} [${perSource}]; pass includeGlobal:false for scoped turns or increase maxChars to ${fullCombined.length}`);
    error.code = 'AGENTSAM_INSTRUCTION_BUDGET_EXCEEDED';
    error.receipt = Object.freeze({
      required_chars: fullCombined.length,
      budget_chars: maxChars,
      source_hash: sha256(fullCombined),
      sources: Object.freeze(fullSources),
      omitted_duplicates: Object.freeze([...omitted]),
      omitted: omitted.length > 0,
      safe_to_execute: false,
      hint: 'Lightweight commands (auth/status/doctor/login) must not compile instructions; agent turns may set includeGlobal:false or raise maxChars to the model system budget.',
    });
    throw error;
  }
  const content = combined;
  return Object.freeze({
    found: sources.length > 0,
    path: projectPath || runtimePath || (sources.length ? globalPath : null),
    content,
    chars: content.length,
    budget_chars: maxChars,
    source_chars: sourceChars,
    truncated: false,
    hash: combined ? sha256(combined) : null,
    precedence: AGENT_INSTRUCTION_PRECEDENCE,
    sources: Object.freeze(sources),
    omitted_duplicates: Object.freeze([...omitted]),
    shed_sources: Object.freeze(shed),
    degraded: shed.length > 0,
    over_budget: overBudget,
    warnings: Object.freeze(warnings),
  });
}
