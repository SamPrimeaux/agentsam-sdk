/** Talk to the Local Studio you signed in to (`agentsam login`) with that session. */
import { resolveAccountAuthority } from './auth.js';

export class StudioRequestError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

export async function studioRequest(pathname, { method = 'GET', body, fetchImpl = fetch, env = process.env, home, authorityLoader = resolveAccountAuthority } = {}) {
  // Studio uses the same signed-in session as its GUI, not a platform API key.
  const auth = await authorityLoader({ env, home, browserSessionOnly: true });
  const origin = auth?.session?.host_origin;
  if (!auth?.value || !origin) throw new StudioRequestError('You are not signed in to a Local Studio yet. Run: agentsam login');
  let response;
  try {
    response = await fetchImpl(new URL(pathname, `${origin}/`), {
      method,
      headers: { authorization: `Bearer ${auth.value}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new StudioRequestError(`Could not reach your Local Studio at ${origin}. Is it running? (${error.message})`);
  }
  const payload = await response.json().catch(() => null);
  if (response.status === 401) throw new StudioRequestError('Your Local Studio session ended. Run: agentsam login', 401);
  if (!response.ok) throw new StudioRequestError(payload?.error || `Local Studio answered ${response.status}.`, response.status);
  return payload;
}
