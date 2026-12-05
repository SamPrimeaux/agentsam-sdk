import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createSqliteD1 } from "./work-sqlite-d1.js";
import { createProject } from "./work-data.js";
import { handleProjectContextRequest, isProjectContextRequest, listProjectContextFiles } from "./work-project-context.js";
import { isWorkRequest } from "./work-service.js";

function createR2() {
  const objects = new Map();
  return {
    objects,
    async put(key, body, options = {}) {
      const bytes = new Uint8Array(body);
      objects.set(key, { bytes, options });
      return { etag: "etag-" + bytes.length };
    },
    async get(key) {
      const item = objects.get(key);
      if (!item) return null;
      return {
        body: new Blob([item.bytes]).stream(),
        size: item.bytes.length,
        httpMetadata: item.options.httpMetadata,
      };
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

test("project context routes use authenticated account scope and remote R2 bytes", async () => {
  const db = createSqliteD1();
  const accountId = "acct_owner";
  const otherAccountId = "acct_other";
  const actorId = "user_owner";
  const project = await createProject(db, accountId, actorId, { name: "Remote Project" });
  const r2 = createR2();
  const env = { DB: db, ARTIFACTS: r2 };

  assert.equal(isProjectContextRequest(`/api/work/projects/${project.id}/context-files`), true);
  assert.equal(isProjectContextRequest("/api/work/attachments/ast_example/file"), true);
  assert.equal(isProjectContextRequest("/api/work/attachments/ast_example"), false);
  assert.equal(isWorkRequest(`/api/work/projects/${project.id}/context-files`), true);
  assert.equal(isWorkRequest("/api/work/attachments/ast_example/file"), true);

  const form = new FormData();
  form.append("files", new File(["Remote project context"], "brief.md", { type: "text/markdown" }));
  const uploadRequest = new Request(`https://studio.test/api/work/projects/${project.id}/context-files`, {
    method: "POST",
    body: form,
  });
  const uploadResponse = await handleProjectContextRequest(uploadRequest, env, actorId, accountId);
  assert.equal(uploadResponse.status, 201);
  const uploaded = await uploadResponse.json();
  assert.equal(uploaded.files.length, 1);
  const file = uploaded.files[0];
  assert.match(file.id, /^ast_[a-f0-9]{32}$/);
  assert.equal(file.accountId, accountId);
  assert.equal(file.source.type, "remote");
  assert.equal(file.name, "brief.md");

  const rows = await db.prepare("SELECT account_id, project_id, r2_key, metadata_json FROM agentsam_attachments WHERE id = ?")
    .bind(file.id).first();
  assert.equal(rows.account_id, accountId);
  assert.equal(rows.project_id, project.id);
  assert.ok(r2.objects.has(rows.r2_key));
  const asset = JSON.parse(rows.metadata_json).asset;
  assert.equal(asset.id, file.id);
  assert.equal(asset.representations[0].provider, "r2");
  assert.equal(asset.hashes.sha256.length, 64);

  const listed = await listProjectContextFiles(db, accountId, [project.id]);
  assert.deepEqual(listed.get(project.id), [file]);

  const readRequest = new Request(`https://studio.test/api/work/attachments/${file.id}/file`);
  const readResponse = await handleProjectContextRequest(readRequest, env, actorId, accountId);
  assert.equal(readResponse.status, 200);
  assert.equal(await readResponse.text(), "Remote project context");
  assert.equal(readResponse.headers.get("cache-control"), "private, no-store");
  assert.equal(readResponse.headers.get("content-disposition").startsWith("attachment;"), true);

  const deniedRead = await handleProjectContextRequest(readRequest, env, actorId, otherAccountId);
  assert.equal(deniedRead.status, 404);

  const deniedUploadForm = new FormData();
  deniedUploadForm.append("files", new File(["no"], "no.txt", { type: "text/plain" }));
  const deniedUpload = await handleProjectContextRequest(new Request(
    `https://studio.test/api/work/projects/${project.id}/context-files`,
    { method: "POST", body: deniedUploadForm },
  ), env, actorId, otherAccountId);
  assert.equal(deniedUpload.status, 404);

  const detachRequest = new Request(
    `https://studio.test/api/work/projects/${project.id}/context-files/${file.id}`,
    { method: "DELETE" },
  );
  const detached = await handleProjectContextRequest(detachRequest, env, actorId, accountId);
  assert.equal(detached.status, 200);
  assert.deepEqual((await listProjectContextFiles(db, accountId, [project.id])).get(project.id), []);

  // Detaching from a project must not break old chats that already reference the asset.
  const historicalRead = await handleProjectContextRequest(readRequest, env, actorId, accountId);
  assert.equal(historicalRead.status, 200);
  assert.equal(await historicalRead.text(), "Remote project context");
});

test("1439 migration adds project ownership to the existing attachment table", () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, account_id TEXT NOT NULL);
      CREATE TABLE agentsam_attachments (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        conversation_id TEXT,
        message_id TEXT,
        uploaded_by TEXT,
        file_name TEXT NOT NULL,
        mime_type TEXT,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        r2_key TEXT NOT NULL UNIQUE,
        preview_url TEXT,
        image_width INTEGER,
        image_height INTEGER,
        status TEXT NOT NULL DEFAULT 'ready',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        created_at_unix INTEGER NOT NULL DEFAULT (unixepoch())
      );
    `);
    const migration = readFileSync(new URL("../migrations/1439_agentsam_attachments_project_context.sql", import.meta.url), "utf8");
    sqlite.exec(migration);
    const columns = sqlite.prepare("PRAGMA table_info(agentsam_attachments)").all().map((row) => row.name);
    assert.ok(columns.includes("project_id"));
    const indexes = sqlite.prepare("PRAGMA index_list(agentsam_attachments)").all().map((row) => row.name);
    assert.ok(indexes.includes("idx_agentsam_attachments_project_account_status"));
  } finally {
    sqlite.close();
  }
});
