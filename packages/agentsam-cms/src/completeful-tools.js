/**
 * Completeful AgentSam tool adapter.
 *
 * Curated catalog tools use the existing mirror; provider writes and quotes use
 * the portable Completeful provider contract over the same Product Studio client.
 */

import {
  assertCompletefulMutationAllowed,
  completefulApiBase,
  completefulKeyMode,
  completefulLiveWritesAllowed,
  completefulRequest,
} from "./completeful-client.js";
import {
  getCompletefulCatalogProduct,
  getCompletefulCounts,
  getCompletefulSyncState,
  listCompletefulCatalogMirror,
  listMirroredShops,
  refreshCompletefulShops,
  selectPrimaryCompletefulShop,
  syncCompletefulCatalog,
} from "./completeful-catalog.js";
import { requireApplicationAccountId } from "./account-context.js";
import { executeCompletefulProviderTool } from "@inneranimalmedia/agentsam-provider-completeful/tools";

function providerClient(env) {
  return {
    request: (method, path, options) => completefulRequest(env, method, path, options),
    assertMutationAllowed: () => assertCompletefulMutationAllowed(env),
  };
}

function providerInvocation(params = {}) {
  const idempotencyKey = String(params.idempotency_key || params.idempotencyKey || params.invocation_id || "").trim();
  return idempotencyKey ? { id: idempotencyKey, idempotencyKey } : {};
}

function providerBody(params = {}, omit = []) {
  if (params.body && typeof params.body === "object" && !Array.isArray(params.body)) return params.body;
  const excluded = new Set(["shop_id", "idempotency_key", "idempotencyKey", "invocation_id", ...omit]);
  return Object.fromEntries(Object.entries(params).filter(([key]) => !excluded.has(key)));
}

