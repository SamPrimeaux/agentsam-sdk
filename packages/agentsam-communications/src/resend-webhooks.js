function readHeader(headers, name) {
  if (typeof headers?.get === "function") return String(headers.get(name) || "");
  const key = Object.keys(headers || {}).find(value => value.toLowerCase() === name.toLowerCase());
  return key ? String(headers[key] || "") : "";
}

function decodeWebhookSecret(secret) {
  const value = String(secret || "").trim().replace(/^whsec_/, "");
  if (!value) throw Object.assign(new Error("resend_webhook_secret_invalid"), { code: "resend_webhook_secret_invalid" });
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
  } catch {
    throw Object.assign(new Error("resend_webhook_secret_invalid"), { code: "resend_webhook_secret_invalid" });
  }
}

function constantTimeEqual(left, right) {
  const a = String(left || "");
  const b = String(right || "");
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return mismatch === 0;
}

/** Verify a Resend/Svix webhook using the account-scoped signing secret. */
export async function verifyResendWebhookPayload(payload, headers, secret, {
  now = Date.now,
  toleranceSeconds = 300,
} = {}) {
  const raw = String(payload ?? "");
  const id = readHeader(headers, "svix-id");
  const timestampText = readHeader(headers, "svix-timestamp");
  const signatureHeader = readHeader(headers, "svix-signature");
  const timestamp = Number(timestampText);
  if (!id || !timestampText || !signatureHeader || !Number.isFinite(timestamp)) {
    throw Object.assign(new Error("resend_webhook_signature_headers_missing"), { code: "resend_webhook_signature_headers_missing" });
  }
  if (Math.abs(Math.floor(now() / 1000) - timestamp) > toleranceSeconds) {
    throw Object.assign(new Error("resend_webhook_timestamp_expired"), { code: "resend_webhook_timestamp_expired" });
  }

  const keyBytes = decodeWebhookSecret(secret);
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signedPayload = `${id}.${timestampText}.${raw}`;
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedPayload));
  const expected = btoa(String.fromCharCode(...new Uint8Array(signature)));
  const valid = signatureHeader.split(/\s+/).some(part => {
    const separator = part.indexOf(",");
    if (separator < 0 || part.slice(0, separator) !== "v1") return false;
    return constantTimeEqual(expected, part.slice(separator + 1));
  });
  if (!valid) throw Object.assign(new Error("resend_webhook_signature_invalid"), { code: "resend_webhook_signature_invalid" });
  return JSON.parse(raw);
}

export async function verifyResendWebhook(request, secret, options) {
  return verifyResendWebhookPayload(await request.text(), request.headers, secret, options);
}
