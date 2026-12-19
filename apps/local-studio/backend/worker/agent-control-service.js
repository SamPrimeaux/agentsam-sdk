import { createAgentControlHttpHandler } from "@inneranimalmedia/agentsam-sdk/acp/http";
import { createD1QueueControl } from "@inneranimalmedia/agentsam-sdk/acp/dependencies";
import { DatabaseAgentControlClient } from "@inneranimalmedia/agentsam-sdk/acp/database-client";
import { prepareAcpDispatch } from "./acp-execution-host.js";
import { assertMutationGuards } from "./studio-notification-settings.js";
import { emitAnalyticsFact } from "./analytics-service.js";
import { resumeGoogleGmailMcpApproval } from "./google-gmail-mcp.js";

const ROUTE_PREFIX = "/api/agent-control";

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
  const prepare = async result => {
    const runIds=[...new Set([result?.run_id,result?.child_run_id,...(result?.child_run_ids||[])].filter(Boolean))];
    if(!runIds.length)return result;
    const dispatches=await Promise.all(runIds.map(async runId=>{
      try{return {run_id:runId,...await prepareAcpDispatch(env,accountId,runId)};}
      catch(error){return {run_id:runId,status:'blocked',error:error?.code||'acp_dispatch_unavailable'};}
    }));
    return {...result,dispatch:dispatches[0],dispatches};
  };
  const start=control.start.bind(control),spawn=control.spawn.bind(control),requestApproval=control.requestApproval.bind(control);
  const decideApproval=control.decideApproval.bind(control);
  control.decideApproval=async (id,input)=>{
    const approvalId=String(id||'').trim();
    const launch=approvalId.startsWith('appr_acp_')||await env.DB.prepare("SELECT e.event_id FROM agentsam_agent_run_event e JOIN agentsam_agent_run r ON r.id=e.run_id WHERE r.account_id=? AND e.event_type='run.dispatch_requested' AND json_extract(e.evidence_json,'$.approval_id')=? LIMIT 1").bind(accountId,approvalId).first();
    if(launch&&!authenticatedSession)throw Object.assign(new Error('acp_launch_requires_account_session'),{code:'forbidden',status:403});
    if(launch&&assertMutationGuards(request))throw Object.assign(new Error('acp_launch_request_rejected'),{code:'forbidden',status:403});
    const decided=await decideApproval(approvalId,input);
    // Provider-managed MCP approvals (Google Gmail) resume the provider's own input_required state
    // with the exact enum choice the user made; the approval row itself stays the single authority.
    const meta=decided?.approval?.metadata;
    if(meta?.provider_action==='google_gmail_mcp'&&!decided.idempotent){
      const providerResult=await resumeGoogleGmailMcpApproval(env,accountId,meta,input?.decision,input?.provider_choice||input?.choice,providerFetch);
      return {...decided,provider_result:providerResult};
    }
    return decided?.spawn?{...decided,spawn:await prepare(decided.spawn)}:decided;
  };
  control.start=async input=>prepare(await start(input));
  control.spawn=async (id,input)=>prepare(await spawn(id,input));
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
