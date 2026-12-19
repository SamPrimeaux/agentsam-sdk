import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Declarative, deterministic rule gate for AgentSam hooks.
 *
 * Rules are data (JSON), the evaluator is code. A rule never calls a model: it
 * matches tool names, paths, commands, written content and git state, then
 * returns a normal hook output (`permission_decision` for pre_tool_use,
 * `decision: 'block'` for agent_stop). Hosts keep authority: a rule can only
 * narrow, ask, or block, never grant.
 */
export const RULES_SCHEMA = 'agentsam.rules.v1';

const EVENT_EFFECTS = Object.freeze({
  pre_tool_use: ['deny', 'ask'],
  agent_stop: ['block'],
});
const CONDITIONS = new Set([
  'tool', 'path', 'command', 'content', 'content_in', 'outside_root', 'branch', 'branch_not', 'git_unfinished',
]);
const PATH_KEYS = /^(path|paths|file|files|file_path|filepath|filename|target|targets|destination|dest|dir|directory|cwd|output|output_path|out|source|src|from|to)$/i;
const COMMAND_KEYS = /^(command|cmd|script|shell|sql|query|code|args|argv)$/i;
const CONTENT_KEYS = /^(content|contents|text|new_string|new_text|body|patch|diff|data|file_text|replacement)$/i;
const BLOCKER_MARKER = /^\s*BLOCKER:\s*\S/m;
const MAX_STOP_CONTINUATIONS = 3;

function clean(value) { return value == null ? '' : String(value).trim(); }
function object(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }

function regex(value, field, ruleId) {
  try { return new RegExp(String(value), 'i'); }
  catch (error) { throw new TypeError(`rule_regex_invalid:${ruleId}:${field}:${error.message}`); }
}

export function normalizeRules(document, options = {}) {
  if (!object(document)) throw new TypeError('rules_document_must_be_object');
  if (document.schema !== RULES_SCHEMA) throw new Error(`unsupported_rules_schema:${clean(document.schema) || '<missing>'}`);
  for (const key of Object.keys(document)) {
    if (!['schema', 'rules'].includes(key)) throw new Error(`unsupported_rules_field:${key}`);
  }
  if (!Array.isArray(document.rules)) throw new TypeError('rules_must_be_array');
  const seen = new Set();
  const rules = document.rules.map((rule, index) => {
    if (!object(rule)) throw new TypeError(`rule_must_be_object:${index}`);
    for (const key of Object.keys(rule)) {
      if (!['id', 'event', 'effect', 'reason', 'when', 'enabled'].includes(key)) throw new Error(`unsupported_rule_field:${clean(rule.id) || index}:${key}`);
    }
    const id = clean(rule.id);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) throw new Error(`invalid_rule_id:${id || index}`);
    if (seen.has(id)) throw new Error(`duplicate_rule_id:${id}`);
    seen.add(id);
    const event = clean(rule.event);
    const effects = EVENT_EFFECTS[event];
    if (!effects) throw new RangeError(`unsupported_rule_event:${id}:${event || '<missing>'}`);
    const effect = clean(rule.effect);
    if (!effects.includes(effect)) throw new RangeError(`invalid_rule_effect:${id}:${effect || '<missing>'}`);
    const reason = clean(rule.reason);
    if (!reason) throw new TypeError(`rule_reason_required:${id}`);
    const when = rule.when == null ? {} : rule.when;
    if (!object(when)) throw new TypeError(`rule_when_must_be_object:${id}`);
    const compiled = {};
    for (const [key, value] of Object.entries(when)) {
      if (!CONDITIONS.has(key)) throw new Error(`unsupported_rule_condition:${id}:${key}`);
      if (['outside_root', 'git_unfinished'].includes(key)) {
        if (typeof value !== 'boolean') throw new TypeError(`rule_condition_must_be_boolean:${id}:${key}`);
        compiled[key] = value;
      } else compiled[key] = regex(value, key, id);
    }
    if (event === 'agent_stop' && !compiled.git_unfinished) throw new Error(`stop_rule_requires_git_unfinished:${id}`);
    if (event === 'pre_tool_use' && compiled.git_unfinished) throw new Error(`git_unfinished_only_for_agent_stop:${id}`);
    if (compiled.content_in && !compiled.content) throw new Error(`content_in_requires_content:${id}`);
    return Object.freeze({ id, event, effect, reason, when: Object.freeze(compiled), enabled: rule.enabled !== false, source: options.source || null });
  });
  return Object.freeze(rules);
}

