const STATUSES = new Set(["subscribed", "pending", "unsubscribed", "bounced", "complained"]);
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "private, no-store" },
});
const fail = (error, status = 400) => reply({ ok: false, error }, status);
const bounded = (value, fallback, max) => {
  const n = Number(value);
  return value !== null && Number.isInteger(n) && n >= 0 ? Math.min(n, max) : fallback;
};

/** Account identity is resolved by the caller from the authenticated session. */
export async function handleNewsletterSubscribers(request, db, accountId) {
  if (!accountId) return fail("authenticated_account_required", 401);
  const url = new URL(request.url);
  const base = "/api/newsletter/subscribers";
  if (url.pathname !== base && !url.pathname.startsWith(base + "/")) return fail("not_found", 404);
  if (request.method !== "GET" && request.headers.get("origin") && request.headers.get("origin") !== url.origin)
    return fail("origin_not_allowed", 403);
  if (request.method === "GET" && url.pathname === base) {
    const status = url.searchParams.get("status");
    if (status && !STATUSES.has(status)) return fail("invalid_status");
    const q = (url.searchParams.get("q") || "").trim().slice(0, 120).toLowerCase();
    const limit = Math.max(1, bounded(url.searchParams.get("limit"), 50, 100));
    const offset = bounded(url.searchParams.get("offset"), 0, 10000000);
    const days = [7, 30, 90].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30;
    const where = ["account_id = ?"];
    const params = [accountId];
    if (status) { where.push("status = ?"); params.push(status); }
    if (q) {
      where.push("(instr(lower(email), ?) > 0 OR instr(lower(coalesce(name,'')), ?) > 0)");
      params.push(q, q);
    }
    const predicate = where.join(" AND ");
    const now = Math.floor(Date.now() / 1000);
    const start = Math.floor(now / 86400) * 86400 - (days - 1) * 86400;
    const [rows, count, totals, history] = await Promise.all([
      db.prepare("SELECT id,email,name,status,source,consent_evidence,consent_at,created_at,updated_at,unsubscribed_at FROM newsletter_subscribers WHERE " + predicate + " ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?").bind(...params, limit, offset).all(),
      db.prepare("SELECT count(*) AS n FROM newsletter_subscribers WHERE " + predicate).bind(...params).first(),
      db.prepare("SELECT status,count(*) AS n FROM newsletter_subscribers WHERE account_id = ? GROUP BY status").bind(accountId).all(),
      db.prepare("SELECT CAST(created_at / 86400 AS INTEGER) * 86400 AS day,count(*) AS n FROM newsletter_subscribers WHERE account_id = ? AND created_at >= ? GROUP BY day ORDER BY day").bind(accountId, start).all(),
    ]);
    const summary = { total: 0, subscribed: 0, pending: 0, unsubscribed: 0, bounced: 0, complained: 0 };
    for (const row of totals.results || []) {
      if (STATUSES.has(row.status)) { summary[row.status] = Number(row.n); summary.total += Number(row.n); }
    }
    const byDay = new Map((history.results || []).map(row => [Number(row.day), Number(row.n)]));
    const series = Array.from({ length: days }, (_, i) => ({ day: start + i * 86400, count: byDay.get(start + i * 86400) || 0 }));
    return reply({ ok: true, subscribers: rows.results || [], count: Number(count?.n || 0), summary, series, limit, offset });
  }
  if (request.method === "POST" && url.pathname === base) {
    const body = await request.json().catch(() => null);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const name = typeof body?.name === "string" ? body.name.trim().slice(0, 120) : "";
    const evidence = typeof body?.consentEvidence === "string" ? body.consentEvidence.trim().slice(0, 1000) : "";
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("invalid_email");
    const now = Math.floor(Date.now() / 1000);
    const consentAt = body?.consentAt;
    if (body?.consentConfirmed !== true || !evidence || !Number.isInteger(consentAt) || consentAt <= 0 || consentAt > now)
      return fail("consent_evidence_required");
    const exists = await db.prepare("SELECT id FROM newsletter_subscribers WHERE account_id = ? AND email = ?").bind(accountId, email).first();
    if (exists) return fail("subscriber_exists", 409);
    const id = "nsub_" + crypto.randomUUID();
    const result = await db.prepare("INSERT INTO newsletter_subscribers (id,account_id,email,name,status,source,consent_evidence,consent_at,created_at,updated_at) VALUES (?,?,?,?,'subscribed','manual',?,?,?,?) ON CONFLICT(account_id,email) DO NOTHING")
      .bind(id, accountId, email, name || null, evidence, consentAt, now, now).run();
    if (result.meta?.changes === 0) return fail("subscriber_exists", 409);
    return reply({ ok: true, id }, 201);
  }
  const match = url.pathname.match(/^\/api\/newsletter\/subscribers\/(nsub_[a-zA-Z0-9-]+)\/unsubscribe$/);
  if (request.method === "POST" && match) {
    const now = Math.floor(Date.now() / 1000);
    const result = await db.prepare("UPDATE newsletter_subscribers SET status = 'unsubscribed', unsubscribed_at = ?, updated_at = ? WHERE id = ? AND account_id = ? AND status != 'unsubscribed'")
      .bind(now, now, match[1], accountId).run();
    if (!result.meta?.changes) return fail("subscriber_not_found_or_unsubscribed", 404);
    return reply({ ok: true });
  }
  return fail("method_or_route_not_allowed", 405);
}
