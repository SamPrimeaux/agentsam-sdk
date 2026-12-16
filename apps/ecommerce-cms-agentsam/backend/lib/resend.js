/**
 * Resend transactional email (Workers fetch API — no SDK required).
 * Secrets: RESEND_API_KEY, RESEND_WEBHOOK_SECRET_OUTBOUND, RESEND_WEBHOOK_SECRET_INBOUND
 */

const RESEND_API = "https://api.resend.com";

function stripHtml(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseFromAddress(from, fallbackName = "Store") {
  const raw = (from || "").trim();
  const match = raw.match(/^(.+?)\s*<([^>]+)>$/);
  if (match) return { name: match[1].trim(), email: match[2].trim() };
  if (raw.includes("@")) return { name: fallbackName, email: raw };
  return { name: fallbackName, email: raw };
}

export function resendConfigured(env) {
  return Boolean(env.RESEND_API_KEY);
}

export async function sendResendEmail(env, { from, to, subject, html, text, replyTo, tags = [] }) {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) {
    return { ok: false, error: "RESEND_API_KEY not configured" };
  }

  const fromParsed = parseFromAddress(from || null);
  if (!fromParsed.email) {
    const { resolveResendFrom } = await import("./integration-config.js");
    const resolved = await resolveResendFrom(env);
    if (!resolved.ok || !resolved.from) {
      return { ok: false, error: resolved.error || "resend_from_not_configured" };
    }
    Object.assign(fromParsed, parseFromAddress(resolved.from, "Store"));
  }
  const recipients = Array.isArray(to) ? to : [to];
  const body = {
    from: fromParsed.name ? `${fromParsed.name} <${fromParsed.email}>` : fromParsed.email,
    to: recipients,
    subject: subject || "(no subject)",
    html: html || `<p>${stripHtml(text || "")}</p>`,
    text: text || stripHtml(html || ""),
  };

  if (replyTo) body.reply_to = replyTo;
  if (tags.length) {
    body.tags = tags.map((t) => (typeof t === "string" ? { name: t, value: "1" } : t));
  }

  const res = await fetch(`${RESEND_API}/emails`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      error: data?.message || data?.error || `Resend HTTP ${res.status}`,
      status: res.status,
      details: data,
    };
  }

  return { ok: true, id: data.id, provider: "resend" };
}

export { verifyResendWebhook, verifyResendWebhookPayload } from "../../../../packages/agentsam-communications/src/resend-webhooks.js";

/** Fetch full inbound message body from Resend receiving API. */
export async function fetchReceivedEmail(env, emailId) {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) return { ok: false, error: "RESEND_API_KEY not configured" };
  if (!emailId) return { ok: false, error: "email_id required" };

  const res = await fetch(`${RESEND_API}/emails/receiving/${emailId}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      error: data?.message || data?.error || `Resend HTTP ${res.status}`,
      status: res.status,
    };
  }

  const row = data?.object === "email" ? data : data?.data || data;
  return {
    ok: true,
    subject: row.subject || "",
    from: row.from || "",
    to: row.to || [],
    text: row.text || "",
    html: row.html || "",
    headers: row.headers || {},
    attachments: row.attachments || [],
  };
}

export async function getResendDomainStatus(env, domain = "") {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) return { ok: false, error: "RESEND_API_KEY not configured" };

  const res = await fetch(`${RESEND_API}/domains`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data?.message || `HTTP ${res.status}` };
  }

  const row = (data.data || []).find((d) => d.name === domain);
  return {
    ok: true,
    domain,
    found: Boolean(row),
    status: row?.status || "not_found",
    records: row?.records || null,
  };
}
