import { resolveWebsiteAssets } from "./bindings.js";

const OBJECT_PREFIX = "brands/agentsam/composer-actions/v1/";
const CACHE_IMMUTABLE = "public, max-age=31536000, immutable";
const CACHE_MANIFEST = "public, max-age=300, must-revalidate";

// Public delivery is deliberately allowlisted. The source PNG masters stay
// private in WEBSITE_ASSETS; only the small UI renditions and versioned
// manifest are exposed to the Local Studio shell.
const PUBLIC_FILES = new Map([
  ["manifest.json", { contentType: "application/json; charset=utf-8", cacheControl: CACHE_MANIFEST }],
  ...["browser-tabs", "create-image", "deep-research", "sketch", "work-in-a-project"]
    .flatMap((action) => [64, 128].map((size) => [
      action + "-" + size + ".webp",
      { contentType: "image/webp", cacheControl: CACHE_IMMUTABLE },
    ])),
]);

const response = (body, status, headers = {}) => new Response(body, {
  status,
  headers: {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  },
});

/**
 * Serves the small, public AgentSam composer-action icon renditions from the
 * private WEBSITE_ASSETS bucket. This route intentionally cannot read arbitrary
 * R2 keys or source masters.
 */
export async function handleComposerActionAssetRequest(request, env) {
  const url = new URL(request.url);
  const match = /^\/api\/brand-assets\/composer-actions\/v1\/(.+)$/i.exec(url.pathname);
  if (!match) return null;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return response("Method not allowed", 405, { allow: "GET, HEAD" });
  }

  const file = match[1].toLowerCase();
  const descriptor = PUBLIC_FILES.get(file);
  if (!descriptor) return response("Not found", 404);

  const website = resolveWebsiteAssets(env);
  if (!website?.binding) return response("Asset storage unavailable", 503);

  let object;
  try {
    object = await website.binding.get(OBJECT_PREFIX + file);
  } catch {
    return response("Asset storage unavailable", 503);
  }
  if (!object) return response("Not found", 404);

  const headers = new Headers();
  object.writeHttpMetadata?.(headers);
  headers.set("content-type", descriptor.contentType);
  headers.set("cache-control", descriptor.cacheControl);
  headers.set("x-content-type-options", "nosniff");
  headers.set("cross-origin-resource-policy", "same-origin");
  if (object.httpEtag) headers.set("etag", object.httpEtag);
  if (Number.isFinite(object.size)) headers.set("content-length", String(object.size));

  return new Response(request.method === "HEAD" ? null : object.body, {
    status: 200,
    headers,
  });
}
