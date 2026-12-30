import { reserveAcpSpend, recordAcpSpend, getAcpSpend } from './acp-spend-control.js';
import { loadModelFacts } from './model-pricing.js';
import { assertApprovalStepUp } from "./passkeys.js";
import { createAgentControlHttpHandler } from "@inneranimalmedia/agentsam-sdk/acp/http";
import { createD1QueueControl } from "@inneranimalmedia/agentsam-sdk/acp/dependencies";
import { DatabaseAgentControlClient } from "@inneranimalmedia/agentsam-sdk/acp/database-client";
import { authorizeAcpDelegation, prepareAcpChildDispatches } from "./acp-delegation-policy.js";
import { prepareAcpDispatch } from "./acp-execution-host.js";
import { assertMutationGuards } from "./studio-notification-settings.js";
import { emitAnalyticsFact } from "./analytics-service.js";
import { resumeGoogleGmailMcpApproval } from "./google-gmail-mcp.js";

const ROUTE_PREFIX = "/api/agent-control";

/** Why a model call was not admitted, in words the chat can show as they are. */
const RESERVATION_REFUSED = {
  spend_run_unavailable: "This session has ended, so the call was not sent. Start a new chat and try again.",
  spend_limit_exceeded_or_run_unavailable: "This call would pass your per-call or per-session spend limit, or the session has ended. Raise the limit in Settings > Agents > Policy or start a new chat.",
  spend_cost_bound_unavailable: "AgentSam cannot verify a maximum cost for this model yet, so the capped call was not sent. Pick another model or remove the spend limit.",
};

/**
 * Which credential class a request presents. An aak_/brk_ API key is a
 * key principal even when a browser cookie rides along: the cookie must
 * never upgrade a key request into an authenticated human session (that
 * would let a key borrow session authority, e.g. to approve its own work).
 * Only a request without a key bearer can be a session principal.
 */
export function agentControlAuthMode(request) {
  const authorization = request.headers.get("authorization") || "";
  if (/^Bearer\s+(?:aak_|brk_)\S+$/i.test(authorization.trim())) return "key";
  if (request.headers.get("cookie") || /^Bearer\s+\S+$/i.test(authorization.trim())) return "session";
  return "none";
}

function json(body, status) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

/**
 * Host ACP against the authenticated account's canonical D1 rows.
 * Local SQLite remains an explicit development/test adapter, never the
 * production default for this route.
 */
