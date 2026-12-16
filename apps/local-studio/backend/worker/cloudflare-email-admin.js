const API = "https://api.cloudflare.com/client/v4";
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const CLEAN = value => String(value ?? "").trim();

export const CLOUDFLARE_EMAIL_READ_SCOPES = Object.freeze([
  "zone-settings.read",
  "email-routing-address.read",
  "email-routing-rule.read",
  "email-sending.read",
]);
export const CLOUDFLARE_EMAIL_WRITE_SCOPES = Object.freeze([
  "zone-settings.write",
  "email-routing-address.write",
  "email-routing-rule.write",
  "email-sending.write",
]);
export const CLOUDFLARE_EMAIL_ACTIVITY_SCOPE = "analytics.read";

const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

class CloudflareEmailError extends Error {
  constructor(code, status = 400, details = {}) {
    super(code);
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

export function classifyCloudflareMx(records = []) {
  const normalized = records.map(value => CLEAN(value).toLowerCase().replace(/\.$/, "")).filter(Boolean);
  if (!normalized.length) return { state: "none", records: [] };
  const cloudflare = normalized.every(value => /(?:^|\.)mx\.cloudflare\.net$/.test(value.split(/\s+/).at(-1) || value));
  return { state: cloudflare ? "cloudflare" : "external", records: normalized };
}

export function buildCloudflareRoutingRulePayload({ domain, localPart, action, destination, workerName = "agentsam-sdk" } = {}) {
  const zone = CLEAN(domain).toLowerCase();
  const local = CLEAN(localPart).toLowerCase();
  const kind = CLEAN(action).toLowerCase();
  if (!/^(?:[a-z0-9!#$%&'*+\-/=?^_`{|}~.]{1,64})$/.test(local) || local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    throw new CloudflareEmailError("invalid_email_local_part", 400);
  }
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(zone)) throw new CloudflareEmailError("invalid_email_domain", 400);
  if (!["forward", "worker", "drop"].includes(kind)) throw new CloudflareEmailError("invalid_email_route_action", 400);
  const address = `${local}@${zone}`;
  const actionValue = kind === "forward"
    ? CLEAN(destination).toLowerCase()
    : kind === "worker" ? CLEAN(workerName) : "";
  if (kind === "forward" && !EMAIL.test(actionValue)) throw new CloudflareEmailError("verified_destination_required", 400);
  if (kind === "worker" && actionValue !== "agentsam-sdk") throw new CloudflareEmailError("unsupported_email_worker", 400);
  return {
    address,
    payload: {
      actions: [{ type: kind, ...(actionValue ? { value: [actionValue] } : {}) }],
      matchers: [{ type: "literal", field: "to", value: address }],
      enabled: true,
      name: `AgentSam · ${address}`,
      source: "api",
    },
  };
}

async function dnsRecords(name, type) {
  const endpoints = [
    "https://cloudflare-dns.com/dns-query",
    "https://dns.google/resolve",
  ];
  for (const endpoint of endpoints) {
    try {
      const url = new URL(endpoint);
      url.searchParams.set("name", name);
      url.searchParams.set("type", type);
      const response = await fetch(url.toString(), {
        headers: { accept: "application/dns-json" },
        redirect: "error",
      });
      if (!response.ok) continue;
      const payload = await response.json().catch(() => ({}));
      const status = Number(payload.Status ?? -1);
      if (status === 3) return [];
      if (status !== 0) continue;
      return Array.isArray(payload.Answer) ? payload.Answer.map(item => CLEAN(item.data)).filter(Boolean) : [];
    } catch {
      // Try the second public resolver; DNS preflight fails closed if both fail.
    }
  }
  throw new CloudflareEmailError("email_dns_lookup_failed", 502);
}

async function cloudflareRequest(access, path, options = {}) {
  const response = await fetch(API + path, {
    method: options.method || "GET",
    headers: {
      authorization: `Bearer ${access.bearerToken}`,
      accept: "application/json",
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    redirect: "error",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success === false) {
    const message = Array.isArray(payload.errors) ? payload.errors.map(item => CLEAN(item.message)).filter(Boolean).join("; ") : "";
    throw new CloudflareEmailError(
      response.status === 403 ? "cloudflare_email_permission_denied" : `cloudflare_api_${response.status}`,
      response.status || 502,
      { providerMessage: message || undefined, providerErrors: Array.isArray(payload.errors) ? payload.errors.slice(0, 3) : [] },
    );
  }
  return payload.result ?? null;
}

async function cloudflareGraphqlRequest(access, query, variables) {
  const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: {
      authorization: "Bearer " + access.bearerToken,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
    redirect: "error",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || (Array.isArray(payload.errors) && payload.errors.length)) {
    const providerMessage = Array.isArray(payload.errors)
      ? payload.errors.map(item => CLEAN(item.message)).filter(Boolean).join("; ")
      : "";
    throw new CloudflareEmailError(
      response.status === 403 ? "cloudflare_email_permission_denied" : "cloudflare_email_activity_unavailable",
      response.status || 502,
      { providerMessage: providerMessage || undefined },
    );
  }
  const zones = payload.data?.viewer?.zones;
  const events = Array.isArray(zones) ? zones[0]?.emailRoutingAdaptive : null;
  if (!Array.isArray(events)) {
    throw new CloudflareEmailError("cloudflare_email_activity_unavailable", 502);
  }
  return events;
}

async function resolveAccess(env, accountId, requiredScopes = []) {
  const store = env?.pluginOAuthStore;
  if (typeof store?.resolveAccessToken !== "function") throw new CloudflareEmailError("cloudflare_connection_required", 409);
  let access;
  try {
    access = await store.resolveAccessToken(accountId);
  } catch (error) {
    if (error?.code === "cloudflare_account_selection_required") {
      throw new CloudflareEmailError("cloudflare_account_selection_required", 409, {
        accounts: Array.isArray(error.accounts) ? error.accounts.map(item => ({ connectionId: item.connectionId, accountLabel: item.accountLabel })) : [],
      });
    }
    throw new CloudflareEmailError(error?.code || "cloudflare_connection_unavailable", 409);
  }
  if (!access?.bearerToken) throw new CloudflareEmailError("cloudflare_connection_required", 409);
  const granted = new Set(Array.isArray(access.grantedScopes) ? access.grantedScopes : []);
  const missingScopes = requiredScopes.filter(scope => !granted.has(scope));
  if (missingScopes.length) throw new CloudflareEmailError("cloudflare_email_scopes_required", 409, { missingScopes });
  return access;
}

async function ownedZones(db, accountId) {
  const result = await db.prepare(
    `SELECT r.resource_id AS zone_id, r.resource_name AS domain,
            d.id AS domain_id, dp.id AS provider_id,
            COALESCE(dp.can_send,0) AS can_send,
            COALESCE(dp.can_receive,0) AS can_receive,
            COALESCE(dp.verification_status,'unknown') AS verification_status
     FROM account_cloudflare_resources r
     LEFT JOIN domains d ON d.zone_id=r.resource_id AND lower(d.domain_name)=lower(r.resource_name)
     LEFT JOIN email_domain_providers dp ON dp.domain_id=d.id AND dp.account_id=r.account_id AND dp.provider='cloudflare'
     WHERE r.account_id=? AND r.resource_type='zone' AND trim(COALESCE(r.resource_name,''))<>''
     ORDER BY lower(r.resource_name)`,
  ).bind(accountId).all();
  return (result?.results || []).map(row => ({
    zoneId: CLEAN(row.zone_id), domain: CLEAN(row.domain).toLowerCase(),
    domainId: row.domain_id ? CLEAN(row.domain_id) : null,
    providerId: row.provider_id ? CLEAN(row.provider_id) : null,
    canSend: Number(row.can_send) === 1,
    canReceive: Number(row.can_receive) === 1,
    verificationStatus: CLEAN(row.verification_status) || "unknown",
  })).filter(row => /^[a-f0-9]{32}$/i.test(row.zoneId) && row.domain);
}

async function requireOwnedZone(db, accountId, zoneId) {
  const zone = (await ownedZones(db, accountId)).find(item => item.zoneId === CLEAN(zoneId));
  if (!zone) throw new CloudflareEmailError("cloudflare_zone_not_owned", 404);
  return zone;
}

async function getRoutingSettings(access, zoneId) {
  try {
    return await cloudflareRequest(access, `/zones/${zoneId}/email/routing`);
  } catch (error) {
    if (error?.status === 404) return { enabled: false, status: "unconfigured", name: "" };
    throw error;
  }
}


async function getRoutingDns(access, zoneId) {
  try {
    const records = await cloudflareRequest(access, "/zones/" + zoneId + "/email/routing/dns");
    return Array.isArray(records) ? records.map(item => ({
      name: CLEAN(item.name),
      type: CLEAN(item.type),
      content: CLEAN(item.content),
      ...(item.priority != null ? { priority: Number(item.priority) } : {}),
      ...(item.ttl != null ? { ttl: Number(item.ttl) } : {}),
    })) : [];
  } catch (error) {
    if (error?.status === 404) return [];
    throw error;
  }
}

async function getRules(access, zoneId) {
  try {
    const result = await cloudflareRequest(access, `/zones/${zoneId}/email/routing/rules`);
    return Array.isArray(result) ? result : [];
  } catch (error) {
    if (error?.status === 404) return [];
    throw error;
  }
}

async function getSendingDomains(access, zoneId) {
  try {
    const result = await cloudflareRequest(access, `/zones/${zoneId}/email/sending/subdomains`);
    return Array.isArray(result) ? result : [];
  } catch (error) {
    if (error?.status === 404) return [];
    throw error;
  }
}

async function getDestinations(access) {
  const result = await cloudflareRequest(access, `/accounts/${access.accountId}/email/routing/addresses`);
  return Array.isArray(result) ? result : [];
}

async function readDomainDetail(env, accountId, zone, access) {
  const [routing, routingDnsRecords, rules, sendingDomains, destinations, mxResult, bounceMxRecords] = await Promise.all([
    getRoutingSettings(access, zone.zoneId),
    getRoutingDns(access, zone.zoneId),
    getRules(access, zone.zoneId),
    getSendingDomains(access, zone.zoneId),
    getDestinations(access),
    dnsRecords(zone.domain, "MX").then(records => ({ records, ok: true })).catch(() => ({ records: [], ok: false })),
    dnsRecords(`cf-bounce.${zone.domain}`, "MX").catch(() => []),
  ]);
  const mx = mxResult.ok ? classifyCloudflareMx(mxResult.records) : { state: "unknown", records: [] };
  const sending = sendingDomains.find(item => CLEAN(item.name).toLowerCase() === zone.domain && item.enabled === true) || null;
  return {
    domain: zone,
    routing: {
      enabled: routing?.enabled === true,
      status: CLEAN(routing?.status) || "unconfigured",
      supportSubaddress: routing?.support_subaddress === true,
    },
    mx,
    bounceMxRecords,
    sending: sending ? { enabled: true, name: CLEAN(sending.name), dkimSelector: CLEAN(sending.dkim_selector), returnPathDomain: CLEAN(sending.return_path_domain), previewEnabled: sending.preview_enabled === true } : { enabled: false, name: zone.domain },
    sendingDomains: sendingDomains.map(item => ({ name: CLEAN(item.name), enabled: item.enabled === true, dkimSelector: CLEAN(item.dkim_selector), returnPathDomain: CLEAN(item.return_path_domain), previewEnabled: item.preview_enabled === true })),
    rules: rules.map(item => ({
      id: CLEAN(item.id), name: CLEAN(item.name), enabled: item.enabled !== false,
      source: CLEAN(item.source) || "api", priority: Number(item.priority || 0),
      matcher: Array.isArray(item.matchers) ? item.matchers[0] || null : null,
      action: Array.isArray(item.actions) ? item.actions[0] || null : null,
    })),
    destinations: destinations.map(item => ({ id: CLEAN(item.id), email: CLEAN(item.email), verified: Boolean(item.verified), created: CLEAN(item.created) || null })),
    routingDnsRecords,
  };
}

async function updateProviderState(db, accountId, zone, detail) {
  if (!zone.providerId || !zone.domainId) return false;
  const canReceive = detail.routing.enabled && detail.routing.status === "ready" && detail.mx.state === "cloudflare";
  const canSend = detail.sending.enabled === true;
  const verification = canReceive || canSend ? "verified" : "unknown";
  await db.prepare(
    `UPDATE email_domain_providers
     SET can_send=?,can_receive=?,verification_status=?,updated_at=unixepoch(),
         metadata_json=json_set(COALESCE(metadata_json,'{}'),'$.cloudflare_routing_status', ?, '$.cloudflare_mx_state', ?, '$.cloudflare_sending_enabled', ?, '$.cloudflare_last_checked_at', unixepoch())
     WHERE id=? AND account_id=? AND provider='cloudflare'`,
  ).bind(canSend ? 1 : 0, canReceive ? 1 : 0, verification, detail.routing.status, detail.mx.state, canSend ? 1 : 0, zone.providerId, accountId).run();
  return true;
}

async function listDomains(env, accountId) {
  const zones = await ownedZones(env.DB, accountId);
  const domains = await Promise.all(zones.map(async zone => {
    const mxResult = await dnsRecords(zone.domain, "MX").then(records => ({ records, ok: true })).catch(() => ({ records: [], ok: false }));
    const mx = mxResult.ok ? classifyCloudflareMx(mxResult.records) : { state: "unknown", records: [] };
    return {
      zoneId: zone.zoneId,
      domain: zone.domain,
      mxState: mx.state,
      mxRecords: mx.records,
      canSend: zone.canSend,
      canReceive: zone.canReceive,
      verificationStatus: zone.verificationStatus,
    };
  }));
  let connection = { status: "disconnected", missingScopes: [...CLOUDFLARE_EMAIL_READ_SCOPES, ...CLOUDFLARE_EMAIL_WRITE_SCOPES] };
  try {
    const access = await resolveAccess(env, accountId, []);
    const granted = new Set(access.grantedScopes || []);
    const missingScopes = [...CLOUDFLARE_EMAIL_READ_SCOPES, ...CLOUDFLARE_EMAIL_WRITE_SCOPES].filter(scope => !granted.has(scope));
    connection = {
      status: missingScopes.length ? "needs_scope" : "connected",
      accountId: access.accountId,
      accountLabel: access.accountLabel || access.accountId,
      missingScopes,
      capabilities: [
        ...(CLOUDFLARE_EMAIL_READ_SCOPES.every(scope => granted.has(scope)) ? ["email.routing.read", "email.sending.read"] : []),
        ...(CLOUDFLARE_EMAIL_WRITE_SCOPES.every(scope => granted.has(scope)) ? ["email.routing.write", "email.sending.write"] : []),
      ],
    };
  } catch (error) {
    connection = {
      status: error?.code === "cloudflare_connection_required" ? "disconnected" : "needs_scope",
      missingScopes: [...CLOUDFLARE_EMAIL_READ_SCOPES, ...CLOUDFLARE_EMAIL_WRITE_SCOPES],
    };
  }
  return { connection, domains };
}

async function syncDomain(env, accountId, zone) {
  const access = await resolveAccess(env, accountId, CLOUDFLARE_EMAIL_READ_SCOPES);
  const detail = await readDomainDetail(env, accountId, zone, access);
  await updateProviderState(env.DB, accountId, zone, detail);
  return detail;
}

function routeError(error) {
  const status = Number(error?.status) || 500;
  return reply({
    ok: false,
    error: CLEAN(error?.code) || "cloudflare_email_operation_failed",
    ...(error?.missingScopes ? { missingScopes: error.missingScopes } : {}),
    ...(error?.accounts ? { accounts: error.accounts } : {}),
    ...(error?.providerMessage ? { providerMessage: error.providerMessage } : {}),
  }, status);
}

export async function handleCloudflareEmailAdminApi(request, env, accountId) {
  const url = new URL(request.url);
  const prefix = "/api/mail/cloudflare";
  if (!url.pathname.startsWith(prefix)) return null;
  const route = url.pathname.slice(prefix.length).replace(/^\/+|\/+$/g, "");
  try {
    if (request.method === "GET" && route === "domains") {
      const result = await listDomains(env, accountId);
      return reply({ ok: true, ...result });
    }

    const activityMatch = /^domains\/([a-f0-9]{32})\/activity$/i.exec(route);
    if (request.method === "GET" && activityMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, activityMatch[1]);
      const access = await resolveAccess(env, accountId, [CLOUDFLARE_EMAIL_ACTIVITY_SCOPE]);
      const range = CLEAN(url.searchParams.get("range")) || "24h";
      const rangeMs = {
        "30m": 30 * 60 * 1000, "1h": 60 * 60 * 1000, "6h": 6 * 60 * 60 * 1000,
        "12h": 12 * 60 * 60 * 1000, "24h": 24 * 60 * 60 * 1000,
        "7d": 7 * 24 * 60 * 60 * 1000, "30d": 30 * 24 * 60 * 60 * 1000,
      }[range];
      if (!rangeMs) throw new CloudflareEmailError("invalid_email_activity_range", 400);
      const end = new Date().toISOString();
      const start = new Date(Date.now() - rangeMs).toISOString();
      const query = [
        "query RecentRoutingEvents($zoneTag: string!, $start: Time!, $end: Time!) {",
        "  viewer {",
        "    zones(filter: { zoneTag: $zoneTag }) {",
        "      emailRoutingAdaptive(filter: { datetime_geq: $start, datetime_leq: $end }, limit: 100, orderBy: [datetime_DESC]) {",
        "        datetime from to subject status action ruleMatched messageId errorDetail dkim dmarc spf isSpam",
        "      }",
        "    }",
        "  }",
        "}",
      ].join("\n");
      const events = await cloudflareGraphqlRequest(access, query, { zoneTag: zone.zoneId, start, end });
      return reply({ ok: true, range, start, end, events: Array.isArray(events) ? events : [] });
    }
    const domainMatch = /^domains\/([a-f0-9]{32})$/i.exec(route);
    if (request.method === "GET" && domainMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, domainMatch[1]);
      const access = await resolveAccess(env, accountId, CLOUDFLARE_EMAIL_READ_SCOPES);
      const detail = await readDomainDetail(env, accountId, zone, access);
      return reply({ ok: true, detail });
    }
    const syncMatch = /^domains\/([a-f0-9]{32})\/sync$/i.exec(route);
    if (request.method === "POST" && syncMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, syncMatch[1]);
      const detail = await syncDomain(env, accountId, zone);
      return reply({ ok: true, synced: true, detail });
    }

    const settingsMatch = /^domains\/([a-f0-9]{32})\/settings$/i.exec(route);
    if (request.method === "PATCH" && settingsMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, settingsMatch[1]);
      const access = await resolveAccess(env, accountId, ["zone-settings.read", "zone-settings.write"]);
      const input = await request.json().catch(() => ({}));
      if (typeof input.supportSubaddress !== "boolean") throw new CloudflareEmailError("support_subaddress_boolean_required", 400);
      const settings = await cloudflareRequest(access, "/zones/" + zone.zoneId + "/email/routing", {
        method: "PATCH", body: { support_subaddress: input.supportSubaddress },
      });
      return reply({ ok: true, settings });
    }
    const routingUnlockMatch = /^domains\/([a-f0-9]{32})\/routing\/unlock$/i.exec(route);
    if (request.method === "POST" && routingUnlockMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, routingUnlockMatch[1]);
      const access = await resolveAccess(env, accountId, ["zone-settings.read", "zone-settings.write"]);
      const result = await cloudflareRequest(access, "/zones/" + zone.zoneId + "/email/routing/dns", {
        method: "PATCH", body: { name: zone.domain },
      });
      return reply({ ok: true, unlocked: true, routing: result });
    }
    const routingDisableMatch = /^domains\/([a-f0-9]{32})\/routing$/i.exec(route);
    if (request.method === "DELETE" && routingDisableMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, routingDisableMatch[1]);
      const access = await resolveAccess(env, accountId, ["zone-settings.read", "zone-settings.write"]);
      await cloudflareRequest(access, "/zones/" + zone.zoneId + "/email/routing/dns", { method: "DELETE" });
      const detail = await syncDomain(env, accountId, zone);
      return reply({ ok: true, disabled: true, detail });
    }
    const routingEnableMatch = /^domains\/([a-f0-9]{32})\/routing\/enable$/i.exec(route);
    if (request.method === "POST" && routingEnableMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, routingEnableMatch[1]);
      const access = await resolveAccess(env, accountId, ["zone-settings.read", "zone-settings.write"]);
      const mxRecords = await dnsRecords(zone.domain, "MX");
      const mx = classifyCloudflareMx(mxRecords);
      if (mx.state === "external") throw new CloudflareEmailError("external_mx_conflict", 409, { mxRecords: mx.records });
      const current = await getRoutingSettings(access, zone.zoneId);
      if (current?.enabled === true && current?.status === "ready") return reply({ ok: true, alreadyEnabled: true, routing: current });
      const routing = await cloudflareRequest(access, `/zones/${zone.zoneId}/email/routing/dns`, { method: "POST", body: { name: zone.domain } });
      const detail = await syncDomain(env, accountId, zone);
      return reply({ ok: true, routing, detail });
    }
    const sendingPreviewMatch = /^domains\/([a-f0-9]{32})\/sending\/preview$/i.exec(route);
    if (request.method === "POST" && sendingPreviewMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, sendingPreviewMatch[1]);
      const access = await resolveAccess(env, accountId, ["email-sending.read"]);
      const input = await request.json().catch(() => ({}));
      const name = CLEAN(input.name || zone.domain).toLowerCase();
      if (name !== zone.domain && !name.endsWith(`.${zone.domain}`)) throw new CloudflareEmailError("sending_domain_outside_zone", 400);
      const preview = await cloudflareRequest(access, `/zones/${zone.zoneId}/email/sending/subdomains/preview`, {
        method: "POST", body: { name },
      });
      return reply({ ok: true, preview: {
        records: Array.isArray(preview?.records) ? preview.records : [],
        errors: Array.isArray(preview?.errors) ? preview.errors : [],
      } });
    }
    const sendingMatch = /^domains\/([a-f0-9]{32})\/sending$/i.exec(route);
    if (request.method === "POST" && sendingMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, sendingMatch[1]);
      const access = await resolveAccess(env, accountId, ["email-sending.read", "email-sending.write"]);
      const input = await request.json().catch(() => ({}));
      const name = CLEAN(input.name || zone.domain).toLowerCase();
      if (name !== zone.domain && !name.endsWith(`.${zone.domain}`)) throw new CloudflareEmailError("sending_domain_outside_zone", 400);
      const existing = await getSendingDomains(access, zone.zoneId);
      const found = existing.find(item => CLEAN(item.name).toLowerCase() === name);
      if (found?.enabled) return reply({ ok: true, alreadyEnabled: true, sending: found });
      const preview = await cloudflareRequest(access, `/zones/${zone.zoneId}/email/sending/subdomains/preview`, {
        method: "POST", body: { name },
      });
      const blockingCodes = new Set(["mx.foreign", "spf.foreign", "spf.multiple", "dkim.conflict", "dmarc.multiple", "dmarc.incompatible", "domainkey.delegated", "sending_subdomain.conflict"]);
      const conflicts = (Array.isArray(preview?.errors) ? preview.errors : []).filter(item => blockingCodes.has(CLEAN(item.code)));
      if (conflicts.length) throw new CloudflareEmailError("email_sending_dns_conflict", 409, { dnsConflicts: conflicts });
      const sending = await cloudflareRequest(access, `/zones/${zone.zoneId}/email/sending/subdomains`, {
        method: "POST", body: { name },
      });
      const detail = name === zone.domain ? await syncDomain(env, accountId, zone) : null;
      return reply({ ok: true, sending, detail });
    }
    if (request.method === "GET" && route === "destinations") {
      const access = await resolveAccess(env, accountId, ["email-routing-address.read"]);
      return reply({ ok: true, destinations: await getDestinations(access) });
    }
    if (request.method === "POST" && route === "destinations") {
      const access = await resolveAccess(env, accountId, ["email-routing-address.write"]);
      const input = await request.json().catch(() => ({}));
      const email = CLEAN(input.email).toLowerCase();
      if (!EMAIL.test(email)) throw new CloudflareEmailError("invalid_destination_email", 400);
      const result = await cloudflareRequest(access, `/accounts/${access.accountId}/email/routing/addresses`, {
        method: "POST", body: { email },
      });
      return reply({ ok: true, destination: result }, 201);
    }
    const rulesMatch = /^domains\/([a-f0-9]{32})\/rules$/i.exec(route);
    if (request.method === "POST" && rulesMatch) {
      const zone = await requireOwnedZone(env.DB, accountId, rulesMatch[1]);
      const access = await resolveAccess(env, accountId, ["zone-settings.read", "email-routing-rule.read", "email-routing-rule.write"]);
      const input = await request.json().catch(() => ({}));
      const built = buildCloudflareRoutingRulePayload({ domain: zone.domain, ...input });
      const settings = await getRoutingSettings(access, zone.zoneId);
      if (settings?.enabled !== true || settings?.status !== "ready") throw new CloudflareEmailError("cloudflare_email_routing_not_ready", 409);
      const rules = await getRules(access, zone.zoneId);
      if (rules.some(rule => (rule.matchers || []).some(matcher => matcher.type === "literal" && CLEAN(matcher.value).toLowerCase() === built.address))) {
        throw new CloudflareEmailError("cloudflare_email_rule_exists", 409);
      }
      if (built.payload.actions[0].type === "forward") {
        const destinations = await getDestinations(access);
        const destination = destinations.find(item => CLEAN(item.email).toLowerCase() === CLEAN(input.destination).toLowerCase());
        if (!destination || destination.verified !== true) throw new CloudflareEmailError("verified_destination_required", 409);
      }
      const rule = await cloudflareRequest(access, `/zones/${zone.zoneId}/email/routing/rules`, { method: "POST", body: built.payload });
      return reply({ ok: true, rule }, 201);
    }
    const ruleMutation = /^domains\/([a-f0-9]{32})\/rules\/([a-f0-9]{32})$/i.exec(route);
    if (ruleMutation && request.method === "PUT") {
      const zone = await requireOwnedZone(env.DB, accountId, ruleMutation[1]);
      const access = await resolveAccess(env, accountId, ["email-routing-rule.read", "email-routing-rule.write"]);
      const rules = await getRules(access, zone.zoneId);
      const current = rules.find(item => CLEAN(item.id) === ruleMutation[2]);
      if (!current) throw new CloudflareEmailError("cloudflare_email_rule_not_found", 404);
      if (current.source === "wrangler") throw new CloudflareEmailError("cloudflare_email_rule_managed_by_wrangler", 409);
      const input = await request.json().catch(() => ({}));
      let body;
      if (typeof input.enabled === "boolean" && Object.keys(input).length === 1) {
        body = { actions: current.actions, matchers: current.matchers, enabled: input.enabled, name: current.name, priority: current.priority, source: "api" };
      } else {
        const built = buildCloudflareRoutingRulePayload({ domain: zone.domain, ...input });
        if (built.payload.actions[0].type === "forward") {
          const destinations = await getDestinations(access);
          const destination = destinations.find(item => CLEAN(item.email).toLowerCase() === CLEAN(input.destination).toLowerCase());
          if (!destination || destination.verified !== true) throw new CloudflareEmailError("verified_destination_required", 409);
        }
        if (rules.some(item => CLEAN(item.id) !== ruleMutation[2] && (item.matchers || []).some(matcher =>
          matcher.type === "literal" && CLEAN(matcher.value).toLowerCase() === built.address))) {
          throw new CloudflareEmailError("cloudflare_email_rule_exists", 409);
        }
        body = { ...built.payload, enabled: current.enabled !== false, priority: current.priority };
      }
      const updated = await cloudflareRequest(access, "/zones/" + zone.zoneId + "/email/routing/rules/" + ruleMutation[2], {
        method: "PATCH",
        body,
      });
      return reply({ ok: true, rule: updated });
    }
    if (ruleMutation && request.method === "DELETE") {
      const zone = await requireOwnedZone(env.DB, accountId, ruleMutation[1]);
      const access = await resolveAccess(env, accountId, ["email-routing-rule.read", "email-routing-rule.write"]);
      const rules = await getRules(access, zone.zoneId);
      const current = rules.find(item => CLEAN(item.id) === ruleMutation[2]);
      if (!current) throw new CloudflareEmailError("cloudflare_email_rule_not_found", 404);
      if (current.source === "wrangler") throw new CloudflareEmailError("cloudflare_email_rule_managed_by_wrangler", 409);
      await cloudflareRequest(access, `/zones/${zone.zoneId}/email/routing/rules/${ruleMutation[2]}`, { method: "DELETE" });
      return reply({ ok: true, deleted: true });
    }
    return reply({ ok: false, error: "cloudflare_email_route_not_found" }, 404);
  } catch (error) {
    return routeError(error);
  }
}
