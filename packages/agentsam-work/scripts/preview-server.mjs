import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const output = resolve(fileURLToPath(new URL("../preview-dist/", import.meta.url)));
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 4179);
const apiOrigin = (process.env.AGENTSAM_WORK_API_ORIGIN || "http://127.0.0.1:8787").replace(/\/$/, "");
const readOnlyApiPaths = new Set(["/api/studio/themes", "/api/work/snapshot"]);
const types = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const server = createServer(async (request, response) => {
  const requestUrl = new URL(request.url || "/", `http://${host}:${port}`);
  const pathname = requestUrl.pathname;

  // Only authenticated GETs for the theme registry and Work snapshot cross
  // into Local Studio. Every preview mutation remains browser-local.
  if (pathname.startsWith("/api/")) {
    if (request.method !== "GET") {
      response.writeHead(405, { "cache-control": "no-store", allow: "GET" }).end("Preview API is read-only");
      return;
    }
    if (!readOnlyApiPaths.has(pathname)) {
      response.writeHead(403, { "cache-control": "no-store" }).end("This preview route is not proxied");
      return;
    }
    try {
      const upstreamUrl = new URL(request.url || "/", apiOrigin);
      const headers = new Headers({ accept: request.headers.accept || "application/json" });
      for (const name of ["cookie", "authorization", "origin", "user-agent"]) {
        const value = request.headers[name];
        if (typeof value === "string" && value) headers.set(name, value);
      }
      const upstream = await fetch(upstreamUrl, { method: "GET", headers, cache: "no-store", redirect: "manual" });
      const body = Buffer.from(await upstream.arrayBuffer());
      response.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
        "cache-control": "no-store",
        "vary": "Cookie",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex, nofollow",
      });
      response.end(body);
    } catch (error) {
      response.writeHead(502, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ ok: false, error: "local_studio_api_unavailable", detail: String(error?.message || error) }));
    }
    return;
  }

  const requested = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  const file = resolve(output, requested);
  if (file !== output && !file.startsWith(`${output}${sep}`)) {
    response.writeHead(403).end("Forbidden");
    return;
  }

  try {
    const body = await readFile(file);
    response.writeHead(200, {
      "content-type": types[extname(file)] || "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex, nofollow",
    });
    response.end(body);
  } catch {
    if (extname(pathname)) {
      response.writeHead(404).end("Not found");
      return;
    }
    try {
      const html = await readFile(`${output}/index.html`);
      response.writeHead(200, { "content-type": types[".html"], "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
      response.end(html);
    } catch {
      response.writeHead(503).end("Preview build not found. Run npm run preview:build first.");
    }
  }
});

server.listen(port, host, () => {
  console.log(`AgentSam Work isolated preview: http://${host}:${port}`);
  console.log(`Read-only theme and project snapshot API: ${apiOrigin}`);
  console.log("All project and ticket edits remain local to this browser; no API write routes are proxied.");
});
