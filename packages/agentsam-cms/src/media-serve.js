// Serve an object straight out of the media R2 bucket. Public — these are
// product/marketing images meant to be viewed on the storefront.
function parseAllowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function applyMediaCors(request, headers, env) {
  const origin = request.headers.get("Origin");
  const allowed = parseAllowedOrigins(env);
  if (origin && allowed.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  } else if (!origin) {
    headers.set("Access-Control-Allow-Origin", "*");
  }
  headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  headers.set("Access-Control-Expose-Headers", "ETag, Content-Length, Content-Type, Accept-Ranges, Content-Range");
  headers.set("Access-Control-Max-Age", "86400");
}

function mediaCacheControl(key) {
  const ext = (key.split(".").pop() || "").toLowerCase();
  const longLived = new Set([
    "jpg",
    "jpeg",
    "png",
    "gif",
    "webp",
    "svg",
    "mp4",
    "mov",
    "webm",
    "glb",
    "usdz",
    "gltf",
  ]);
  if (longLived.has(ext)) {
    return "public, max-age=31536000, immutable, stale-while-revalidate=86400";
  }
  return "public, max-age=86400, stale-while-revalidate=3600";
}

/**
 * `authorize(key)` is optional. A host that shares the bucket with non-library
 * content (Local Studio) passes a check so only registered assets are public.
 */
export async function handleMediaServe(request, env, key, authorize = null) {
  if (request.method === "OPTIONS") {
    const headers = new Headers();
    applyMediaCors(request, headers, env);
    return new Response(null, { status: 204, headers });
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }

  if (authorize && !(await authorize(key))) return new Response("Not found", { status: 404 });

  const rangeHeader = request.headers.get("Range");
  const getOpts = rangeHeader ? { range: request.headers } : undefined;
  const object = await env.WEBSITE_ASSETS.get(key, getOpts);
  if (!object) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", mediaCacheControl(key));
  headers.set("cdn-cache-control", mediaCacheControl(key));
  applyMediaCors(request, headers, env);

  if (!headers.get("content-type")) {
    const ext = (key.split(".").pop() || "").toLowerCase();
    const types = {
      glb: "model/gltf-binary",
      usdz: "model/vnd.usdz+zip",
      gltf: "model/gltf+json",
      mp4: "video/mp4",
      webm: "video/webm",
      mov: "video/quicktime",
    };
    if (types[ext]) headers.set("content-type", types[ext]);
  }

  const isPartial = rangeHeader && headers.has("content-range");
  const status = isPartial ? 206 : 200;
  const body = request.method === "HEAD" ? null : object.body;
  return new Response(body, { status, headers });
}
