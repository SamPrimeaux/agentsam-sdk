import { storeAccountProviderSecret } from "./provider-credential-runtime.js";

const validEmail = (value) => {
  const email = String(value || "").trim();
  return email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email);
};

function decode(value) {
  try {
    const parsed = JSON.parse(String(value || "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function storeResendWebhookSecrets(env, accountId, config, body, storeSecret, actor) {
  const refs = { ...(config.resend_webhook_secret_refs || {}) };
  const replaced = [];
  for (const channel of ["inbound", "outbound"]) {
    const value = String(body[`${channel}_webhook_secret`] || "").trim();
    if (!value) continue;
    if (value.length < 16) throw Object.assign(new Error("resend_webhook_secret_too_short"), { code: "resend_webhook_secret_too_short" });
    const stored = await storeSecret(env, accountId, {
      provider: "resend",
      secretName: `resend:webhook:${channel}:${crypto.randomUUID()}`,
      value,
      kind: "app_secret",
      secretType: "token",
      purpose: "webhook_signing_secret",
      description: `Resend ${channel} webhook signing secret`,
      actor: actor || "agentsam:provider-connection",
    });
    const credentialId = String(stored?.credentialId || stored?.id || "").trim();
    if (!credentialId) throw Object.assign(new Error("resend_webhook_secret_store_failed"), { code: "resend_webhook_secret_store_failed" });
    if (refs[channel] && refs[channel] !== credentialId) replaced.push(refs[channel]);
    refs[channel] = credentialId;
  }
  if (Object.keys(refs).length) config.resend_webhook_secret_refs = refs;
  return { refs, replaced };
}

async function deactivateVaultCredential(env, accountId, credentialId) {
  const id = String(credentialId || "").trim();
  if (!id) return;
  await env.DB.prepare(
    "UPDATE user_secrets SET is_active=0,updated_at=unixepoch() WHERE id=? AND account_id=? AND is_active=1 AND service_name='resend' AND kind='credential_bundle' AND json_extract(metadata_json,'$.purpose')='webhook_signing_secret'",
  ).bind(id, accountId).run();
}

const result = (body, statusCode = 200) => ({ body, statusCode });

/** Select an account-owned provider credential for the default plugin installation. */
export async function selectProviderConnection(env, accountId, provider, body = {}, dependencies = {}) {
  const providerKey = String(provider || "").trim().toLowerCase();
  const credentialId = String(body.credential_id || body.connection_id || "").trim();
  if (!providerKey || !credentialId) return result({ ok: false, error: "provider_and_credential_required" }, 400);

  const credential = await env.DB.prepare(
    `SELECT id, secret_name FROM user_secrets
      WHERE id = ? AND account_id = ? AND service_name = ? AND is_active = 1 AND kind = 'provider_key' AND secret_type IN ('api_key','token')
        AND (expires_at IS NULL OR expires_at > unixepoch())
      LIMIT 1`,
  ).bind(credentialId, accountId, providerKey).first();
  if (!credential) return result({ ok: false, error: "provider_credential_not_found" }, 404);
  if (providerKey === "cloudflare" && credential.secret_name === "CLOUDFLARE_BASIN_SQL_TOKEN") {
    return result({ ok: false, error: "basin_credential_is_purpose_scoped", action: "Use Test to validate Basin SQL. Analytics selects this named credential automatically." }, 400);
  }

  const plugin = await env.DB.prepare(
    "SELECT id FROM agentsam_plugins WHERE LOWER(plugin_key) = ? LIMIT 1",
  ).bind(providerKey).first();
  if (!plugin?.id) return result({ ok: false, error: "provider_plugin_not_registered" }, 404);

  const installation = await env.DB.prepare(
    `SELECT id, config_json FROM agentsam_plugin_installations
      WHERE plugin_id = ? AND account_id = ? AND instance_key = 'default' LIMIT 1`,
  ).bind(plugin.id, accountId).first();
  const config = decode(installation?.config_json);

  let webhookSecretState = { refs: config.resend_webhook_secret_refs || {}, replaced: [] };
  if (providerKey === "resend") {
    const fromEmail = String(body.from_email || config.email_sender?.from_email || "").trim().toLowerCase();
    if (!validEmail(fromEmail)) return result({ ok: false, error: "resend_sender_email_required" }, 400);
    config.email_sender = {
      ...(config.email_sender && typeof config.email_sender === "object" ? config.email_sender : {}),
      from_email: fromEmail,
    };
    webhookSecretState = await storeResendWebhookSecrets(
      env, accountId, config, body, dependencies.storeSecret || storeAccountProviderSecret, body.actor,
    );
  }
  const configJson = JSON.stringify(config);

  if (installation?.id) {
    await env.DB.prepare(
      `UPDATE agentsam_plugin_installations
          SET secret_ref = ?, enabled = 1, setup_status = 'configured', health_status = 'unknown',
              config_json = ?, last_error_code = NULL, last_error_message = NULL, updated_at = unixepoch()
        WHERE id = ? AND account_id = ?`,
    ).bind(credential.id, configJson, installation.id, accountId).run();
  } else {
    // Selecting a provider connection is the explicit install/enable action.
    await env.DB.prepare(
      `INSERT INTO agentsam_plugin_installations
         (account_id, plugin_id, instance_key, enabled, setup_status, secret_ref, resource_scope_json, composer_visible, settings_visible, config_json)
       VALUES (?, ?, 'default', 1, 'configured', ?, '{}', 1, 1, ?)
       ON CONFLICT(account_id, plugin_id, instance_key) DO UPDATE SET
         secret_ref = excluded.secret_ref, enabled = 1, setup_status = 'configured',
         config_json = excluded.config_json, health_status = 'unknown', updated_at = unixepoch()`,
    ).bind(accountId, plugin.id, credential.id, configJson).run();
  }

  for (const oldRef of webhookSecretState.replaced) {
    await deactivateVaultCredential(env, accountId, oldRef);
  }

  return result({
    ok: true,
    provider: providerKey,
    credential_id: credential.id,
    selected: true,
    installed: true,
    ...(providerKey === "resend" ? {
      sender_email: config.email_sender.from_email,
      webhook_secrets: {
        inbound_configured: Boolean(webhookSecretState.refs.inbound),
        outbound_configured: Boolean(webhookSecretState.refs.outbound),
      },
    } : {}),
  });
}
