import { STRIPE_CREDIT_WEBHOOK_EVENTS } from '@inneranimalmedia/agentsam-payments';
import { createStripe, stripeFailure } from './stripe-client.js';
import { resolveAccountProviderCredential } from './provider-credential-runtime.js';
import { accountStripeManagement, stripeVaultKeys, stripeWebhookCAS, stripeKeyMode, stripeWebhookAccount,
  validStripeEndpointId, validCredentialRef, stripeEndpointMatches, resolveStripeSigningCredential,
  provisionStripeSigningCredential, recordStripeReplacementProof, setStripeEndpointDisabled, deactivateStripeCredential,
  newStripeOperation, rotationWindowOpen } from './stripe-webhook-runtime.js';
import { assertMutationGuards } from './studio-notification-settings.js';
import { vaultStepUp } from './passkeys.js';

// This singleton is a host-owned billing route, not a customer webhook. The
// existing webhook registry provides the durable CAS and account ownership.
const ID = 'awh_platform_stripe_billing';
const OWNER = 'stripe-platform-billing';
const PURPOSE = 'platform_billing_webhook';
const PATH = '/api/webhooks/stripe';
const API = '/api/operations/webhooks/stripe-billing';
const validEndpoint=validStripeEndpointId, validRef=validCredentialRef;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });
const meta = row => JSON.parse(row.metadata_json);
const modeOf=stripeKeyMode;

async function read(db) {
  return db.prepare("SELECT * FROM agentsam_webhooks WHERE id=? AND provider='stripe' AND direction='inbound' AND json_extract(metadata_json,'$.managed_by')=?")
    .bind(ID, OWNER).first();
}
const cas=stripeWebhookCAS;
async function isAdmin(db, accountId, actor) {
  if (!accountId || !actor) return false;
  const result = await db.prepare("SELECT u.is_superadmin,m.role FROM auth_users u JOIN account_memberships m ON m.user_id=u.id WHERE u.id=? AND u.status='active' AND m.account_id=? AND m.status='active' LIMIT 1")
    .bind(actor, accountId).first();
  return Number(result?.is_superadmin) === 1 && ['owner','admin'].includes(String(result?.role).toLowerCase());
}
async function signingCredential(env,row,ref,resolve=resolveAccountProviderCredential) {
  return resolveStripeSigningCredential(env,row,ref,PURPOSE,{resolveSecret:resolve},OWNER);
}

// Legacy binding is trusted only until the first completed rotation. A missing
// managed current secret fails closed; it must not resurrect the retired key.
export async function billingWebhookCandidates(env, resolve = resolveAccountProviderCredential) {
  const row = await read(env.DB);
  if (!row) return env.STRIPE_WEBHOOK_SECRET ? [{ secret: env.STRIPE_WEBHOOK_SECRET, livemode: modeOf(env.STRIPE_SECRET_KEY) }] : [];
  const state = meta(row);
  // An unavailable pending credential must not interrupt a working current one.
  const current = row.secret_ref ? await signingCredential(env, row, row.secret_ref, resolve).catch(() => null) : state.completed_at ? null : env.STRIPE_WEBHOOK_SECRET;
  const pending = await signingCredential(env, row, state.pending_ref, resolve).catch(() => null);
  const candidates = [];
  if (current) candidates.push({ secret: current, livemode: state.livemode });
  if (pending) candidates.push({
    secret: pending, livemode: state.livemode,
    // Run only after signed, non-Connect delivery has been successfully
    // processed (including deduplicated replay). No client can mark this.
    onVerified: async event => {
      if (event.account || !state.pending_ref) return;
      await recordStripeReplacementProof(env,row,state.pending_ref);
    },
  });
  return candidates;
}
export async function billingWebhookReady(env) {
  try {
    const row = await read(env.DB);
    if (!row) return Boolean(env.STRIPE_WEBHOOK_SECRET);
    const state = meta(row);
    const mode = modeOf(env.STRIPE_SECRET_KEY);
    if (mode !== null && mode !== state.livemode) return false;
    return Boolean(row.secret_ref ? await signingCredential(env, row, row.secret_ref) : !state.completed_at && env.STRIPE_WEBHOOK_SECRET);
  } catch { return false; }
}
// A managed signing secret is only valid for checkout on the same Stripe
// account. Check identity before creating a paid session (not on every read).
export async function billingStripeAccountMatches(env, stripe) {
  const row = await read(env.DB);
  if (!row) return true;
  if (!row.provider_resource_id) return false;
  return await stripeWebhookAccount(stripe) === row.provider_resource_id;
}
function endpointMatches(endpoint, origin, events, mode) {
  if (!endpoint || !validEndpoint(endpoint.id) || typeof endpoint.livemode !== 'boolean' || endpoint.livemode !== mode) return false;
  let url;
  try { url = new URL(endpoint.url); } catch { return false; }
  if (url.origin !== origin || url.protocol !== 'https:' || url.pathname !== PATH || url.username || url.password || url.hash) return false;
  return stripeEndpointMatches(endpoint,{url:url.href,events,livemode:mode,exactEvents:false});
}
async function managementStripe(env,accountId,ref,deps) {
  const management=await accountStripeManagement(env,accountId,ref,deps,OWNER);
  if (env.STRIPE_SECRET_KEY) {
    const billing=(deps.createStripe || createStripe)(env.STRIPE_SECRET_KEY);
    if (modeOf(env.STRIPE_SECRET_KEY)!==management.mode || await stripeWebhookAccount(billing)!==management.stripeAccount) throw new Error('stripe_billing_account_mismatch');
  }
  return management;
}
function publicState(row) {
  if (!row) return { configured:false, phase:'unmanaged' };
  const state = meta(row);
  return { configured:true, endpointId:row.provider_webhook_id, pendingEndpointId:state.pending_endpoint_id || null,
    livemode:state.livemode, phase:state.pending_ref ? (state.verified_at ? 'verified' : 'awaiting_delivery') : state.operation_id ? 'creating' : 'ready',
    verifiedAt:state.verified_at || null, vaultBacked:Boolean(row.secret_ref), credentialMissing:Boolean(state.completed_at && !row.secret_ref) };
}
async function adminStatus(env,accountId,row) {
  return {...publicState(row),credentials:await stripeVaultKeys(env,accountId)};
}

