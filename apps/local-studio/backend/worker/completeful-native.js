import { executeCompletefulTool } from "../../../ecommerce-cms-agentsam/backend/agentsam/completeful-tools.js";
import {
  assertCompletefulMutationAllowed,
  completefulRequest,
} from "../../../ecommerce-cms-agentsam/backend/completeful/client.js";
import { executeCompletefulProviderTool } from "../../../../packages/providers/completeful/src/tools.js";
import {
  createAccountProviderCredentialResolver,
  storeAccountProviderSecret,
} from "./provider-credential-runtime.js";

function clean(value) { return value == null ? "" : String(value).trim(); }

function requiredString(input, key) {
  const value = clean(input?.[key]);
  if (!value) throw new Error(`completeful_${key}_required`);
  return value;
}

function bodyOf(input, omit = []) {
  const excluded = new Set(["idempotency_key", "idempotencyKey", ...omit]);
  const source = input?.body && typeof input.body === "object" && !Array.isArray(input.body)
    ? input.body
    : input;
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    throw new Error("completeful_request_body_required");
  }
  return Object.fromEntries(Object.entries(source).filter(([key]) => !excluded.has(key)));
}

function providerClient(env) {
  return {
    request: (method, path, options) => completefulRequest(env, method, path, options),
    assertMutationAllowed: () => assertCompletefulMutationAllowed(env),
  };
}

function providerInvocation(args, options, toolKey, { allowExternalOrderId = false, body = null } = {}) {
  const context = options.context || {};
  const explicit = clean(context.idempotencyKey || context.toolCallId || args?.idempotency_key || args?.idempotencyKey);
  if (!explicit && allowExternalOrderId && clean(body?.external_order_id)) return {};
  const idempotencyKey = explicit || invocationIdempotencyKey(args, { ...options, toolKey });
  return { id: idempotencyKey, idempotencyKey };
}

function redactProviderSecrets(value) {
  if (Array.isArray(value)) return value.map(redactProviderSecrets);
  if (!value || typeof value !== "object") return value;
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (/secret|token/i.test(key)) continue;
    output[key] = redactProviderSecrets(child);
  }
  return output;
}

function webhookSecretName(shopId, topic) {
  return `webhook:${clean(shopId)}:${clean(topic)}`.slice(0, 240);
}

async function findProviderWebhook(env, accountId, shopId, topic) {
  return env.DB.prepare(
    `SELECT id, account_id, provider, provider_webhook_id, provider_resource_id,
            endpoint_url, events_json, connection_ref, secret_ref, status
       FROM agentsam_webhooks
      WHERE account_id = ? AND provider = 'completeful'
        AND provider_resource_id = ?
        AND status != 'retired'
        AND EXISTS (
          SELECT 1 FROM json_each(agentsam_webhooks.events_json) AS registered_event
          WHERE registered_event.value = ?
        )
      ORDER BY updated_at_unix DESC LIMIT 1`,
  ).bind(accountId, shopId, topic).first();
}