function buildCatalogUrl(params = {}) {
  const url = new URL("https://agentsam.invalid/api/admin/completeful/catalog");
  for (const key of ["limit", "offset", "search", "favorite", "hidden"]) {
    const value = params[key];
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

async function status(env) {
  const [sync, counts, shops] = await Promise.all([
    getCompletefulSyncState(env),
    getCompletefulCounts(env),
    listMirroredShops(env),
  ]);
  const primaryShop = shops.find((shop) => Number(shop.is_primary) === 1) || null;
  const mode = completefulKeyMode(env);
  return {
    ok: true,
    provider: "completeful",
    configured: mode !== "missing",
    api_base: await completefulApiBase(env),
    key_mode: mode,
    allow_live_writes: completefulLiveWritesAllowed(env),
    primary_shop: primaryShop,
    sync,
    counts,
  };
}

async function semanticCatalogSearch(env, params = {}) {
  const q = String(params.q || params.query || params.search || "").trim();
  if (!q) return { ok: false, error: "query_required" };

  const limit = Math.min(Math.max(1, Number(params.limit || 20)), 50);
  const include = params.include || "all";
  const { data, meta } = await completefulRequest(
    env,
    "GET",
    "/catalog/products/semantic",
    { query: { q, limit, include } },
  );

  return {
    ok: true,
    provider: "completeful",
    query: q,
    ...data,
    provider_meta: meta,
  };
}

async function listWebhookSubscriptions(env, params = {}) {
  const accountId = String(env.AGENTSAM_ACCOUNT_ID || requireApplicationAccountId() || '').trim();
  if (!accountId) return { ok: false, error: "account_required" };
  const clauses = ["account_id = ?", "provider = 'completeful'"];
  const values = [accountId];
  if (params.shop_id) { clauses.push("provider_resource_id = ?"); values.push(String(params.shop_id)); }
  if (params.topic) {
    clauses.push("EXISTS (SELECT 1 FROM json_each(agentsam_webhooks.events_json) AS registered_event WHERE registered_event.value = ?)");
    values.push(String(params.topic));
  }
  if (params.status) { clauses.push("status = ?"); values.push(String(params.status)); }
  const limit = Math.min(Math.max(1, Number(params.limit || 50)), 100);
  const result = await env.DB.prepare(
    `SELECT id, provider_webhook_id AS completeful_webhook_id,
            provider_resource_id AS completeful_shop_id, events_json,
            endpoint_url AS url, status, last_verified_at_unix AS last_verified_at,
            last_event_at_unix AS last_event_at, last_error_code,
            created_at_unix AS created_at, updated_at_unix AS updated_at
       FROM agentsam_webhooks WHERE ${clauses.join(' AND ')}
      ORDER BY updated_at_unix DESC LIMIT ?`,
  ).bind(...values, limit).all();
  return { ok: true, provider: "completeful", subscriptions: result?.results || [] };
}

export async function executeCompletefulTool(env, tool, params = {}) {
  const operation = String(tool?.handler_config?.operation || "").toLowerCase();

  switch (operation) {
    case "status":
      return status(env);

    case "shops.list":
      return {
        ok: true,
        provider: "completeful",
        shops: await listMirroredShops(env),
      };

    case "shops.refresh": {
      const refreshed = await refreshCompletefulShops(env);
      return {
        ok: true,
        provider: "completeful",
        shops: await listMirroredShops(env),
        provider_meta: refreshed.meta,
      };
    }

    case "shops.select": {
      const shopId = String(params.shop_id || params.shopId || "").trim();
      if (!shopId) return { ok: false, error: "shop_id_required" };
      const selected = await selectPrimaryCompletefulShop(env, shopId);
      return selected
        ? {
            ok: true,
            provider: "completeful",
            primary_shop_id: shopId,
            shops: await listMirroredShops(env),
          }
        : { ok: false, error: "completeful_shop_not_found", shop_id: shopId };
    }

    case "catalog.list":
      return {
        ok: true,
        provider: "completeful",
        ...(await listCompletefulCatalogMirror(env, buildCatalogUrl(params))),
      };

    case "catalog.sync": {
      const result = await syncCompletefulCatalog(env, {
        reset: params.reset !== false,
        limit: params.limit,
        max_pages: params.max_pages ?? params.maxPages,
        include: params.include,
        search: params.search,
      });
      return {
        ...result,
        provider: "completeful",
        sync: await getCompletefulSyncState(env),
        counts: await getCompletefulCounts(env),
      };
    }

    case "catalog.get":
    case "catalog.read": {
      const productId = String(
        params.product_id || params.completeful_product_id || params.productId || "",
      ).trim();
      if (!productId) return { ok: false, error: "product_id_required" };
      const result = await getCompletefulCatalogProduct(env, productId);
      return result
        ? { ok: true, provider: "completeful", ...result }
        : { ok: false, error: "completeful_catalog_product_not_found", product_id: productId };
    }

    case "catalog.semantic":
    case "catalog.search":
      return semanticCatalogSearch(env, params);

    case "design.create":
      return executeCompletefulProviderTool(
        providerClient(env), "completeful.design.create",
        { body: providerBody(params) }, providerInvocation(params),
      );

    case "product.sync":
      return executeCompletefulProviderTool(
        providerClient(env), "completeful.product.create",
        { shop_id: String(params.shop_id || "").trim(), body: providerBody(params) }, providerInvocation(params),
      );

    case "product.publish":
      return executeCompletefulProviderTool(
        providerClient(env), "completeful.product.publish",
        { shop_id: String(params.shop_id || "").trim(), product_id: String(params.product_id || "").trim() },
        providerInvocation(params),
      );

    case "order.quote":
      return executeCompletefulProviderTool(
        providerClient(env), "completeful.order.quote",
        { shop_id: String(params.shop_id || "").trim(), body: providerBody(params) }, {},
      );

    case "order.create":
      return executeCompletefulProviderTool(
        providerClient(env), "completeful.order.create",
        { shop_id: String(params.shop_id || "").trim(), body: providerBody(params) }, providerInvocation(params),
      );

    case "webhooks.list":
      return listWebhookSubscriptions(env, params);

    // Mockup render, webhook subscription reconciliation, catalog asset retrieval,
    // and print_files[] multi-location remain separate provider capabilities.
    // This adapter now executes design creation, product sync/publish, and order
    // quote/create through the shared portable Completeful provider contract.
    default:
      return {
        ok: false,
        error: "completeful_operation_not_implemented",
        tool_key: tool?.tool_key,
        operation,
      };
  }
}
