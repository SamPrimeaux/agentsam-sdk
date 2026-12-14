#!/usr/bin/env node
import { createServer } from "node:http";
import { stat, readFile, readdir, mkdir, writeFile, rename, unlink } from "node:fs/promises";
import { resolve, extname, sep, basename } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const distRoot = resolve(appRoot, "dist");
const fixtureRoot = resolve(appRoot, "workspaces");
const localRoot = resolve(appRoot, ".local/workspaces");
const command = process.argv[2] || "preview";
const port = Number(process.argv[3] || process.env.PORT || 4190);
const host = "127.0.0.1";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

function safeSlug(value) {
  const slug = String(value ?? "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug) ? slug : null;
}

function graphSlug(graph) {
  return String(graph?.workflowKey ?? graph?.displayName ?? "workflow")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "workflow";
}

function isWorkflowGraph(value) {
  return Boolean(
    value && typeof value === "object" &&
    typeof value.workflowKey === "string" &&
    typeof value.displayName === "string" &&
    Array.isArray(value.nodes) && Array.isArray(value.edges)
  );
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw Object.assign(new Error("Request body exceeds 1 MiB."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
  }
}

async function listJsonFiles(directory, source) {
  let names = [];
  try { names = await readdir(directory); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const result = [];
  for (const name of names.filter((entry) => entry.endsWith(".json")).sort()) {
    const slug = basename(name, ".json");
    if (!safeSlug(slug)) continue;
    try {
      const workflow = JSON.parse(await readFile(resolve(directory, name), "utf8"));
      if (isWorkflowGraph(workflow)) result.push({ slug, source, workflow });
    } catch (error) {
      if (error.code !== "ENOENT") console.warn(`Skipping invalid workspace file ${name}: ${error.message}`);
    }
  }
  return result;
}

async function listWorkflows() {
  const merged = new Map();
  for (const entry of await listJsonFiles(fixtureRoot, "sample")) merged.set(entry.slug, entry);
  for (const entry of await listJsonFiles(localRoot, "local")) merged.set(entry.slug, entry);
  return [...merged.values()].sort((a, b) => a.workflow.displayName.localeCompare(b.workflow.displayName));
}

async function readWorkflow(slug) {
  for (const [directory, source] of [[localRoot, "local"], [fixtureRoot, "sample"]]) {
    const path = resolve(directory, `${slug}.json`);
    try {
      const workflow = JSON.parse(await readFile(path, "utf8"));
      if (isWorkflowGraph(workflow)) return { slug, source, workflow };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return null;
}

async function writeWorkflow(slug, workflow) {
  if (!isWorkflowGraph(workflow)) throw Object.assign(new Error("A workflow needs a key, name, nodes array, and connections array."), { status: 400 });
  if (graphSlug(workflow) !== slug) throw Object.assign(new Error("The workflow key must match its workspace filename."), { status: 400 });
  await mkdir(localRoot, { recursive: true });
  const target = resolve(localRoot, `${slug}.json`);
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(workflow, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temporary, target);
  return { slug, source: "local", workflow };
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] !== "api" || parts[1] !== "workflows") return false;
  if (parts.length === 2 && req.method === "GET") {
    sendJson(res, 200, { workflows: await listWorkflows() });
    return true;
  }
  if (parts.length === 2 && req.method === "POST") {
    const workflow = await readBody(req);
    if (!isWorkflowGraph(workflow)) return sendJson(res, 400, { error: "Invalid workflow graph." }), true;
    let slug = graphSlug(workflow);
    if (await readWorkflow(slug)) {
      const base = slug;
      let suffix = 2;
      while (await readWorkflow(`${base}-${suffix}`)) suffix += 1;
      slug = `${base}-${suffix}`;
      workflow.workflowKey = slug;
    }
    const entry = await writeWorkflow(slug, workflow);
    sendJson(res, 201, entry);
    return true;
  }
  if (parts.length === 3) {
    const slug = safeSlug(decodeURIComponent(parts[2]));
    if (!slug) return sendJson(res, 400, { error: "Invalid workflow key." }), true;
    if (req.method === "GET") {
      const entry = await readWorkflow(slug);
      sendJson(res, entry ? 200 : 404, entry ?? { error: "Workflow not found." });
      return true;
    }
    if (req.method === "PUT") {
      const workflow = await readBody(req);
      const entry = await writeWorkflow(slug, workflow);
      sendJson(res, 200, entry);
      return true;
    }
    if (req.method === "DELETE") {
      const path = resolve(localRoot, `${slug}.json`);
      try {
        await unlink(path);
        sendJson(res, 200, { deleted: true, slug });
      } catch (error) {
        sendJson(res, error.code === "ENOENT" ? 409 : 500, {
          error: error.code === "ENOENT" ? "Sample workflows are read-only. Save a local copy before deleting." : error.message,
        });
      }
      return true;
    }
  }
  sendJson(res, 405, { error: "Method or route not supported." });
  return true;
}

async function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" });
    res.end("Method not allowed");
    return;
  }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end("Bad path"); return; }
  if (pathname === "/") pathname = "/index.html";
  const path = resolve(distRoot, `.${pathname}`);
  if (path !== distRoot && !path.startsWith(`${distRoot}${sep}`)) {
    res.writeHead(403); res.end("Forbidden"); return;
  }
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error("Not a file");
    res.writeHead(200, {
      "content-type": MIME[extname(path)] || "application/octet-stream",
      "content-length": info.size,
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:",
    });
    if (req.method === "HEAD") return res.end();
    res.end(await readFile(path));
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found. Run `npm run build` in apps/workflow-lab first.");
  }
}

if (command === "info") {
  console.log(JSON.stringify({ id: "workflow-lab", name: "AgentSam Workflow Lab", host, port, persistence: "local-files", execution: "graph-dry-run-only" }, null, 2));
  process.exit(0);
}
if (command === "doctor") {
  for (const path of [resolve(distRoot, "index.html"), resolve(distRoot, "assets/app.js"), resolve(distRoot, "assets/app.css")]) await stat(path);
  const samples = await listJsonFiles(fixtureRoot, "sample");
  console.log(`ready: built UI verified; ${samples.length} sample workflows available; local persistence directory: ${localRoot}`);
  process.exit(0);
}
if (command !== "preview") {
  console.error("Usage: agentsam-workflow-lab.mjs [preview [port]|doctor|info]");
  process.exit(2);
}
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Port must be an integer between 1024 and 65535.");

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${host}:${port}`);
    if (url.pathname.startsWith("/api/")) {
      const handled = await handleApi(req, res, url);
      if (!handled) sendJson(res, 404, { error: "API route not found." });
      return;
    }
    await serveStatic(req, res, url);
  } catch (error) {
    if (!res.headersSent) sendJson(res, error.status || 500, { error: error.message || "Local server error." });
    else res.destroy(error);
  }
});

server.listen(port, host, () => {
  console.log(`AgentSam Workflow Lab: http://localhost:${port}/`);
  console.log(`Local workspace files: ${localRoot}`);
  console.log("Execution mode: graph dry-run only — no tools, providers, agents, or remote workflow runs are invoked.");
});
