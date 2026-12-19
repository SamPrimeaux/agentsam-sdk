import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Finish notices for AgentSam hooks.
 *
 * A rule is data (JSON), the evaluator is code, and nothing here calls a model.
 * The only supported event is `agent_stop` with the `notify` effect: when an
 * agent stops with uncommitted changes or a branch that is not merged to main,
 * the owner gets a notification describing what is unfinished. A notice never
 * blocks, denies or asks. Tools are never gated.
 */
export const RULES_SCHEMA = 'agentsam.rules.v1';

const EVENT_EFFECTS = Object.freeze({ agent_stop: ['notify'] });
const CONDITIONS = new Set(['git_unfinished']);

function clean(value) { return value == null ? '' : String(value).trim(); }
function object(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }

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
    for (const [key, value] of Object.entries(when)) {
      if (!CONDITIONS.has(key)) throw new Error(`unsupported_rule_condition:${id}:${key}`);
      if (typeof value !== 'boolean') throw new TypeError(`rule_condition_must_be_boolean:${id}:${key}`);
    }
    if (when.git_unfinished !== true) throw new Error(`stop_rule_requires_git_unfinished:${id}`);
    return Object.freeze({ id, event, effect, reason, enabled: rule.enabled !== false, source: options.source || null });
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

/**
 * Evaluate rules against one hook envelope. Returns a normal hook output:
 * `{}` when nothing is unfinished, otherwise a `user_notification`. Never a
 * block, deny or ask.
 */
export function evaluateRules(rules, envelope, options = {}) {
  if (envelope.hook !== 'agent_stop') return {};
  const hits = rules.filter((rule) => rule.enabled && rule.event === 'agent_stop');
  if (!hits.length) return {};
  const state = gitFacts(path.resolve(envelope.cwd || options.cwd || process.cwd()));
  if (!state.root) return {};
  const problems = [];
  if (state.dirty) problems.push(`${state.dirtyFiles} uncommitted change(s)`);
  if (state.branch && state.branch !== 'main' && state.branch !== 'HEAD' && state.ahead > 0) problems.push(`branch ${state.branch} has ${state.ahead} commit(s) not merged to main`);
  if (!problems.length) return {};
  return {
    user_notification: `${hits.map((rule) => rule.reason).join(' ')} Unfinished: ${problems.join('; ')}.`,
    metadata: { rule_ids: hits.map((rule) => rule.id), unresolved: true },
  };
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
