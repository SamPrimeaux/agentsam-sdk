import { stripeFailure } from './stripe-client.js';
import { vaultStepUp } from './passkeys.js';
import {
  accountStripeManagement, stripeVaultKeys, stripeMetadata, stripeWebhookCAS, newStripeOperation, rotationWindowOpen,
  stripeEndpointMatches, validStripeEndpointId, validCredentialRef, provisionStripeSigningCredential,
  resolveStripeSigningCredential, setStripeEndpointDisabled, deactivateStripeCredential,
} from './stripe-webhook-runtime.js';

export const MERCHANT_STRIPE_PURPOSE = 'merchant_stripe_webhook';
const PATH = '/api/webhooks/inbound/';
const reply = (data,status=200) => Response.json(data,{status,headers:{'cache-control':'private, no-store'}});
const clean = value => typeof value === 'string' ? value.trim() : '';
const read = (env,accountId,id) => env.DB.prepare("SELECT * FROM agentsam_webhooks WHERE id=? AND account_id=? AND provider='stripe' AND direction='inbound' AND json_extract(metadata_json,'$.managed_by')='webhook-operations' LIMIT 1").bind(id,accountId).first();
const eventsOf = row => JSON.parse(row.events_json);
const normalizedEvents = values => Array.isArray(values) && values.length > 0 && values.length <= 100
  && values.every(value => typeof value === 'string' && /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/.test(value) && value.length<=100)
  ? [...new Set(values)] : null;
const conflicts = () => reply({error:'rotation_conflict'},409);
const acceptableURL = (url,id,origin) => {
  try {const parsed=new URL(url);return parsed.protocol==='https:' && parsed.origin===origin && parsed.pathname===PATH+id && !parsed.username && !parsed.password && !parsed.hash;}
  catch{return false;}
};
function stateView(row) {
  const state=stripeMetadata(row), managed=state.stripe_managed===true;
  return {
    id:row.id, managed, endpointId:row.provider_webhook_id || null, stripeAccount:row.provider_resource_id || null,
    livemode:typeof state.livemode==='boolean'?state.livemode:null, status:row.status,
    secretConfigured:Boolean(row.secret_ref), lastVerifiedAt:row.last_verified_at_unix || null, events:eventsOf(row),
    phase:!managed?'unmanaged':state.operation_kind==='provision'?'creating':state.operation_kind==='rotate'
      ? state.pending_ref?(state.verified_at?'verified':'awaiting_replacement_delivery'):'creating_replacement'
      : state.operation_kind?'updating':row.status==='pending'?'awaiting_delivery':'ready',
    pendingEndpointId:state.pending_endpoint_id || null, verifiedAt:state.verified_at || null,
    controlAction:state.operation_kind && !['provision','rotate'].includes(state.operation_kind)?state.operation_kind:null,
    targetEvents:state.target_events || null,
  };
}
async function status(env,row) {
  return {...stateView(row),credentials:await stripeVaultKeys(env,row.account_id)};
}
async function boundManagement(env,row,deps,actor) {
  const management=await accountStripeManagement(env,row.account_id,row.connection_ref,deps,actor);
  if (management.stripeAccount!==row.provider_resource_id || management.mode!==stripeMetadata(row).livemode) throw new Error('stripe_account_mismatch');
  return management;
}
function endpointExpected(row,mode,events=eventsOf(row)) {
  return {url:row.endpoint_url,events,livemode:mode};
}
const clearOperation = state => {
  const next={...state};
  for (const key of ['operation_kind','operation_id','started_at','pending_ref','pending_endpoint_id','pending_endpoint_url','verified_at','target_events']) delete next[key];
  return next;
};