// Routed from the existing Operations auth guard. No arbitrary endpoint URL,
// account selection, plaintext secret or provider request body is accepted.
export async function handleStripeBillingOperations(request, env, accountId, actor, events, deps = {}) {
  const url = new URL(request.url);
  if (!await isAdmin(env.DB, accountId, actor)) return reply({ error:'platform_admin_required' }, 403);
  let row = await read(env.DB);
  if (row && row.account_id !== accountId) return reply({ error:'platform_billing_account_mismatch' }, 403);
  if (request.method === 'GET' && url.pathname === API) return reply(await adminStatus(env, accountId, row));
  if (request.method !== 'POST') return reply({ error:'method_not_allowed' }, 405);
  const blocked = assertMutationGuards(request); if (blocked) return blocked;
  if (request.headers.get('origin') !== url.origin) return reply({ error:'origin_not_allowed' }, 403);
  const action = url.pathname.slice(API.length + 1);
  if (!['rotate','finalize'].includes(action)) return reply({error:'route_not_found'},404);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({error:'invalid_request'},400);
  try {
    if (action === 'rotate') {
      if (row && meta(row).pending_ref) return reply(publicState(row));
      const endpointId = row?.provider_webhook_id || body.endpointId;
      const credentialId = row?.connection_ref || body.credentialId;
      if (!validEndpoint(endpointId) || !validRef(credentialId)) return reply({error:'existing_endpoint_and_vault_key_required'},400);
      const gate = await (deps.stepUp || vaultStepUp)(request,env,accountId,`stripe-billing:rotate:${endpointId}:${credentialId}`,body.passkey);
      if (gate) return reply(gate.body,gate.status);
      if (!row) {
        // Bootstrap from the actual existing Stripe endpoint, keeping the
        // deployment binding active until the replacement is proven.
        if (!env.STRIPE_WEBHOOK_SECRET || !validEndpoint(body.endpointId) || !body.credentialId) return reply({error:'existing_endpoint_and_vault_key_required'},400);
        const {stripe,mode,stripeAccount} = await managementStripe(env,accountId,body.credentialId,deps);
        const endpoint = await stripe.webhookEndpoints.retrieve(body.endpointId);
        const billingMode = modeOf(env.STRIPE_SECRET_KEY);
        if (!endpointMatches(endpoint,url.origin,STRIPE_CREDIT_WEBHOOK_EVENTS,mode) || endpoint.status !== 'enabled' || (billingMode !== null && billingMode !== mode)) return reply({error:'stripe_endpoint_mismatch'},409);
        const state = {managed_by:OWNER,livemode:mode};
        await env.DB.prepare("INSERT OR IGNORE INTO agentsam_webhooks(id,account_id,provider,provider_webhook_id,provider_resource_id,endpoint_url,events_json,connection_ref,status,signature_header,signature_algorithm,direction,metadata_json) VALUES (?,?,'stripe',?,?,?,?,?, 'active','Stripe-Signature','stripe','inbound',?)")
          .bind(ID,accountId,endpoint.id,stripeAccount,endpoint.url,JSON.stringify(events),body.credentialId,JSON.stringify(state)).run();
        row = await read(env.DB);
        if (!row || row.account_id !== accountId) return reply({error:'platform_billing_account_mismatch'},403);
        if (row.provider_webhook_id !== endpointId || row.connection_ref !== credentialId) return reply({error:'rotation_conflict'},409);
      }
      let state = meta(row);
      if (state.pending_ref) return reply(publicState(row));
      if (!state.operation_id) {
        const next=newStripeOperation(state,'rotate');
        if (!await cas(env.DB,row,next)) return reply({error:'rotation_conflict'},409);
        row = await read(env.DB); state = meta(row);
      }
      // Stripe retains idempotency responses for at least 24 hours. Do not
      // recreate an ambiguous endpoint once that recovery window is near.
      if (!rotationWindowOpen(state)) return reply({error:'rotation_reconciliation_required'},409);
      const {stripe,mode,stripeAccount} = await managementStripe(env,accountId,row.connection_ref,deps);
      if (mode !== state.livemode || stripeAccount !== row.provider_resource_id) return reply({error:'stripe_billing_account_mismatch'},409);
      const existing = await stripe.webhookEndpoints.retrieve(row.provider_webhook_id);
      if (!endpointMatches(existing,url.origin,STRIPE_CREDIT_WEBHOOK_EVENTS,mode) || existing.id!==row.provider_webhook_id || existing.url!==row.endpoint_url || existing.status !== 'enabled') return reply({error:'stripe_endpoint_mismatch'},409);
      const replacement = new URL(PATH,url.origin);
      replacement.searchParams.set('rotation',state.operation_id);
      const created=await provisionStripeSigningCredential(env,row,state,{stripe,mode,url:replacement.href,events,purpose:PURPOSE,
        description:'AgentSam platform billing (managed rotation)',actor,deps});
      const next={...state,pending_ref:created.secretRef,pending_endpoint_id:created.endpointId,pending_endpoint_url:created.endpointUrl};
      if (!await cas(env.DB,row,next)) return reply({error:'rotation_conflict'},409);
      return reply(publicState(await read(env.DB)));
    }
    if (!row) return reply({error:'webhook_not_configured'},409);
    const state = meta(row);
    if (!state.pending_ref || !state.pending_endpoint_id || !state.verified_at || body.confirm !== true || body.pendingEndpointId !== state.pending_endpoint_id) return reply({error:'verified_replacement_and_confirmation_required'},409);
    const gate = await (deps.stepUp || vaultStepUp)(request,env,accountId,`stripe-billing:finalize:${row.provider_webhook_id}:${state.pending_endpoint_id}`,body.passkey);
    if (gate) return reply(gate.body,gate.status);
    const {stripe,mode,stripeAccount} = await managementStripe(env,accountId,row.connection_ref,deps);
    if (mode !== state.livemode || stripeAccount !== row.provider_resource_id || !await signingCredential(env,row,state.pending_ref,deps.resolveSecret)) return reply({error:'webhook_secret_unavailable'},503);
    const pending = await stripe.webhookEndpoints.retrieve(state.pending_endpoint_id);
    const previous = await stripe.webhookEndpoints.retrieve(row.provider_webhook_id);
    if (!endpointMatches(pending,url.origin,events,mode) || pending.id!==state.pending_endpoint_id || (state.pending_endpoint_url && pending.url!==state.pending_endpoint_url) || pending.status !== 'enabled' || !endpointMatches(previous,url.origin,STRIPE_CREDIT_WEBHOOK_EVENTS,mode) || previous.id!==row.provider_webhook_id || previous.url!==row.endpoint_url || previous.id === pending.id) return reply({error:'stripe_endpoint_mismatch'},409);
    // Disable, do not delete, so recovery is possible. If the DB promotion
    // fails, the pending secret remains accepted and finalize is retryable.
    await setStripeEndpointDisabled(stripe,previous,true,'agentsam-billing-disable-'+state.operation_id);
    const next = {managed_by:OWNER,livemode:mode,previous_endpoint_id:previous.id,completed_at:Math.floor(Date.now()/1000)};
    if (!await cas(env.DB,row,next,{secretRef:state.pending_ref,endpointId:pending.id,endpointUrl:pending.url})) return reply({error:'rotation_conflict'},409);
    if (row.secret_ref) await deactivateStripeCredential(env,row,row.secret_ref).catch(()=>{});
    return reply(publicState(await read(env.DB)));
  } catch (error) {
    // Never return or log provider payloads (create response contains secret).
    console.warn('stripe_billing_operation_failed',action,stripeFailure(error));
    return reply({error:'stripe_billing_operation_failed'},502);
  }
}
