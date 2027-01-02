// Agent-facing bridge through the existing registry/runtime/approval queue.
// No owner fallback for API keys, no direct payment credentials and no arbitrary HTTP executor.
import { handleAgenticCommerceRoutes } from './agentic-commerce-routes.js';
import { LINK_AGENT_OPERATIONS, LINK_SCOPES } from '@inneranimalmedia/agentsam-payments/commerce';
import { listPluginOAuthGrants } from './plugin-oauth-store.js';
const prefix = '/api/payments/agentic/';
const definitions = Object.freeze(Object.fromEntries(LINK_AGENT_OPERATIONS.map(operation => [operation.key, { ...operation, scope:LINK_SCOPES.spend }])));
const deny = code => Object.assign(new Error(code), { code });
export async function authorizeLinkAgentTool(env, principal, tool) {
  const definition = definitions[tool?.tool_key];
  if (!principal?.userId || !principal?.accountId || !definition || tool.plugin_key !== 'stripe-link' ||
      tool.handler_key !== tool.tool_key || !env.STRIPE_LINK_CLIENT_ID) return false;
  // Require the existing approval engine to treat every mutation as mandatory
  // confirmation even in Auto, rather than relying on a model-provided flag.
  if (definition.write && Number(tool.requires_confirmation) !== 1 && tool.risk_level !== 'critical') return false;
  const rows = await listPluginOAuthGrants(env, principal.accountId, { providerKey:'stripe-link', pluginKey:'stripe-link', clientId:env.STRIPE_LINK_CLIENT_ID });
  return rows.some(row => {
    try {
      return JSON.parse(row.metadata_json || '{}').consenting_user_id === principal.userId &&
        Number(row.installation_enabled) === 1 && row.setup_status === 'connected' &&
        JSON.parse(row.scopes_json || '[]').includes(definition.scope);
    } catch { return false; }
  });
}
export function createAgenticCommerceToolHandlers(env, { principal, origin, fetchImpl = fetch } = {}) {
  return Object.fromEntries(Object.entries(definitions).map(([key, definition]) => [key, async ({ tool, args, context }) => {
    if (tool?.tool_key !== key || context?.accountId !== principal?.accountId ||
        !(await authorizeLinkAgentTool(env,principal,tool))) throw deny('link_agent_tool_not_authorized');
    if (!args || (context?.pluginInstallationId && context.pluginInstallationId !== args.connectionId)) throw deny('link_connection_required');
    const response = await handleAgenticCommerceRoutes(new Request(origin+prefix+definition.action, {
      method:'POST', headers:{origin,'content-type':'application/json'},
      // Only the selected operation's known arguments go to the shared route. No actor, grant or approval is accepted from args.
      body:JSON.stringify({ connectionId:args.connectionId, ...(definition.action==='spend'?{proposal:args.proposal}:{spendId:args.spendId}) }),
    }),env,{resolvePrincipal:async()=>principal,fetchImpl});
    const result=await response.json();
    if (!response.ok) throw deny(result?.error || 'link_operation_unavailable');
    return result;
  }]));
}
