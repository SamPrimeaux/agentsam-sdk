export async function writeVaultSecret(env, accountId, body, confirm, {json, sealVaultRow, audit, last4, vaultAction, STUDIO_VAULT_ACTOR}) {
  // Registry IDs are credential namespaces, not model-routing aliases.
  const service = String(body.service_name || body.service || "").trim().toLowerCase();
  const replaceId = String(body.replace_id || "").trim();
  const name = String(body.secret_name || body.name || "").trim();
  const value = String(body.value || body.secret || "").trim();
  const secretType = String(body.secret_type || "api_key").trim();
  if (!["api_key","password","token","credential","certificate","custom"].includes(secretType)) return json({ok:false,error:"vault_secret_type_invalid"},400);
  const description = body.description ? String(body.description).slice(0, 500) : null;
  const kind =
    String(body.kind || "").trim() === "credential_bundle" || secretType === "credential"
      ? "credential_bundle"
      : "provider_key";

  if (!service || !name || name.length > 100) return json({ ok: false, error: "service_and_secret_name_required" }, 400);
  if (!value || value.length < 8) return json({ ok: false, error: "value too short" }, 400);
  const known = await env.DB.prepare(
    "SELECT kind, metadata_json FROM agentsam_service_registry WHERE service_name = ?",
  ).bind(service).first();
  if (!known) return json({ ok: false, error: "provider_not_available" }, 400);
  let serviceMetadata = {};
  try { serviceMetadata = JSON.parse(String(known.metadata_json || "{}")); } catch { serviceMetadata = {}; }
  if (serviceMetadata.credential_storage === "agentsam_api_credentials" || serviceMetadata.credential_kind === "agentsam_api_credential") {
    return json({ ok: false, error: "use_agentsam_api_credential_manager" }, 409);
  }
  // Internal infrastructure registry rows (tunnels, VPC, ExecOS, sandbox,
  // go-worker) are inventory, not key providers: never mint user secrets
  // against them just because a registry row exists.
  if (serviceMetadata.internal === true || serviceMetadata.credential_storage === "none") {
    return json({ ok: false, error: "service_not_a_credential_provider" }, 409);
  }

  const existing = await env.DB.prepare(
    "SELECT id, kind, secret_type, is_active, secret_value_encrypted, metadata_json FROM user_secrets WHERE account_id = ? AND secret_name = ? AND service_name = ?",
  ).bind(accountId, name, service).first();
  if (!replaceId && existing) return json({ok:false,error:"vault_secret_exists"}, 409);
  if (replaceId && (!existing || existing.id !== replaceId || Number(existing.is_active) !== 1)) {
    return json({ok:false,error:"vault_secret_identity_conflict"}, 409);
  }
  let metadata = {};
  if (existing) {
    if (existing.kind !== kind || existing.secret_type !== secretType) {
      return json({ok:false,error:"vault_secret_kind_conflict"}, 409);
    }
    try { metadata = JSON.parse(existing.metadata_json || "{}") || {}; } catch { return json({ok:false,error:"vault_secret_metadata_invalid"},409); }
    if (typeof metadata !== "object" || Array.isArray(metadata)) return json({ok:false,error:"vault_secret_metadata_invalid"},409);
    if (metadata.purpose || metadata.resource_scope) return json({ok:false,error:"vault_secret_managed_rotation_required"}, 409);
    const refused = await confirm(vaultAction.replace(service, name), body.passkey);
    if (refused) return json(refused.body, refused.status);
  }
  const sealed = await sealVaultRow(env, {accountId, service, name, value});
  const ciphertext = sealed.ciphertext;
  const id = existing?.id || ("usec_" + crypto.randomUUID().replace(/-/g, "").slice(0,20));
  const now = Math.floor(Date.now() / 1000);
  delete metadata.validation_status;
  delete metadata.validated_at;
  delete metadata.last_validation_error;
  const nextMetadata = JSON.stringify({...metadata, key_version:sealed.keyVersion, crypto_format:sealed.format,
    aad_bound:true, source:metadata.source || STUDIO_VAULT_ACTOR, kind, last4:last4(value)});
  // Create-only, or compare-and-swap exact row after the owner approved rotation.
  const stored = existing
    ? await env.DB.prepare(
      "UPDATE user_secrets SET secret_value_encrypted=?, description=?, updated_at=?, metadata_json=? WHERE id=? AND account_id=? AND service_name=? AND secret_name=? AND is_active=1 AND secret_value_encrypted=? AND (secret_value_encrypted NOT LIKE 'asrust:%' OR ? LIKE 'asrust:v1:%')"
    ).bind(ciphertext,description,now,nextMetadata,id,accountId,service,name,existing.secret_value_encrypted,ciphertext).run()
    : await env.DB.prepare(
      "INSERT INTO user_secrets (id,account_id,secret_name,secret_value_encrypted,secret_type,kind,description,service_name,is_active,created_at,updated_at,metadata_json) VALUES (?,?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(account_id,secret_name,service_name) DO NOTHING"
    ).bind(id,accountId,name,ciphertext,secretType,kind,description,service,now,now,nextMetadata).run();
  if (stored?.meta?.changes !== 1) return json({ok:false,error:existing?"vault_secret_changed":"vault_secret_exists"},409);
  await audit(env, {
    secret_id:id, account_id:accountId, event_type:existing?"rotated":"created",
    new_last4:last4(value), notes:"service="+service,
  });

  return json({
    ok: true,
    id,
    vault_item_id: id,
    service,
    name,
    crypto_format: sealed.format,
    last4: last4(value),
  });
}