export function loadRulesFile(filename, options = {}) {
  const resolved = path.resolve(filename);
  if (!fs.existsSync(resolved)) {
    if (options.optional) return Object.freeze([]);
    throw new Error(`rules_file_not_found:${resolved}`);
  }
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(resolved, 'utf8')); }
  catch (error) { throw new Error(`rules_file_unreadable:${resolved}:${error.message}`); }
  return normalizeRules(parsed, { source: resolved });
}

function collect(value, key, bucket, depth = 0) {
  if (value == null || depth > 6) return;
  if (typeof value === 'string') { bucket.push([key, value]); return; }
  if (Array.isArray(value)) {
    if (value.length && value.every((item) => typeof item === 'string') && COMMAND_KEYS.test(key) && /^(args|argv)$/i.test(key)) {
      bucket.push([key, value.join(' ')]);
      return;
    }
    for (const item of value) collect(item, key, bucket, depth + 1);
    return;
  }
  if (object(value)) for (const [child, nested] of Object.entries(value)) collect(nested, child, bucket, depth + 1);
}

/** Pull path-, command- and content-like strings out of arbitrary tool arguments. */
export function extractToolFacts(args = {}) {
  const pairs = [];
  collect(args, '', pairs);
  const facts = { paths: [], commands: [], contents: [] };
  for (const [key, value] of pairs) {
    if (PATH_KEYS.test(key)) facts.paths.push(value);
    else if (COMMAND_KEYS.test(key)) facts.commands.push(value);
    else if (CONTENT_KEYS.test(key)) facts.contents.push(value);
  }
  return facts;
}

function expand(value, cwd) {
  let candidate = String(value);
  const home = process.env.HOME || os.homedir();
  if (candidate === '~' || candidate.startsWith('~/')) candidate = path.join(home, candidate.slice(1));
  candidate = candidate.replace(/^\$HOME(?=\/|$)/, home).replace(/^\$\{HOME\}(?=\/|$)/, home);
  return path.resolve(cwd, candidate);
}

function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
  } catch { return null; }
}

function gitFacts(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) return { root: null };
  const branch = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const dirty = git(top, ['status', '--porcelain']);
  const main = git(top, ['rev-parse', '--verify', '--quiet', 'origin/main']) ? 'origin/main'
    : git(top, ['rev-parse', '--verify', '--quiet', 'main']) ? 'main' : null;
  const ahead = main ? Number(git(top, ['rev-list', '--count', `${main}..HEAD`]) || 0) : 0;
  return { root: top, branch, dirty: Boolean(dirty), dirtyFiles: dirty ? dirty.split('\n').length : 0, ahead };
}

function anyMatch(pattern, values) { return values.some((value) => pattern.test(value)); }

function toolRuleApplies(rule, envelope, facts, context) {
  const when = rule.when;
  const input = envelope.input || {};
  if (when.tool && !when.tool.test(clean(input.tool_name))) return false;
  const cwd = envelope.cwd || context.cwd;
  const resolvedPaths = facts.paths.map((value) => expand(value, cwd));
  const pathCandidates = [...facts.paths, ...resolvedPaths];
  if (when.path && !anyMatch(when.path, pathCandidates)) return false;
  if (when.command && !anyMatch(when.command, facts.commands)) return false;
  if (when.content) {
    const scoped = when.content_in
      ? facts.paths.length > 0 && anyMatch(when.content_in, pathCandidates)
      : true;
    if (!scoped || !anyMatch(when.content, facts.contents)) return false;
  }
  if (when.outside_root === true) {
    const root = context.root || context.git.root || cwd;
    const allowed = [root, os.tmpdir(), ...(context.allow_outside || [])].map((entry) => path.resolve(entry));
    const outside = resolvedPaths.some((resolved) => !allowed.some((base) => resolved === base || resolved.startsWith(`${base}${path.sep}`)));
    if (!outside) return false;
  }
  if (when.branch && !when.branch.test(clean(context.git.branch))) return false;
  if (when.branch_not && (!context.git.root || when.branch_not.test(clean(context.git.branch)))) return false;
  return true;
}