export async function handleAgentControlRequest(request, env, accountId, actorId = accountId, { authenticatedSession = false, providerFetch = fetch } = {}) {
  if (!env?.DB || typeof env.DB.prepare !== "function") {
    return json({ ok: false, error: "agent_control_database_unavailable" }, 503);
  }
  if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) {
    return json({ ok: false, error: "authenticated_account_required" }, 401);
  }

  if (new URL(request.url).pathname === `${ROUTE_PREFIX}/v1/spend-policy` && request.method === 'GET') {
    const policy = await env.DB.prepare('SELECT max_cost_per_call_usd,max_cost_per_session_usd FROM agentsam_account_policy WHERE account_id=?').bind(accountId).first();
    if (!policy) return json({ ok: false, error: 'spend_policy_unavailable' }, 503);
    const modelKey = new URL(request.url).searchParams.get('model_key');
    return json({ ok: true, account_id: accountId, policy, ...(modelKey ? { model: await loadModelFacts(env.DB, modelKey) } : {}) }, 200);
  }

  const spendRoute = new URL(request.url).pathname.match(/^\/api\/agent-control\/v1\/runs\/([^/]+)\/spend(?:\/(reserve|record))?$/);
  if (spendRoute) {
    const runId = decodeURIComponent(spendRoute[1]);
    const action = spendRoute[2] || 'get';
    const refused = (error, fallback, message, status = 409) => json({ ok: false, error: { code: String(error?.code || error?.message || fallback), message } }, status);
    if (action === 'get' && request.method === 'GET') {
      try { return json(await getAcpSpend(env.DB, accountId, runId), 200); }
      catch (error) { return refused(error, 'spend_ledger_unavailable', 'Spend ledger unavailable', 404); }
    }
    if (action !== 'get' && request.method === 'POST') {
      const blocked = assertMutationGuards(request); if (blocked) return blocked;
      if (action === 'reserve') {
        try { return json(await reserveAcpSpend(env.DB, accountId, runId, await request.json()), 201); }
        catch (error) { return refused(error, 'spend_reservation_failed', RESERVATION_REFUSED[error?.code || error?.message] || 'Model spend reservation refused'); }
      }
      try { return json(await recordAcpSpend(env.DB, accountId, runId, await request.json()), 201); }
      catch (error) { return refused(error, 'spend_observation_failed', 'Model spend observation refused'); }
    }
  }

  const queueControl = createD1QueueControl(env.DB, {
    environment: env.AGENTSAM_ENVIRONMENT || "production",
    leaseOwner: "agentsam-control-plane",
  });
  const control = new DatabaseAgentControlClient({
    database: env.DB,
    kind: "cloudflare-d1",
    accountId,
    actorId,
    queueControl,
    requireAccount: true,
    onTimeout: async ({ run, event, errorCode, createdAt }) => {
      const startedAt = Number(run.started_at_unix ?? run.created_at_unix ?? createdAt);
      const durationMs = run.started_at_unix == null
        ? null
        : Math.max(0, Math.trunc((createdAt - startedAt) * 1000));

      return emitAnalyticsFact(env, accountId, {
        event_kind: "runtime",
        domain: "agent_run",
        operation: "timeout",
        outcome: "timed_out",
        run_id: run.id,
        source_client: run.source_client || "agentsam-acp",
        source_table: "agentsam_agent_run_event",
        source_id: event?.event_id || null,
        model_key: run.model_key || null,
        duration_ms: durationMs,
        error_code: errorCode,
        failure_origin: "runtime",
        dedup_key: `run:${run.id}:timed_out`,
        created_at_unix: createdAt,
        dimensions: {
          mode: run.mode || null,
          surface: run.surface || null,
          public_status: "timed_out",
          storage_status: "failed",
        },
        metrics: {
          event_seq: event?.seq ?? null,
        },
      });
    },
  });

  const url = new URL(request.url);
  const route = url.pathname.slice(ROUTE_PREFIX.length);
  const dispatch = route.match(/^\/v1\/runs\/([^/]+)\/dispatch$/);
  if (request.method === 'POST' && dispatch) {
    const blocked=assertMutationGuards(request); if(blocked)return blocked;
    try { return json(await prepareAcpDispatch(env,accountId,decodeURIComponent(dispatch[1])),202); }
    catch(error){return json({ok:false,error:error?.code||'acp_dispatch_failed'},409);}
  }
  const prepare = result => prepareAcpChildDispatches(result, runId => prepareAcpDispatch(env,accountId,runId));
  const start=control.start.bind(control),spawn=control.spawn.bind(control),requestApproval=control.requestApproval.bind(control);
  const decideApproval=control.decideApproval.bind(control);
  control.decideApproval=async (id,input)=>{
    const approvalId=String(id||'').trim();
    // Approval decisions are human session acts. An API-key principal must
    // never decide any approval — launch or tool — including approvals its
    // own runs requested (no self-approval), with or without a cookie.
    if(!authenticatedSession)throw Object.assign(new Error('approval_decision_requires_account_session'),{code:'forbidden',status:403});
    if(assertMutationGuards(request))throw Object.assign(new Error('approval_decision_request_rejected'),{code:'forbidden',status:403});
    // Re-check policy on approval, not only when the original request was made.
    if(input?.decision==='approved'){
      const row=await env.DB.prepare("SELECT j.master_run_id,j.cost_cap_usd FROM agentsam_approval_queue a JOIN agentsam_spawn_job j ON j.id=json_extract(a.metadata_json,'$.spawn_job_id') AND j.account_id=a.account_id WHERE a.id=? AND a.account_id=?").bind(approvalId,accountId).first();
      if(row)await authorizeAcpDelegation(env.DB,accountId,row.master_run_id,{cost_cap_usd:row.cost_cap_usd});
    }
    // High-risk approvals need a passkey assertion for this exact row.
    const {passkey,...decisionInput}=input||{};
    const existingDecision=await env.DB.prepare("SELECT status FROM agentsam_approval_queue WHERE id=? AND account_id=?").bind(approvalId,accountId).first();
    // A retry of an already recorded decision is not a new approval. The
    // canonical decision function rejects conflicting/expired decisions.
    if(!['denied','rejected'].includes(decisionInput.decision)&&existingDecision?.status!=='approved')await assertApprovalStepUp(request,env,accountId,approvalId,passkey);
    const decided=await decideApproval(approvalId,decisionInput);
    if(decided?.spawn)decided.spawn=await prepare(decided.spawn);
    // Provider-managed MCP approvals (Google Gmail) resume the provider's own input_required state
    // with the exact enum choice the user made; the approval row itself stays the single authority.
    const meta=decided?.approval?.metadata;
    if(meta?.provider_action==='google_gmail_mcp'&&!decided.idempotent){
      const providerResult=await resumeGoogleGmailMcpApproval(env,accountId,meta,input?.decision,input?.provider_choice||input?.choice,providerFetch);
      return {...decided,provider_result:providerResult};
    }
    return decided?.spawn?{...decided,spawn:await prepare(decided.spawn)}:decided;
  };
  // A client-driven session root is executed by its caller: never prepared for runtime dispatch.
  control.start=async input=>{ const started=await start(input); return input?.client_driven===true ? started : prepare(started); };
  control.spawn=async (id,input={})=>{
    const decision=await authorizeAcpDelegation(env.DB,accountId,id,input);
    return prepare(await spawn(id,{...input,requires_approval:decision.requires_approval || input.requires_approval===true || input.requiresApproval===true}));
  };
  control.requestApproval=async input=>{
    if(String(input?.id||'').trim().startsWith('appr_acp_')||String(input?.tool_call_id||input?.toolCallId||'').trim().startsWith('acp-launch:'))throw Object.assign(new Error('reserved_acp_approval_identity'),{code:'forbidden',status:403});
    return requestApproval(input);
  };

  const handler = createAgentControlHttpHandler({
    control,
    service: "agentsam-control-plane",
  });
  if (!url.pathname.startsWith(ROUTE_PREFIX)) {
    return json({ ok: false, error: "route_not_found" }, 404);
  }
  url.pathname = url.pathname.slice(ROUTE_PREFIX.length) || "/";
  return handler(new Request(url, request));
}


