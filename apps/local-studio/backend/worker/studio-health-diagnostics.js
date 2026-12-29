/**
 * Authenticated health diagnostics (bridge key or session).
 *
 * Extracted from index.js so the gate/response behavior is testable without
 * importing the full Worker (which pulls in the Nitro build output).
 * Dependencies are injected by the caller; this module owns no auth logic
 * of its own — requireStudioBridgeKey remains the gate.
 */
import { resolveCloudflareProviderClient } from './cloudflare-plugin-oauth.js';
import { probeStudioBindings } from './studio-binding-diagnostics.js';

export async function handleHealthDiagnostics(request, env, {
  requireStudioBridgeKey,
  sessionUser,
  allowBindingProbes,
  probeHyperdrive,
  appId,
  importVaultMasterKey,
  resolveCloudflareOAuthClient,
  json,
}) {
  const gate = await requireStudioBridgeKey(request, env, { requiredScope: "health.diagnostics.read" });
  const sid = await sessionUser();
  if (!gate.ok && !sid) {
    return json({ ok: false, error: gate.error || "unauthorized" }, gate.status || 401);
  }
  let d1 = false;
  try {
    if (env.DB && typeof env.DB.prepare === "function") {
      await env.DB.prepare("SELECT 1 AS ok").first();
      d1 = true;
    }
  } catch {
    d1 = false;
  }
  let vaultKey = false;
  let vaultKeyError = null;
  try {
    await importVaultMasterKey(env.VAULT_MASTER_KEY);
    vaultKey = true;
  } catch (err) {
    vaultKeyError = String(err?.message || err).slice(0, 120);
  }
  // Local Studio does not depend on or health-probe a separate IAM Worker.
  const inneranimalmedia = {
    configured: false,
    healthy: false,
    status: "not_required",
    checked_at: Math.floor(Date.now() / 1000),
  };
  const probeRequested=new URL(request.url).searchParams.get('bindings')==='1';
  if(probeRequested && !gate.ok && !(await allowBindingProbes?.())) {
    return json({ok:false,error:'platform_binding_probe_requires_operator'},403);
  }
  const bindingDiagnostics=probeRequested?await probeStudioBindings(env,{d1,probeHyperdrive}):null;
  const cloudflareRegistration=await resolveCloudflareProviderClient(env).catch(()=>null);
  return json({
    ok: true,
    ...(bindingDiagnostics?{binding_diagnostics:bindingDiagnostics}:{}),
    app: appId,
    worker: "agentsam-sdk",
    d1,
    /** Binding name on this Worker — not a separate env var. */
    d1_binding: "DB",
    database: "inneranimalmedia-business",
    vault_key: vaultKey,
    vault_key_error: vaultKeyError,
    service_auth: {
      agentsam_bridge: Boolean(env.AGENTSAM_BRIDGE_KEY),
    },
    identity: {
      inneranimalmedia: inneranimalmedia.healthy,
      oauth: inneranimalmedia,
    },
    connections: {
      cloudflare: {
        configured: Boolean(cloudflareRegistration && resolveCloudflareOAuthClient(env,{clientId:cloudflareRegistration.clientId}).productionReady),
      },
    },
  });
}
