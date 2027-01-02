import { LINK_SCOPES } from './oauth.js';

/** Registration input for the existing AgentSam plugin catalog. This is not a
 * second registry: deployment must register these rows using the existing
 * catalog authority. The user wallet is intentionally distinct from merchant Stripe. */
const connection = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,200}$' };
const spendId = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,200}$' };
const proposal = { type: 'object', additionalProperties: false, required: ['idempotencyKey','amount','currency','merchantName','merchantUrl','description'],
  properties: { idempotencyKey: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' }, amount: { type: 'integer', minimum: 1 },
    currency: { type: 'string', enum: ['usd','cad'] }, merchantName: { type: 'string', minLength: 1, maxLength: 200 },
    merchantUrl: { type: 'string', format: 'uri' }, description: { type: 'string', minLength: 100, maxLength: 1000 },
    networkId: { type: 'string', minLength: 1, maxLength: 200 } } };
const operations = [
  { key:'stripe-link.propose_spend', action:'spend', display:'Propose a purchase', description:'Request Link customer approval for a specified total and merchant. Does not complete a payment.', write:true,
    schema:{ type:'object', additionalProperties:false, required:['connectionId','proposal'], properties:{connectionId:connection,proposal} } },
  { key:'stripe-link.spend_status', action:'spend-status', display:'Check purchase status', description:'Read a Link spend request status without retrieving a payment credential.', write:false,
    schema:{ type:'object', additionalProperties:false, required:['connectionId','spendId'], properties:{connectionId:connection,spendId} } },
  { key:'stripe-link.cancel_spend', action:'spend-cancel', display:'Cancel purchase request', description:'Cancel a pending Link spend request. Does not refund a completed merchant payment.', write:true,
    schema:{ type:'object', additionalProperties:false, required:['connectionId','spendId'], properties:{connectionId:connection,spendId} } },
] as const;
export const LINK_AGENT_OPERATIONS = operations;
export const LINK_AGENT_WALLET_REGISTRATION = {
  plugin_key:'stripe-link', provider_key:'stripe-link', plugin_kind:'oauth', auth_type:'oauth', transport:'native',
  category:'commerce', display_name:'Link Agent Wallet', description:'Customer-controlled payments for AgentSam',
  oauth_connect_url:'/api/connections/stripe-link/start',
  config_json:{ oauth_permissions:{ default_scopes:[LINK_SCOPES.identity], required_scopes:[LINK_SCOPES.identity], available_scopes:Object.values(LINK_SCOPES) } },
  tools:operations.map(o=>({ tool_key:o.key, tool_name:o.key.replace(/[.-]/g,'_'), display_name:o.display, description:o.description,
    handler_key:o.key, dispatch_target:'native', capability_key:o.key, input_schema:o.schema, risk_level:o.write?'critical':'low',
    connector_access_class:o.write?'write':'read', requires_confirmation:o.write?1:0, connector_visible:true })),
} as const;