// Invoked only after the existing account owner/admin membership guard. This
// route can never receive the platform billing singleton or a caller-selected
// account/URL. The generic receiver id remains the workflow/dedupe identity.
export async function handleMerchantStripeWebhook(request,env,accountId,actor,row,parts,deps={}) {
  if (row.account_id!==accountId || row.provider!=='stripe' || row.signature_algorithm!=='stripe' || stripeMetadata(row).managed_by!=='webhook-operations') return reply({error:'webhook_not_found'},404);
  const action=parts[2] || '';
  const url=new URL(request.url);
  if (request.method==='GET' && !action) return reply(await status(env,row));
  if (request.method!=='POST' || !['provision','adopt','rotate','finalize','pause','resume','retire','update-events'].includes(action)) return reply({error:'method_not_allowed'},405);
  if (request.headers.get('origin')!==url.origin) return reply({error:'origin_not_allowed'},403);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({error:'json_content_type_required'},415);
  if (!acceptableURL(row.endpoint_url,row.id,url.origin) || row.status==='retired') return reply({error:'stripe_endpoint_mismatch'},409);
  const body=await request.json().catch(()=>null);
  if (!body || typeof body!=='object' || Array.isArray(body)) return reply({error:'invalid_request'},400);
  let state=stripeMetadata(row);
  let managed=state.stripe_managed===true;
  try {
    // Explicitly bind an existing receiver to a provider account, or provision
    // a new endpoint. Never adopt a global billing route or an arbitrary URL.
    if (!managed) {
      if (!['provision','adopt'].includes(action) || !validCredentialRef(body.credentialId)) return reply({error:'stripe_credential_required'},400);
      const events=normalizedEvents(body.events ?? eventsOf(row));
      if (!events) return reply({error:'stripe_events_required'},400);
      if (action==='provision' && (row.status!=='pending' || row.secret_ref || row.provider_webhook_id)) return reply({error:'stripe_existing_endpoint_requires_adoption'},409);
      if (action==='adopt' && (!row.secret_ref || !row.last_verified_at_unix || row.status!=='active' || !validStripeEndpointId(body.endpointId))) return reply({error:'stripe_verified_manual_endpoint_required'},409);
      const gate=await (deps.stepUp || vaultStepUp)(request,env,accountId,`stripe-webhook:${action}:${row.id}:${body.credentialId}:${action==='adopt'?body.endpointId:''}:${events.join(',')}`,body.passkey);
      if (gate) return reply(gate.body,gate.status);
      const {stripe,mode,stripeAccount}=await accountStripeManagement(env,accountId,body.credentialId,deps,actor);
      let next={...state,stripe_managed:true,livemode:mode};
      const fields={connectionRef:body.credentialId,stripeAccount,eventsJson:JSON.stringify(events)};
      if (action==='adopt') {
        const endpoint=await stripe.webhookEndpoints.retrieve(body.endpointId);
        if (!stripeEndpointMatches(endpoint,endpointExpected(row,mode,events)) || endpoint.id!==body.endpointId || endpoint.status!=='enabled') return reply({error:'stripe_endpoint_mismatch'},409);
        next={...next,current_secret_kind:'manual'};
        fields.endpointId=endpoint.id;
        if (!await stripeWebhookCAS(env.DB,row,next,fields)) return conflicts();
        return reply(await status(env,await read(env,accountId,row.id)));
      }
      next=newStripeOperation(next,'provision');
      if (!await stripeWebhookCAS(env.DB,row,next,fields)) return conflicts();
      row=await read(env,accountId,row.id); state=stripeMetadata(row); managed=true;
    } else {
      if (action==='adopt') return reply({error:'stripe_already_managed'},409);
      if (action==='provision' && state.operation_kind!=='provision') return reply(await status(env,row));
      if (action==='rotate' && state.pending_ref) return reply(await status(env,row));
      if (action==='finalize' && (!state.pending_ref || !state.verified_at || body.confirm!==true || body.pendingEndpointId!==state.pending_endpoint_id)) return reply({error:'verified_replacement_and_confirmation_required'},409);
      if (state.operation_kind && state.operation_kind!==action && !(action==='finalize' && state.operation_kind==='rotate')) return reply({error:'stripe_operation_in_progress'},409);
      if (action==='retire' && body.confirm!==true) return reply({error:'stripe_retirement_confirmation_required'},409);
      if (action==='rotate' && row.status!=='active') return reply({error:'stripe_receiver_not_active'},409);
      if (action==='update-events' && !normalizedEvents(body.events)) return reply({error:'stripe_events_required'},400);
      const targetEvents=action==='update-events'?(state.target_events || normalizedEvents(body.events)):null;
      const proof=action==='finalize'?state.pending_endpoint_id:action==='update-events'?targetEvents.join(','):'',
        binding=`stripe-webhook:${action}:${row.id}:${row.provider_webhook_id||row.connection_ref}:${proof}`;
      const gate=await (deps.stepUp || vaultStepUp)(request,env,accountId,binding,body.passkey);
      if (gate) return reply(gate.body,gate.status);
      if (!state.operation_kind && ['rotate','pause','resume','retire','update-events'].includes(action)) {
        let next=newStripeOperation(state,action);
        if (targetEvents) next.target_events=targetEvents;
        if (!await stripeWebhookCAS(env.DB,row,next)) return conflicts();
        row=await read(env,accountId,row.id);state=stripeMetadata(row);
      }
    }
    const {stripe,mode}=await boundManagement(env,row,deps,actor);
    if (action==='provision' || action==='rotate') {
      if (!rotationWindowOpen(state)) return reply({error:'rotation_reconciliation_required'},409);
      const events=normalizedEvents(eventsOf(row));
      if (!events) return reply({error:'stripe_events_required'},400);
      if (action==='rotate') {
        const old=await stripe.webhookEndpoints.retrieve(row.provider_webhook_id);
        if (!stripeEndpointMatches(old,endpointExpected(row,mode,events)) || old.id!==row.provider_webhook_id || old.status!=='enabled') return reply({error:'stripe_endpoint_mismatch'},409);
      }
      const replacement=new URL(row.endpoint_url);
      if (action==='rotate') replacement.searchParams.set('rotation',state.operation_id);
      const created=await provisionStripeSigningCredential(env,row,state,{stripe,mode,url:replacement.href,events,
        purpose:MERCHANT_STRIPE_PURPOSE,description:'AgentSam merchant webhook',actor,deps});
      if (action==='provision') {
        const next={...clearOperation(state),current_secret_kind:'managed'};
        if (!await stripeWebhookCAS(env.DB,row,next,{secretRef:created.secretRef,endpointId:created.endpointId,endpointUrl:created.endpointUrl,status:'pending'})) return conflicts();
      } else {
        const next={...state,pending_ref:created.secretRef,pending_endpoint_id:created.endpointId,pending_endpoint_url:created.endpointUrl};
        if (!await stripeWebhookCAS(env.DB,row,next)) return conflicts();
      }
      return reply(await status(env,await read(env,accountId,row.id)));
    }
    if (action==='finalize') {
      if (!state.pending_ref || !state.verified_at || !acceptableURL(state.pending_endpoint_url,row.id,url.origin)
        || !await resolveStripeSigningCredential(env,row,state.pending_ref,MERCHANT_STRIPE_PURPOSE,deps,actor)) return reply({error:'webhook_secret_unavailable'},503);
      const old=await stripe.webhookEndpoints.retrieve(row.provider_webhook_id);
      const replacement=await stripe.webhookEndpoints.retrieve(state.pending_endpoint_id);
      if (!stripeEndpointMatches(old,endpointExpected(row,mode)) || old.id!==row.provider_webhook_id ||
          !stripeEndpointMatches(replacement,{url:state.pending_endpoint_url,events:eventsOf(row),livemode:mode})
          || replacement.id!==state.pending_endpoint_id || replacement.id===old.id || replacement.status!=='enabled') return reply({error:'stripe_endpoint_mismatch'},409);
      await setStripeEndpointDisabled(stripe,old,true,'agentsam-stripe-disable-'+state.operation_id);
      const next={...clearOperation(state),current_secret_kind:'managed',previous_endpoint_id:old.id,completed_at:Math.floor(Date.now()/1000)};
      if (!await stripeWebhookCAS(env.DB,row,next,{secretRef:state.pending_ref,endpointId:replacement.id,endpointUrl:replacement.url,status:'active'})) return conflicts();
      await deactivateStripeCredential(env,row,row.secret_ref).catch(()=>{});
      return reply(await status(env,await read(env,accountId,row.id)));
    }
    // Provider control actions have durable state too: concurrent opposing
    // mutations cannot race Stripe and local status. Retry uses same key.
    if (!rotationWindowOpen(state)) return reply({error:'rotation_reconciliation_required'},409);
    const endpoint=await stripe.webhookEndpoints.retrieve(row.provider_webhook_id);
    const targetEvents=state.target_events;
    const matchesCurrent=stripeEndpointMatches(endpoint,endpointExpected(row,mode));
    const matchesTarget=action==='update-events' && stripeEndpointMatches(endpoint,endpointExpected(row,mode,targetEvents));
    if ((!matchesCurrent && !matchesTarget) || endpoint.id!==row.provider_webhook_id) return reply({error:'stripe_endpoint_mismatch'},409);
    const fields={};
    if (action==='update-events') {
      if (!matchesTarget) {
        const updated=await stripe.webhookEndpoints.update(endpoint.id,{enabled_events:targetEvents},{idempotencyKey:'agentsam-stripe-events-'+state.operation_id});
        if (!stripeEndpointMatches(updated,endpointExpected(row,mode,targetEvents)) || updated.id!==endpoint.id) return reply({error:'stripe_endpoint_update_not_proven'},502);
      }
      fields.eventsJson=JSON.stringify(targetEvents);
    } else {
      await setStripeEndpointDisabled(stripe,endpoint,action!=='resume','agentsam-stripe-status-'+state.operation_id);
      fields.status=action==='retire'?'retired':action==='pause'?'disabled':row.last_verified_at_unix?'active':'pending';
    }
    if (!await stripeWebhookCAS(env.DB,row,clearOperation(state),fields)) return conflicts();
    if (action==='retire') await deactivateStripeCredential(env,row,row.secret_ref).catch(()=>{});
    return reply(await status(env,await read(env,accountId,row.id)));
  } catch (error) {
    console.warn('merchant_stripe_webhook_operation_failed',action,stripeFailure(error));
    const code=['restricted_stripe_key_required','stripe_account_mismatch','stripe_account_unverified','stripe_credential_required','webhook_secret_store_failed','stripe_replacement_not_proven'].includes(error?.message)?error.message:'stripe_webhook_operation_failed';
    return reply({error:code},502);
  }
}
