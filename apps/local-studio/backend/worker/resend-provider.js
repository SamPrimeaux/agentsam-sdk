import { createResendEmailAdapter } from "@inneranimalmedia/agentsam-communications";
import { resolveAccountProviderCredential } from "./provider-credential-runtime.js";

const decode = (value) => {
  try {
    const parsed = JSON.parse(String(value || "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const validEmail = (value) => {
  const email = String(value || "").trim();
  return email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email);
};

async function loadResendInstallation(env, accountId) {
  if (!accountId) throw Object.assign(new Error("authenticated_account_required"), { code: "authenticated_account_required" });
  return env.DB.prepare(
    `SELECT i.enabled, i.setup_status, i.secret_ref, i.config_json
       FROM agentsam_plugin_installations i
       JOIN agentsam_plugins p ON p.id = i.plugin_id
      WHERE i.account_id = ? AND p.plugin_key = 'resend' AND i.instance_key = 'default'
      LIMIT 1`,
  ).bind(accountId).first();
}

function senderFromInstallation(installation) {
  const config = decode(installation?.config_json);
  const sender = String(config.email_sender?.from_email || config.from_email || "").trim().toLowerCase();
  return validEmail(sender) ? sender : "";
}

export async function resolveResendNotificationConnection(env, accountId, {
  resolveCredential = resolveAccountProviderCredential,
} = {}) {
  const installation = await loadResendInstallation(env, accountId);
  if (!installation || Number(installation.enabled) !== 1 || installation.setup_status !== "connected" || !installation.secret_ref) {
    throw Object.assign(new Error("resend_not_connected"), { code: "resend_not_connected" });
  }

  const from = senderFromInstallation(installation);
  if (!from) throw Object.assign(new Error("resend_sender_not_configured"), { code: "resend_sender_not_configured" });

  const recipient = await env.DB.prepare(
    `SELECT COALESCE(NULLIF(notification_email, ''), email) AS email
       FROM accounts WHERE id = ? AND status = 'active' LIMIT 1`,
  ).bind(accountId).first();
  const to = String(recipient?.email || "").trim().toLowerCase();
  if (!validEmail(to)) throw Object.assign(new Error("notification_email_not_configured"), { code: "notification_email_not_configured" });

  const credential = await resolveCredential(env, accountId, {
    provider: "resend",
    kind: "provider_api_key",
    credentialId: installation.secret_ref,
  });
  if (!credential?.value) throw Object.assign(new Error("resend_credential_missing"), { code: "resend_credential_missing" });

  return { accountId, credentialId: installation.secret_ref, apiKey: credential.value, from, to };
}

export async function resolveResendEmailConnection(env, accountId, {
  resolveCredential = resolveAccountProviderCredential,
} = {}) {
  const installation = await loadResendInstallation(env, accountId);
  if (!installation || Number(installation.enabled) !== 1 || installation.setup_status !== "connected" || !installation.secret_ref) {
    throw Object.assign(new Error("resend_not_connected"), { code: "resend_not_connected" });
  }
  const credential = await resolveCredential(env, accountId, {
    provider: "resend",
    kind: "provider_api_key",
    credentialId: installation.secret_ref,
  });
  if (!credential?.value) throw Object.assign(new Error("resend_credential_missing"), { code: "resend_credential_missing" });
  return { accountId, credentialId: installation.secret_ref, apiKey: credential.value };
}

export async function resolveResendWebhookSecret(env, accountId, channel, {
  resolveCredential = resolveAccountProviderCredential,
} = {}) {
  if (!["inbound", "outbound"].includes(channel)) {
    throw Object.assign(new Error("resend_webhook_channel_invalid"), { code: "resend_webhook_channel_invalid" });
  }
  const installation = await loadResendInstallation(env, accountId);
  if (!installation || Number(installation.enabled) !== 1 || !installation.secret_ref) {
    throw Object.assign(new Error("resend_not_connected"), { code: "resend_not_connected" });
  }
  const config = decode(installation.config_json);
  const credentialId = String(config.resend_webhook_secret_refs?.[channel] || "").trim();
  if (!credentialId) {
    throw Object.assign(new Error("resend_webhook_secret_unconfigured"), { code: "resend_webhook_secret_unconfigured" });
  }
  const credential = await resolveCredential(env, accountId, {
    provider: "resend", kind: "app_secret", purpose: "webhook_signing_secret", credentialId,
  });
  if (!credential?.value) {
    throw Object.assign(new Error("resend_webhook_secret_unavailable"), { code: "resend_webhook_secret_unavailable" });
  }
  return { accountId, credentialId, secret: credential.value };
}

/** True when this installation can mail its users itself, whatever they have connected. */
export const platformMailReady = env => Boolean(String(env?.RESEND_API_KEY || "").trim());

/**
 * The installation's own mail service. Brand and From address come from the company record
 * for this host. It only writes to the account's sign-in address: the separate alert address
 * is not verified, and this key must never mail a stranger.
 */
export async function resolvePlatformNotificationConnection(env, accountId, { origin = "" } = {}) {
  if (!platformMailReady(env)) throw Object.assign(new Error("platform_mail_not_configured"), { code: "platform_mail_not_configured" });
  const account = await env.DB.prepare("SELECT email FROM accounts WHERE id=? AND status='active' LIMIT 1").bind(accountId).first();
  const to = String(account?.email || "").trim().toLowerCase();
  if (!validEmail(to)) throw Object.assign(new Error("notification_email_not_configured"), { code: "notification_email_not_configured" });
  let host = "";
  try { host = new URL(origin).hostname.toLowerCase(); } catch { /* background work has no request host */ }
  const rows = await env.DB.prepare("SELECT name,support_email,meta_json FROM company WHERE COALESCE(support_email,'')<>? ORDER BY created_at").bind("").all();
  const companies = (rows.results || []).map(row => ({ ...row, meta: decode(row.meta_json) }));
  const company = companies.find(row => host && Array.isArray(row.meta.hosts) && row.meta.hosts.includes(host)) ||
    companies.find(row => row.meta.portal === "local-studio") || companies[0];
  const from = String(company?.support_email || "").trim().toLowerCase();
  if (!validEmail(from)) throw Object.assign(new Error("platform_sender_not_configured"), { code: "platform_sender_not_configured" });
  const name = String(company.name || "").replace(/[\r\n<>"]/g, "").trim();
  return { accountId, apiKey: String(env.RESEND_API_KEY).trim(), from: name ? `${name} <${from}>` : from, to, provider: "platform" };
}

/**
 * Mail an account notification. An account's own Resend is used when it is connected; otherwise,
 * or when Resend definitely refused that message, the installation sends it. An unclear outcome
 * (timeout, 5xx) is never repeated through the other sender, so nobody gets the same mail twice.
 */
export async function sendResendNotification(env, input, options = {}) {
  let connection;
  try {
    connection = await resolveResendNotificationConnection(env, input.accountId, options);
  } catch (error) {
    if (!platformMailReady(env)) throw error;
  }
  if (connection) {
    try {
      return await sendThrough(connection, input, options);
    } catch (error) {
      if (!platformMailReady(env) || !/^provider_http_(400|401|403|422)$/.test(String(error?.code))) throw error;
    }
  }
  return sendThrough(await resolvePlatformNotificationConnection(env, input.accountId, options), input, options);
}

async function sendThrough(connection, {
  accountId, subject, text, html = "", context = {}, purpose = "agent.notify",
}, { fetchImpl = fetch } = {}) {
  const adapter = createResendEmailAdapter({ getApiKey: async () => connection.apiKey, fetchImpl });
  const result = await adapter.send({
    message: {
      from: connection.from,
      to: [connection.to],
      subject,
      ...(text ? { text } : {}),
      ...(html ? { html } : {}),
    },
    context: { ...context, accountId },
    meta: { purpose },
  });
  if (!result.ok) throw Object.assign(new Error(result.code || "resend_send_failed"), { code: result.code || "resend_send_failed" });
  return { ok: true, provider: connection.provider || "resend", recipient_scope: "account_notification", id: result.id };
}

/** Verify an account's selected API key and its configured From-domain. */
export async function testResendProviderConnection(env, accountId, secretId, {
  fetchImpl = fetch,
  resolveCredential = resolveAccountProviderCredential,
} = {}) {
  const row = await env.DB.prepare(
    `SELECT id, service_name, metadata_json FROM user_secrets
      WHERE id = ? AND account_id = ? AND is_active = 1 LIMIT 1`,
  ).bind(secretId, accountId).first();
  if (!row) return { statusCode: 404, body: { ok: false, error: "not_found" } };
  if (String(row.service_name || "").toLowerCase() !== "resend") {
    return { statusCode: 400, body: { ok: false, error: "provider_test_not_supported", provider: row.service_name } };
  }

  let metadata = decode(row.metadata_json);
  try {
    const installation = await loadResendInstallation(env, accountId);
    if (!installation || Number(installation.enabled) !== 1 || installation.secret_ref !== row.id) {
      throw Object.assign(new Error("resend_connection_not_selected"), { code: "resend_connection_not_selected", status: 409 });
    }
    const from = senderFromInstallation(installation);
    if (!from) throw Object.assign(new Error("resend_sender_not_configured"), { code: "resend_sender_not_configured", status: 409 });

    const credential = await resolveCredential(env, accountId, {
      provider: "resend", kind: "provider_api_key", credentialId: row.id,
    });
    if (!credential?.value) throw Object.assign(new Error("provider_credential_missing"), { code: "provider_credential_missing", status: 409 });

    const response = await fetchImpl("https://api.resend.com/domains", {
      method: "GET",
      headers: { authorization: `Bearer ${credential.value}` },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error(response.status === 401 || response.status === 403 ? "provider_credential_rejected" : `provider_http_${response.status}`), {
        code: response.status === 401 || response.status === 403 ? "provider_credential_rejected" : `provider_http_${response.status}`,
        status: response.status,
      });
    }

    const domain = from.split("@").pop();
    const verified = (Array.isArray(payload?.data) ? payload.data : []).find((item) =>
      String(item?.name || "").toLowerCase() === domain && String(item?.status || "").toLowerCase() === "verified",
    );
    if (!verified) throw Object.assign(new Error("resend_sender_domain_not_verified"), { code: "resend_sender_domain_not_verified", status: 409 });

    metadata.validation_status = "connected";
    metadata.validated_at = Math.floor(Date.now() / 1000);
    delete metadata.last_validation_error;
    await env.DB.prepare(
      "UPDATE user_secrets SET metadata_json = ?, updated_at = unixepoch() WHERE id = ? AND account_id = ?",
    ).bind(JSON.stringify(metadata), row.id, accountId).run();
    await env.DB.prepare(
      `UPDATE agentsam_plugin_installations SET setup_status = 'connected', health_status = 'healthy',
          last_error_code = NULL, last_error_message = NULL, updated_at = unixepoch()
        WHERE account_id = ? AND secret_ref = ?
          AND plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'resend' LIMIT 1)`,
    ).bind(accountId, row.id).run();
    return { statusCode: 200, body: { ok: true, provider: "resend", status: "connected", domain } };
  } catch (error) {
    const code = String(error?.code || "provider_connection_failed").slice(0, 100);
    const status = error?.status === 401 || error?.status === 403 ? "auth_error" : "degraded";
    metadata.validation_status = status;
    metadata.validated_at = Math.floor(Date.now() / 1000);
    metadata.last_validation_error = code;
    await env.DB.prepare(
      "UPDATE user_secrets SET metadata_json = ?, updated_at = unixepoch() WHERE id = ? AND account_id = ?",
    ).bind(JSON.stringify(metadata), row.id, accountId).run();
    await env.DB.prepare(
      `UPDATE agentsam_plugin_installations SET setup_status = 'configured', health_status = ?,
          last_error_code = ?, last_error_message = 'Resend connection validation failed', updated_at = unixepoch()
        WHERE account_id = ? AND secret_ref = ?
          AND plugin_id = (SELECT id FROM agentsam_plugins WHERE plugin_key = 'resend' LIMIT 1)`,
    ).bind(status, code, accountId, row.id).run();
    const statusCode = error?.status === 401 || error?.status === 403 ? 401 : error?.status === 409 ? 409 : 502;
    return { statusCode, body: { ok: false, provider: "resend", status, error: code } };
  }
}
