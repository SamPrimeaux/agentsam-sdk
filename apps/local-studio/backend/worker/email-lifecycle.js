import { normalizeCloudflareEmailEvent, projectEmailLifecycle } from "../../../../packages/agentsam-communications/src/index.js";

const json = value => { try { return JSON.parse(value || "{}") || {}; } catch { return {}; } };
const fail = code => { throw Object.assign(new Error(code), { code }); };
const list = value => Array.isArray(value) ? value : String(value || "").split(",");
const recipientsOf = row => {
  const meta = json(row.metadata);
  return [...new Set([...list(meta.to || row.to_email), ...list(meta.cc), ...list(meta.bcc)]
    .map(x => String(x || "").trim().toLowerCase()).filter(Boolean))];
};
async function eventKey(account, eventId) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([account,"cloudflare",eventId])));
  return "eev_cf_" + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
}
export async function applyCloudflareEmailEvent(env, raw) {
  const event = normalizeCloudflareEmailEvent(raw);
  if (!env.CLOUDFLARE_ACCOUNT_ID || event.providerAccountId !== env.CLOUDFLARE_ACCOUNT_ID) fail("email_event_provider_account_mismatch");
  // Never resolve ownership by the provider account alone: a Cloudflare account can host many AgentSam accounts.
  const { results = [] } = await env.DB.prepare(
    "SELECT l.* FROM email_logs l JOIN email_addresses a ON a.id=l.email_address_id AND a.account_id=l.account_id " +
    "JOIN email_domain_providers p ON p.id=l.connection_id AND p.id=a.email_domain_provider_id AND p.account_id=l.account_id " +
    "JOIN domains d ON d.id=p.domain_id AND d.id=a.domain_id " +
    "WHERE l.direction='outbound' AND l.provider='cloudflare' AND p.provider='cloudflare' " +
    "AND l.external_message_id=? AND lower(a.address)=? AND lower(l.from_email)=? AND lower(a.domain)=? AND d.zone_id=?"
  ).bind(event.messageId,event.sender,event.sender,event.domain,event.zoneId).all();
  const matches = results.filter(row => recipientsOf(row).includes(event.recipient));
  // A sending event may race the API's accepted-message write. Retain it via queue retry.
  if (matches.length !== 1) fail(matches.length ? "email_event_ambiguous_message" : "email_event_message_unmatched");
  const row = matches[0], id = await eventKey(row.account_id,event.eventId);
  await env.DB.prepare(
    "INSERT OR IGNORE INTO email_events(id,account_id,email_id,provider,external_event_id,event_type,recipient,occurred_at,metadata_json) VALUES (?,?,?,?,?,?,?,?,?)"
  ).bind(id,row.account_id,row.id,"cloudflare",event.eventId,event.eventType,event.recipient,event.occurredAt,
    JSON.stringify({terminal:event.terminal,subscriptionId:event.subscriptionId,bounceType:event.bounceType || null})).run();
  const existing = await env.DB.prepare("SELECT email_id,event_type,recipient FROM email_events WHERE id=? AND account_id=?")
    .bind(id,row.account_id).first();
  if (!existing || existing.email_id !== row.id || existing.event_type !== event.eventType || existing.recipient !== event.recipient) fail("email_event_identity_conflict");
  // Reproject on duplicates (including an interruption after the insert). Guard the write against parallel events.
  for (let attempt=0; attempt<5; attempt++) {
    const current = await env.DB.prepare("SELECT metadata,to_email,status FROM email_logs WHERE id=? AND account_id=?").bind(row.id,row.account_id).first();
    if (!current) fail("email_event_message_missing");
    const ledger = await env.DB.prepare(
      "SELECT event_type AS eventType,recipient,occurred_at AS occurredAt,external_event_id AS eventId FROM email_events WHERE email_id=? AND account_id=? AND provider='cloudflare' AND recipient IS NOT NULL"
    ).bind(row.id,row.account_id).all();
    const projection = projectEmailLifecycle(recipientsOf(current),ledger.results || []);
    const next = JSON.stringify({...json(current.metadata),deliveryRecipients:projection.recipients});
    const changed = await env.DB.prepare(
      "UPDATE email_logs SET status=?,metadata=?,updated_at=? WHERE id=? AND account_id=? AND metadata IS ? AND status=?"
    ).bind(projection.status,next,new Date().toISOString(),row.id,row.account_id,current.metadata,current.status).run();
    if (changed.meta?.changes === 1) return {status:projection.status,emailId:row.id};
  }
  fail("email_event_projection_busy");
}

export async function consumeCloudflareEmailEvents(batch,env) {
  if (batch.queue !== "agentsam-email-events") fail("unsupported_communications_queue");
  for (const message of batch.messages) {
    try { await applyCloudflareEmailEvent(env,message.body); message.ack(); }
    catch (error) {
      // Do not log payload, SMTP response, recipient or credentials. CF queue retains the failed event.
      console.warn("cloudflare_email_event_retry", error?.code || "email_event_persistence_failed");
      message.retry({delaySeconds:30});
    }
  }
}