function evaluatePreToolUse(rules, envelope, context) {
  const facts = extractToolFacts(envelope.input?.tool_args);
  const hits = rules.filter((rule) => rule.enabled && rule.event === 'pre_tool_use' && toolRuleApplies(rule, envelope, facts, context));
  if (!hits.length) return { permission_decision: 'allow' };
  const denied = hits.filter((rule) => rule.effect === 'deny');
  const chosen = denied.length ? denied : hits;
  const decision = denied.length ? 'deny' : 'ask';
  return {
    permission_decision: decision,
    permission_decision_reason: chosen.map((rule) => `[${rule.id}] ${rule.reason}`).join(' '),
    metadata: { rule_ids: chosen.map((rule) => rule.id) },
  };
}

function evaluateAgentStop(rules, envelope, context) {
  const input = envelope.input || {};
  if (BLOCKER_MARKER.test(clean(input.output_text))) return {};
  const git_ = context.git;
  if (!git_.root) return {};
  const problems = [];
  if (git_.dirty) problems.push(`${git_.dirtyFiles} uncommitted change(s)`);
  if (git_.branch && git_.branch !== 'main' && git_.branch !== 'HEAD' && git_.ahead > 0) problems.push(`branch ${git_.branch} has ${git_.ahead} commit(s) not merged to main`);
  if (!problems.length) return {};
  const hits = rules.filter((rule) => rule.enabled && rule.event === 'agent_stop');
  if (!hits.length) return {};
  const detail = `${hits.map((rule) => `[${rule.id}] ${rule.reason}`).join(' ')} Unfinished: ${problems.join('; ')}.`;
  if (Number(input.continuation_index || 0) >= MAX_STOP_CONTINUATIONS) {
    return { user_notification: `Stopped with unfinished work: ${problems.join('; ')}.`, metadata: { rule_ids: hits.map((rule) => rule.id), unresolved: true } };
  }
  return { decision: 'block', reason: detail, metadata: { rule_ids: hits.map((rule) => rule.id) } };
}

/**
 * Evaluate normalized rules against one hook envelope. Pure apart from reading
 * git state for the envelope's cwd.
 */
export function evaluateRules(rules, envelope, options = {}) {
  const cwd = path.resolve(envelope.cwd || options.cwd || process.cwd());
  const context = { cwd, root: options.root, allow_outside: options.allow_outside, git: gitFacts(cwd) };
  if (envelope.hook === 'pre_tool_use') return evaluatePreToolUse(rules, envelope, context);
  if (envelope.hook === 'agent_stop') return evaluateAgentStop(rules, envelope, context);
  return {};
}

/** A hook handler (callback, command, or stored-row resolver) backed by rules. */
export function createRulesHandler(rulesOrLoader, options = {}) {
  return async (envelope) => {
    const rules = typeof rulesOrLoader === 'function' ? await rulesOrLoader() : rulesOrLoader;
    return evaluateRules(rules, envelope, options);
  };
}

/** Build a stored-hook resolver for rows whose handler_type is `rules`. */
export function createStoredRuleResolver(options = {}) {
  return (row) => {
    if (row.handler_type !== 'rules') return undefined;
    const rules = normalizeRules({ schema: RULES_SCHEMA, rules: [{ id: row.hook_key, event: row.event_type, ...row.handler_config }] }, { source: `stored:${row.hook_key}` });
    return createRulesHandler(rules, options);
  };
}

