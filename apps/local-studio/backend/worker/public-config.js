/**
 * Public non-secret Local Studio config for stock CLI / browser clients.
 * Never include secrets. Client ids are public OAuth identifiers (PKCE).
 */

function clean(value) {
  return value == null ? '' : String(value).trim();
}

/**
 * @param {object} env Worker env (wrangler vars + secrets bindings)
 * @param {{ origin?: string }} [opts]
 */
export function buildPublicConfig(env = {}, opts = {}) {
  const origin = clean(opts.origin) || clean(env.PUBLIC_ORIGIN) || '';
  return {
    schema: 'agentsam.public-config.v1',
    app_id: 'local-studio',
    origin: origin || null,
    google_client_id: clean(env.GOOGLE_CLIENT_ID) || null,
    // Separate AgentSam Desktop account identity from the CLI Google Cloud client.
    google_agent_desktop_client_id: clean(env.GOOGLE_AGENT_DESKTOP_CLIENT_ID) || null,
    google_desktop_client_id: clean(env.GOOGLE_DESKTOP_CLIENT_ID) || null,
    google_desktop_exchange_path: '/api/oauth/google/desktop-exchange',
    cloudflare_oauth_client_id: clean(env.CLOUDFLARE_OAUTH_CLIENT_ID) || null,
    cloudflare_oauth_start_path: '/api/oauth/cloudflare/start',
    // Presence of an eligible native sign-in lane, not provider health.
    // The host supplies only the Identity projection (no client secrets).
    ...(Array.isArray(opts.nativeOAuthProviders) ? {
      native_oauth_providers: opts.nativeOAuthProviders.map(({id,label,available}) => ({
        id, label, available: available === true,
      })),
    } : {}),
    runtime_protocol: 'agentsam.runtime.v1',
    // Declared means present in this Worker's env, probed from the actual
    // bindings -- never hardcoded true. Presence is not health.
    bindings_declared: {
      DB: Boolean(env.DB),
      EXECOS: Boolean(env.EXECOS),
      PTY_SERVICE: Boolean(env.PTY_SERVICE),
      AGENTSAM_WAI: Boolean(env.AGENTSAM_WAI),
      HYPERDRIVE: Boolean(env.HYPERDRIVE),
      WEBSITE_ASSETS: Boolean(env.WEBSITE_ASSETS),
      LOADER: Boolean(env.LOADER),
    },
  };
}

export function handlePublicConfigRequest(request, env, opts = {}) {
  if (request.method !== 'GET') {
    return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json; charset=utf-8', allow: 'GET' },
    });
  }
  const url = new URL(request.url);
  const body = buildPublicConfig(env, { origin: url.origin, nativeOAuthProviders: opts.nativeOAuthProviders });
  return new Response(JSON.stringify({ ok: true, ...body }), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
}
