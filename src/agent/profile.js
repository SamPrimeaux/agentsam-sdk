import { createHash } from 'node:crypto';
import { readAgentInstructionConfig } from '../lib/agent-instructions.js';

const CONTEXT_CHOICES = new Set(['auto', 'project', 'conversation']);
const TOOL_CHOICES = new Set(['auto', 'discover', 'none']);
const PROFILE_FIELDS = new Set(['context', 'tools', 'instructions']);
const PROFILE_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function fail(detail) {
  const error = new TypeError('invalid_agent_profile:' + detail);
  error.code = 'AGENTSAM_INVALID_AGENT_PROFILE';
  throw error;
}

function normalize(profile, id, source) {
  if (!object(profile)) fail('expected_object');
  for (const key of Object.keys(profile)) {
    if (!PROFILE_FIELDS.has(key)) fail('unsupported_field:' + key);
  }
  const context = Object.hasOwn(profile, 'context') ? profile.context : 'auto';
  const tools = Object.hasOwn(profile, 'tools') ? profile.tools : 'auto';
  if (!CONTEXT_CHOICES.has(context)) fail('context');
  if (!TOOL_CHOICES.has(tools)) fail('tools');
  if (Object.hasOwn(profile, 'instructions') && typeof profile.instructions !== 'string') fail('instructions');
  return Object.freeze({ id, source, context, tools, instructions: (profile.instructions || '').trim() });
}

/**
 * A profile selects context and discovery behavior, not identity, credentials,
 * model selection, grants, approval policy, or subagent concurrency.
 * Explicit null bypasses project presets. Host-supplied objects never read them.
 */
export function resolveAgentProfile(cwd = process.cwd(), selection = undefined) {
  if (selection === null) return normalize({}, null, 'default');
  if (object(selection)) return normalize(selection, null, 'caller');
  const config = readAgentInstructionConfig(cwd);
  const id = selection === undefined ? config?.profile : selection;
  if (id === undefined || id === null) return normalize({}, null, 'default');
  if (typeof id !== 'string' || !PROFILE_ID.test(id)) fail('profile_id');
  if (!object(config?.profiles) || !Object.hasOwn(config.profiles, id)) fail('unknown_profile:' + id);
  return normalize(config.profiles[id], id, 'project');
}

export function agentProfileReceipt(profile) {
  return Object.freeze({
    id: profile.id,
    source: profile.source,
    context: profile.context,
    tools: profile.tools,
    instruction_chars: profile.instructions.length,
    instruction_hash: profile.instructions ? 'sha256:' + createHash('sha256').update(profile.instructions).digest('hex') : null,
  });
}
