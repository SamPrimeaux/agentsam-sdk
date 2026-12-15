/**
 * One home for authorizing the registered terminal tool (agentsam_terminal_<lane>) and binding it
 * to the shared executor. ACP launches and AgentSam Remote Control both resolve the same registry
 * row, the same required capabilities, the same account policy and grants, and dispatch through the
 * same terminal.execute handler via executeAgentSamTool, so there is one execution pipeline with
 * one tool-call ledger.
 */
import { loadPluginRegistry } from './plugin-registry.js';
import { accountPolicyFor, evaluateAccountToolPolicy, getAccountToolGrants } from './account-policy.js';
import { createTerminalRuntimeHandlers } from './terminal-runtime-host.js';
import { RC_SOURCE_CLIENT } from './rc-identity.js';

const clean = (value) => String(value ?? '').trim();
const fail = (code) => Object.assign(new Error(code), { code });
const LANES = new Set(['local', 'remote', 'sandbox']);

export { RC_SOURCE_CLIENT };
export const terminalToolKey = (lane) => `agentsam_terminal_${lane}`;

/**
 * Enforce a registry tool's required capabilities, the account tool policy and grants.
 * Shared by the terminal tools and the RC filesystem tools so there is one authorization rule.
 * @returns {Promise<string[]>} the required capability keys
 */
export async function assertRegistryToolAuthorized(db, accountId, tool, { prefix = 'tool', label = 'tool' } = {}) {
  const capabilities = await db.prepare(`SELECT c.capability_key,c.is_active FROM agentsam_tool_capabilities m JOIN agentsam_capabilities c ON c.capability_key=m.capability_key WHERE m.tool_id=? AND m.requirement_type='required'`).bind(tool.id).all();
  const rows = capabilities.results || [];
  if (!rows.length || rows.some((c) => Number(c.is_active) !== 1)) throw fail(`${prefix}_${label}_capability_unavailable`);
  const grants = await getAccountToolGrants(db, accountId, tool.tool_key);
  if (grants.some((grant) => grant.agent_id || grant.max_calls_per_day != null || grant.risk_level_override)) {
    throw fail(`${prefix}_scoped_tool_grant_requires_executor_support`);
  }
  const decision = evaluateAccountToolPolicy(await accountPolicyFor(db, accountId), tool, grants);
  if (!decision.allowed) throw fail(`${prefix}_${label}_policy_denied`);
  return rows.map((c) => c.capability_key);
}

/**
 * Resolve the account's active, non-degraded terminal tool for a lane and enforce its required
 * capabilities, the account tool policy and grants. Error codes carry the caller's prefix
 * (acp_*, rc_*) so each surface keeps its own diagnostics.
 * @returns {{ tool: object, requiredCapabilities: string[] }}
 */
export async function resolveAuthorizedTerminalTool(env, accountId, lane, { prefix = 'terminal' } = {}) {
  const normalizedLane = clean(lane).toLowerCase();
  if (!LANES.has(normalizedLane)) throw fail(`${prefix}_terminal_lane_invalid`);
  const registry = await loadPluginRegistry(env, accountId);
  const tool = registry.tools.find((t) => t.tool_key === terminalToolKey(normalizedLane)
    && t.handler_key === 'terminal.execute' && Number(t.is_active) === 1 && !Number(t.is_degraded));
  if (!registry.toolsVerified || !tool) throw fail(`${prefix}_terminal_tool_unavailable`);
  const requiredCapabilities = await assertRegistryToolAuthorized(env.DB, accountId, tool, { prefix, label: 'terminal' });
  return { tool, requiredCapabilities };
}

/**
 * Hosted binding for the portable RC product's rc.terminal.run (see src/mcp/server/rc/tools.js).
 *
 * Authority for one call:
 *  - authorizeTool: the resolved registry tool, for the token's own account, with every required
 *    capability present in the OAuth grant's scopes.
 *  - requireApproval: the registered tool requires approval. For an external MCP client the
 *    approval of record is the account owner's OAuth consent, given to this client, for exactly
 *    those capabilities (stored in oauth_authorizations and re-verified with every access token).
 *    A token without the consented capabilities, or without a client, is not approved.
 */
export function createRcTerminalBinding(env) {
  if (!env?.DB) throw fail('terminal_registry_unavailable');
  return Object.freeze({
    async resolve({ accountId, principal, connection }) {
      const owner = clean(accountId);
      if (!owner || clean(principal?.account_id) !== owner) throw fail('account_context_mismatch');
      const { tool, requiredCapabilities } = await resolveAuthorizedTerminalTool(env, owner, connection?.lane, { prefix: 'rc' });
      const granted = new Set(Array.isArray(principal?.scopes) ? principal.scopes : []);
      const consented = () => Boolean(clean(principal?.client_id))
        && requiredCapabilities.every((capability) => granted.has(capability));
      const handlers = createTerminalRuntimeHandlers(env, { accountId: owner, sourceClient: RC_SOURCE_CLIENT });
      return {
        tool,
        db: env.DB,
        context: { sourceClient: RC_SOURCE_CLIENT, clientId: clean(principal.client_id) || null },
        authorizeTool: ({ tool: candidate, context }) => candidate?.id === tool.id
          && clean(context?.accountId) === owner && consented(),
        requireApproval: ({ tool: candidate, context }) => candidate?.id === tool.id
          && clean(context?.accountId) === owner && consented(),
        dispatch: handlers['terminal.execute'],
      };
    },
  });
}