function webhookEventsOf(value) {
  try {
    const events = typeof value === 'string' ? JSON.parse(value || '[]') : value;
    return Array.isArray(events) ? events.map((item) => clean(item)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

async function saveProviderWebhook(env, input) {
  const existing = input.id
    ? await env.DB.prepare(
      `SELECT id, events_json FROM agentsam_webhooks WHERE id = ? AND account_id = ? LIMIT 1`,
    ).bind(input.id, input.accountId).first()
    : input.providerWebhookId
      ? await env.DB.prepare(
        `SELECT id, events_json FROM agentsam_webhooks
          WHERE account_id = ? AND provider = 'completeful' AND provider_webhook_id = ? LIMIT 1`,
      ).bind(input.accountId, input.providerWebhookId).first()
      : await findProviderWebhook(env, input.accountId, input.resourceId, input.topic);
  const id = existing?.id || input.id || `awh_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const events = [...new Set([...webhookEventsOf(existing?.events_json), input.topic])];
  const metadata = JSON.stringify({
    source: 'agentsam-provider-runtime',
    ...(input.metadata || {}),
  });

  if (existing?.id) {
    await env.DB.prepare(
      `UPDATE agentsam_webhooks SET
         connection_ref = ?, provider_webhook_id = COALESCE(?, provider_webhook_id),
         provider_resource_id = ?, endpoint_url = ?, secret_ref = ?, status = 'active',
         events_json = ?, metadata_json = ?, last_error_code = NULL,
         last_error_message = NULL, updated_at_unix = unixepoch()
       WHERE id = ? AND account_id = ?`,
    ).bind(
      input.connectionRef || null, input.providerWebhookId || null, input.resourceId,
      input.endpointUrl, input.secretRef, JSON.stringify(events), metadata, id, input.accountId,
    ).run();
  } else {
    await env.DB.prepare(
      `INSERT INTO agentsam_webhooks (
         id, account_id, provider, connection_ref, provider_webhook_id,
         provider_resource_id, endpoint_url, secret_ref, status, events_json,
         metadata_json, created_at_unix, updated_at_unix
       ) VALUES (?, ?, 'completeful', ?, ?, ?, ?, ?, 'active', ?, ?, unixepoch(), unixepoch())`,
    ).bind(
      id, input.accountId, input.connectionRef || null, input.providerWebhookId || null,
      input.resourceId, input.endpointUrl, input.secretRef, JSON.stringify(events), metadata,
    ).run();
  }
  return findProviderWebhook(env, input.accountId, input.resourceId, input.topic);
}

async function ensureWebhook(env, args, options) {
  const accountId = clean(options.accountId);
  if (!accountId) throw new Error("authenticated_account_required");
  const shopId = requiredString(args, "shop_id");
  const url = requiredString(args, "url");
  const topic = requiredString(args, "topic");
  const parsedUrl = new URL(url);
  if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password) {
    throw new Error("completeful_webhook_https_url_required");
  }

  const local = await findProviderWebhook(env, accountId, shopId, topic);
  const secretName = webhookSecretName(shopId, topic);
  const resolver = createAccountProviderCredentialResolver(env, accountId, {
    actor: "provider:webhook-ensure",
  });
  let credential = local?.secret_ref
    ? await resolver.resolve({
      provider: "completeful", kind: "app_secret", purpose: "webhook_signing",
      credentialId: local.secret_ref,
    })
    : null;
  if (!credential) credential = await resolver.resolve({
    provider: "completeful", kind: "app_secret", purpose: "webhook_signing", secretName,
  });

  if (!credential?.value || !credential.credentialId) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const signingSecret = `whsec_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    const stored = await storeAccountProviderSecret(env, accountId, {
      provider: "completeful",
      secretName,
      value: signingSecret,
      secretType: "token",
      kind: "app_secret",
      purpose: "webhook_signing",
      resourceScope: `${shopId}:${topic}`,
      description: `Completeful webhook signing secret · ${topic}`,
      actor: "provider:webhook-ensure",
    });
    credential = { value: signingSecret, credentialId: stored.credentialId };
  }

  // Reuse the portable provider adapter for the actual remote ensure. It owns
  // the Completeful endpoint contract, topic conflict check and write gate;
  // the host only supplies the Vault-resolved signing secret and idempotency.
  const providerResult = await executeCompletefulProviderTool(
    providerClient(env),
    "completeful.webhook.ensure",
    { shop_id: shopId, url, topic },
    { ...providerInvocation(args, options, "completeful_webhook_ensure"), webhookSecret: credential.value },
  );
  const output = providerResult?.output || {};
  const webhook = output.webhook || {};
  const saved = await saveProviderWebhook(env, {
    id: local?.id,
    accountId,
    connectionRef: options.connectionId,
    resourceId: shopId,
    topic,
    endpointUrl: url,
    providerWebhookId: webhook.id || webhook.webhook_id || null,
    secretRef: credential.credentialId,
    metadata: providerResult.metadata || {},
  });

  return {
    ok: true,
    provider: "completeful",
    operation: "webhooks.ensure",
    ...output,
    webhook: redactProviderSecrets(webhook),
    registry_id: saved?.id || local?.id || null,
    provider_meta: providerResult.metadata?.provider_meta || null,
  };
}

function invocationIdempotencyKey(input, options = {}) {
  const context = options.context || {};
  const explicit = clean(context.idempotencyKey || context.toolCallId || input?.idempotency_key || input?.idempotencyKey);
  if (explicit) return explicit;
  const runId = clean(context.agentRunId || context.runId);
  const callIndex = Number.isInteger(context.callIndex) ? context.callIndex : null;
  if (runId && callIndex !== null) {
    return `agentsam:${runId}:${clean(options.toolKey)}:${callIndex}`.slice(0, 240);
  }
  throw new Error("completeful_idempotency_required");
}

/**
 * Execute the AgentSam Completeful tools through the same host client used by
 * Product Studio. CAPP_KEY is injected from the authenticated account Vault by
 * plugin-registry; this module never reads a Worker-wide customer API key.
 */
export async function executeCompletefulNative(env, tool, args = {}, options = {}) {
  if (!clean(env?.CAPP_KEY)) throw new Error("completeful_credential_missing");
  const operation = clean(tool?.handler_config?.operation || tool?.handler_key).toLowerCase();
  const curatedOperations = new Set([
    "status", "shops.list", "shops.refresh", "shops.select",
    "catalog.list", "catalog.get", "catalog.read", "catalog.semantic",
    "catalog.search", "catalog.sync", "webhooks.list",
  ]);
  if (curatedOperations.has(operation)) {
    return executeCompletefulTool(env, tool, args);
  }

  const invocationOptions = { ...options, toolKey: tool?.tool_key || operation };
  switch (operation) {
    case "webhooks.ensure":
    case "webhook.ensure":
      return ensureWebhook(env, args, options);

    case "design.create":
      return executeCompletefulProviderTool(
        providerClient(env),
        "completeful.design.create",
        { body: bodyOf(args) },
        providerInvocation(args, invocationOptions, "completeful.design.create"),
      );

    case "product.sync":
      return executeCompletefulProviderTool(
        providerClient(env),
        "completeful.product.create",
        { shop_id: requiredString(args, "shop_id"), body: bodyOf(args, ["shop_id"]) },
        providerInvocation(args, invocationOptions, "completeful.product.create"),
      );

    case "product.publish":
      return executeCompletefulProviderTool(
        providerClient(env),
        "completeful.product.publish",
        { shop_id: requiredString(args, "shop_id"), product_id: requiredString(args, "product_id") },
        {},
      );

    case "order.quote":
      return executeCompletefulProviderTool(
        providerClient(env),
        "completeful.order.quote",
        { shop_id: requiredString(args, "shop_id"), body: bodyOf(args, ["shop_id"]) },
        {},
      );

    case "order.create":
      return executeCompletefulProviderTool(
        providerClient(env),
        "completeful.order.create",
        { shop_id: requiredString(args, "shop_id"), body: bodyOf(args, ["shop_id"]) },
        providerInvocation(args, invocationOptions, "completeful.order.create", {
          allowExternalOrderId: true,
          body: bodyOf(args, ["shop_id"]),
        }),
      );

    default:
      throw new Error(`completeful_operation_unsupported:${operation || "unknown"}`);
  }
}
