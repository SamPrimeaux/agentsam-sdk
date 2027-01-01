/** Minimal Stripe REST client for Workers: form encoding, errors carry only Stripe's code. */
export function encodeForm(value, prefix = '', out = new URLSearchParams()) {
  if (value === undefined || value === null) return out;
  if (Array.isArray(value)) value.forEach((item, i) => encodeForm(item, `${prefix}[${i}]`, out));
  else if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) encodeForm(item, prefix ? `${prefix}[${key}]` : key, out);
  } else out.append(prefix, String(value));
  return out;
}

export function createStripeApi(key, fetchImpl = fetch) {
  async function call(method, path, params, { idempotencyKey } = {}) {
    const form = encodeForm(params || {}).toString();
    const response = await fetchImpl(`https://api.stripe.com/v1${path}${method === 'GET' && form ? `?${form}` : ''}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      ...(method === 'POST' ? { body: form } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`stripe_${response.status}`);
      error.code = String(body?.error?.code || `stripe_${response.status}`);
      throw error;
    }
    return body;
  }
  return {
    get: (path, params) => call('GET', path, params),
    post: (path, params, options) => call('POST', path, params, options),
  };
}
