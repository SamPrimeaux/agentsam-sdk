import {
  stripeKeyMode, validStripeSigningSecret, stripeWebhookAccount, createStripeManagedEndpoint,
  stripeEndpointMatches, setStripeEndpointDisabled, validStripeEndpointId,
} from '@inneranimalmedia/agentsam-payments';
import { createStripe } from './stripe-client.js';
import { resolveAccountProviderCredential, storeAccountProviderSecret } from './provider-credential-runtime.js';

export { stripeKeyMode, validStripeSigningSecret, stripeWebhookAccount, stripeEndpointMatches, setStripeEndpointDisabled, validStripeEndpointId };
export const validCredentialRef = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export const stripeMetadata = row => JSON.parse(row.metadata_json);
export const rotationWindowOpen = state => Number.isSafeInteger(state.started_at) && Math.floor(Date.now()/1000)-state.started_at <= 20*3600;
export const newStripeOperation = (state,kind) => ({...state,operation_kind:kind,operation_id:crypto.randomUUID(),started_at:Math.floor(Date.now()/1000)});

export async function stripeVaultKeys(env, accountId) {
  const { results } = await env.DB.prepare("SELECT id,secret_name FROM user_secrets WHERE account_id=? AND lower(service_name)='stripe' AND kind='provider_key' AND is_active=1 AND (expires_at IS NULL OR expires_at>unixepoch()) ORDER BY secret_name")
    .bind(accountId).all();
  return (results || []).map(row => ({id:row.id,label:row.secret_name}));
}

// No host API key fallback; every invocation has an explicit account and
// account-owned connection. Caller owns authorization and selects purpose.
export async function accountStripeManagement(env, accountId, ref, deps={}, actor='stripe-webhook-operations') {
  if (!validCredentialRef(ref)) throw new Error('stripe_credential_required');
  const credential = await (deps.resolveSecret || resolveAccountProviderCredential)(env,accountId,{
    provider:'stripe',kind:'provider_api_key',credentialId:ref,actor,
  });
  const key = credential?.value;
  if (!/^rk_(?:live|test)_[A-Za-z0-9]+$/.test(key || '')) throw new Error('restricted_stripe_key_required');
  const stripe = (deps.createStripe || createStripe)(key);
  return {stripe,mode:stripeKeyMode(key),stripeAccount:await stripeWebhookAccount(stripe)};
}

export async function resolveStripeSigningCredential(env,row,ref,purpose,deps={},actor='stripe-webhook-operations') {
  if (!ref) return null;
  const credential = await (deps.resolveSecret || resolveAccountProviderCredential)(env,row.account_id,{
    provider:'stripe',kind:'app_secret',purpose,credentialId:ref,actor,
  });
  return validStripeSigningSecret(credential?.value) ? credential.value : null;
}

// Store and verify the new secret, never expose it from the host operation.
export async function provisionStripeSigningCredential(env,row,state,{stripe,mode,url,events,purpose,description,actor,deps={}}) {
  const endpoint = await createStripeManagedEndpoint(stripe,{
    url,events,livemode:mode,operationId:state.operation_id,description,
    idempotencyKey:'agentsam-stripe-webhook-'+state.operation_id,
  });
  const stored = await (deps.storeSecret || storeAccountProviderSecret)(env,row.account_id,{
    provider:'stripe',secretName:purpose+':'+state.operation_id,value:endpoint.secret,kind:'app_secret',purpose,
    description,actor,
  });
  if (!stored?.credentialId || await resolveStripeSigningCredential(env,row,stored.credentialId,purpose,deps,actor) !== endpoint.secret) {
    throw new Error('webhook_secret_store_failed');
  }
  return {endpointId:endpoint.id,endpointUrl:endpoint.url,secretRef:stored.credentialId};
}

export async function stripeWebhookCAS(db,row,next,fields={}) {
  const field = (key,existing) => Object.hasOwn(fields,key) ? fields[key] : existing;
  const result = await db.prepare("UPDATE agentsam_webhooks SET metadata_json=?,secret_ref=?,provider_webhook_id=?,provider_resource_id=?,endpoint_url=?,connection_ref=?,events_json=?,status=?,updated_at_unix=unixepoch() WHERE id=? AND account_id=? AND provider='stripe' AND direction='inbound' AND metadata_json=? AND secret_ref IS ? AND status=?")
    .bind(JSON.stringify(next),field('secretRef',row.secret_ref),field('endpointId',row.provider_webhook_id),
      field('stripeAccount',row.provider_resource_id),field('endpointUrl',row.endpoint_url),field('connectionRef',row.connection_ref),
      field('eventsJson',row.events_json),field('status',row.status),row.id,row.account_id,row.metadata_json,row.secret_ref,row.status).run();
  return Number(result?.meta?.changes) === 1;
}
export async function recordStripeReplacementProof(env,row,pendingRef) {
  if (!pendingRef) return;
  await env.DB.prepare("UPDATE agentsam_webhooks SET metadata_json=json_set(metadata_json,'$.verified_at',unixepoch()),last_verified_at_unix=unixepoch(),last_event_at_unix=unixepoch(),updated_at_unix=unixepoch() WHERE id=? AND account_id=? AND json_extract(metadata_json,'$.pending_ref')=? AND json_extract(metadata_json,'$.verified_at') IS NULL")
    .bind(row.id,row.account_id,pendingRef).run();
}
export async function deactivateStripeCredential(env,row,ref) {
  if (!ref) return;
  await env.DB.prepare("UPDATE user_secrets SET is_active=0,updated_at=unixepoch() WHERE id=? AND account_id=?").bind(ref,row.account_id).run();
}
