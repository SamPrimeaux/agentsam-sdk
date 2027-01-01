import { createStripe, stripeFailure } from './stripe-client.js';
import { resolveAccountProviderCredential, storeAccountProviderSecret } from './provider-credential-runtime.js';
import { assertMutationGuards } from './studio-notification-settings.js';
import { vaultStepUp } from './passkeys.js';

// This singleton is a host-owned billing route, not a customer webhook. The
// existing webhook registry provides the durable CAS and account ownership.
const ID = 'awh_platform_stripe_billing';
const PROVIDER = 'stripe';
const OWNER = 'stripe-platform-billing';
const PURPOSE = 'platform_billing_webhook';
const PATH = '/api/webhooks/stripe';
const API = '/api/operations/webhooks/stripe-billing';
const validSecret = value => /^whsec_[A-Za-z0-9]{16,256}$/.test(value || '');
const validEndpoint = value => typeof value === 'string' && /^we_[A-Za-z0-9]{1,100}$/.test(value);
const validRef = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });
const meta = row => JSON.parse(row.metadata_json);
const modeOf = key => /^(?:sk|rk)_live_/.test(key || '') ? true : /^(?:sk|rk)_test_/.test(key || '') ? false : null;

async function read(db) {
  return db.prepare("SELECT * FROM agentsam_webhooks WHERE id=? AND provider='stripe' AND direction='inbound' AND json_extract(metadata_json,'$.managed_by')=?")
    .bind(ID, OWNER).first();
}
async function cas(db, row, next, fields = {}) {
  const result = await db.prepare("UPDATE agentsam_webhooks SET metadata_json=?,secret_ref=?,provider_webhook_id=?,endpoint_url=?,status=?,updated_at_unix=unixepoch() WHERE id=? AND account_id=? AND metadata_json=? AND secret_ref IS ?")
    .bind(JSON.stringify(next), fields.secretRef ?? row.secret_ref, fields.endpointId ?? row.provider_webhook_id, fields.endpointUrl ?? row.endpoint_url,
      fields.status ?? row.status, ID, row.account_id, row.metadata_json, row.secret_ref).run();
  return Number(result?.meta?.changes) === 1;
}
async function isAdmin(db, accountId, actor) {
  if (!accountId || !actor) return false;
  const result = await db.prepare("SELECT u.is_superadmin,m.role FROM auth_users u JOIN account_memberships m ON m.user_id=u.id WHERE u.id=? AND u.status='active' AND m.account_id=? AND m.status='active' LIMIT 1")
    .bind(actor, accountId).first();
  return Number(result?.is_superadmin) === 1 && ['owner','admin'].includes(String(result?.role).toLowerCase());
}
async function signingCredential(env, row, ref, resolve = resolveAccountProviderCredential) {
  if (!ref) return null;
  const credential = await resolve(env, row.account_id, { provider: PROVIDER, kind: 'app_secret', purpose: PURPOSE, credentialId: ref, actor: OWNER });
  return validSecret(credential?.value) ? credential.value : null;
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
      await env.DB.prepare("UPDATE agentsam_webhooks SET metadata_json=json_set(metadata_json,'$.verified_at',unixepoch()),last_verified_at_unix=unixepoch(),updated_at_unix=unixepoch() WHERE id=? AND account_id=? AND json_extract(metadata_json,'$.pending_ref')=? AND json_extract(metadata_json,'$.verified_at') IS NULL")
        .bind(ID, row.account_id, state.pending_ref).run();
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
  const account = await stripe.accounts.retrieve(null);
  return account?.id === row.provider_resource_id;
}
function endpointMatches(endpoint, origin, events, mode) {
  if (!endpoint || !validEndpoint(endpoint.id) || typeof endpoint.livemode !== 'boolean' || endpoint.livemode !== mode) return false;
  let url;
  try { url = new URL(endpoint.url); } catch { return false; }
  if (url.origin !== origin || url.protocol !== 'https:' || url.pathname !== PATH || url.username || url.password || url.hash) return false;
  return Array.isArray(endpoint.enabled_events) && events.every(event => endpoint.enabled_events.includes(event) || endpoint.enabled_events.includes('*'));
}
async function managementStripe(env, accountId, ref, deps) {
  const credential = await (deps.resolveSecret || resolveAccountProviderCredential)(env, accountId, {
    provider: PROVIDER, kind: 'provider_api_key', credentialId: ref, actor: OWNER,
  });
  const key = credential?.value;
  if (!/^rk_(?:live|test)_[A-Za-z0-9]+$/.test(key || '')) throw new Error('restricted_stripe_key_required');
  const stripe = (deps.createStripe || createStripe)(key);
  const account = await stripe.accounts.retrieve(null);
  if (!/^acct_[A-Za-z0-9]+$/.test(account?.id || '')) throw new Error('stripe_account_unverified');
  const billingMode = modeOf(env.STRIPE_SECRET_KEY);
  if (env.STRIPE_SECRET_KEY) {
    const billing = (deps.createStripe || createStripe)(env.STRIPE_SECRET_KEY);
    const billingAccount = await billing.accounts.retrieve(null);
    if (billingMode !== modeOf(key) || billingAccount?.id !== account.id) throw new Error('stripe_billing_account_mismatch');
  }
  return { stripe, mode: modeOf(key), stripeAccount:account.id };
}
function publicState(row) {
  if (!row) return { configured:false, phase:'unmanaged' };
  const state = meta(row);
  return { configured:true, endpointId:row.provider_webhook_id, pendingEndpointId:state.pending_endpoint_id || null,
    livemode:state.livemode, phase:state.pending_ref ? (state.verified_at ? 'verified' : 'awaiting_delivery') : state.operation_id ? 'creating' : 'ready',
    verifiedAt:state.verified_at || null, vaultBacked:Boolean(row.secret_ref), credentialMissing:Boolean(state.completed_at && !row.secret_ref) };
}
async function adminStatus(env, accountId, row) {
  const keys = await env.DB.prepare("SELECT id,secret_name FROM user_secrets WHERE account_id=? AND lower(service_name)='stripe' AND kind='provider_key' AND is_active=1 AND (expires_at IS NULL OR expires_at>unixepoch()) ORDER BY secret_name")
    .bind(accountId).all();
  return { ...publicState(row), credentials:(keys.results || []).map(key => ({ id:key.id, label:key.secret_name })) };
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
        if (!endpointMatches(endpoint,url.origin,events,mode) || endpoint.status !== 'enabled' || (billingMode !== null && billingMode !== mode)) return reply({error:'stripe_endpoint_mismatch'},409);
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
        const next = {...state,operation_id:crypto.randomUUID(),started_at:Math.floor(Date.now()/1000)};
        if (!await cas(env.DB,row,next)) return reply({error:'rotation_conflict'},409);
        row = await read(env.DB); state = meta(row);
      }
      // Stripe retains idempotency responses for at least 24 hours. Do not
      // recreate an ambiguous endpoint once that recovery window is near.
      if (Math.floor(Date.now()/1000)-state.started_at > 20*3600) return reply({error:'rotation_reconciliation_required'},409);
      const {stripe,mode,stripeAccount} = await managementStripe(env,accountId,row.connection_ref,deps);
      if (mode !== state.livemode || stripeAccount !== row.provider_resource_id) return reply({error:'stripe_billing_account_mismatch'},409);
      const existing = await stripe.webhookEndpoints.retrieve(row.provider_webhook_id);
      if (!endpointMatches(existing,url.origin,events,mode) || existing.status !== 'enabled') return reply({error:'stripe_endpoint_mismatch'},409);
      const replacement = new URL(PATH,url.origin);
      replacement.searchParams.set('rotation',state.operation_id);
      const created = await stripe.webhookEndpoints.create({url:replacement.toString(),enabled_events:events,connect:false,
        description:'AgentSam platform billing (managed rotation)',metadata:{agentsam_rotation:state.operation_id}},
        {idempotencyKey:'agentsam-billing-webhook-'+state.operation_id});
      if (!endpointMatches(created,url.origin,events,mode) || created.url !== replacement.toString() || created.status !== 'enabled' || !validSecret(created.secret)) return reply({error:'stripe_replacement_not_proven'},502);
      const stored = await (deps.storeSecret || storeAccountProviderSecret)(env,accountId,{provider:PROVIDER,secretName:'platform-billing-webhook:'+state.operation_id,
        value:created.secret,kind:'app_secret',purpose:PURPOSE,description:'Managed Stripe billing webhook signing secret',actor});
      if (!stored?.credentialId || await signingCredential(env,row,stored.credentialId,deps.resolveSecret) !== created.secret) return reply({error:'webhook_secret_store_failed'},503);
      const next = {...state,pending_ref:stored.credentialId,pending_endpoint_id:created.id};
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
    if (!endpointMatches(pending,url.origin,events,mode) || pending.status !== 'enabled' || !endpointMatches(previous,url.origin,events,mode) || previous.id === pending.id) return reply({error:'stripe_endpoint_mismatch'},409);
    // Disable, do not delete, so recovery is possible. If the DB promotion
    // fails, the pending secret remains accepted and finalize is retryable.
    if (previous.status !== 'disabled') {
      const disabled = await stripe.webhookEndpoints.update(previous.id,{disabled:true},{idempotencyKey:'agentsam-billing-disable-'+state.operation_id});
      if (disabled.status !== 'disabled') return reply({error:'stripe_disable_not_proven'},502);
    }
    const next = {managed_by:OWNER,livemode:mode,previous_endpoint_id:previous.id,completed_at:Math.floor(Date.now()/1000)};
    if (!await cas(env.DB,row,next,{secretRef:state.pending_ref,endpointId:pending.id,endpointUrl:pending.url})) return reply({error:'rotation_conflict'},409);
    if (row.secret_ref) await env.DB.prepare("UPDATE user_secrets SET is_active=0,updated_at=unixepoch() WHERE id=? AND account_id=?").bind(row.secret_ref,accountId).run().catch(()=>{});
    return reply(publicState(await read(env.DB)));
  } catch (error) {
    // Never return or log provider payloads (create response contains secret).
    console.warn('stripe_billing_operation_failed',action,stripeFailure(error));
    return reply({error:'stripe_billing_operation_failed'},502);
  }
}
