import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const migrationPath = fileURLToPath(new URL("../backend/migrations/1396_primetech_media_intelligence.sql", import.meta.url));

function readJsonArgument(sql, expression) {
  const match = sql.match(expression);
  assert.ok(match, "expected JSON migration argument");
  return JSON.parse(match[1]);
}

test("PrimeTech media-intelligence migration registers ten skills and eighteen procedures additively", async () => {
  const sql = await readFile(migrationPath, "utf8");
  const skills = readJsonArgument(sql, /'\$\.app\.skills', json\('([^']+)'\)/);
  const procedures = readJsonArgument(sql, /'\$\.procedure_manifests', json\('([^']+)'\)/);
  const procedureIds = readJsonArgument(sql, /'\$\.catalog_procedure_ids', json\('([^']+)'\)/);
  assert.equal(skills.length, 10);
  assert.ok(skills.includes("/primetech-media-intelligence"));
  assert.equal(procedures.length, 18);
  assert.equal(procedureIds.length, 18);
  for (const id of [
    "primetech.media.image.ocr",
    "primetech.media.image.analyze",
    "primetech.media.video.analyze",
    "primetech.media.audio.transcribe",
  ]) {
    assert.ok(procedureIds.includes(id), "missing " + id);
    assert.ok(procedures.some(row => row.id === id), "missing manifest for " + id);
  }
  assert.match(sql, /WHERE plugin_key = 'primetech-design-studio'/);
  assert.match(sql, /WHERE id = 'ast_primetech_procedure_run'/);
  assert.match(sql, /AND is_active = 0/);
  assert.match(sql, /AND connector_visible = 0/);
  assert.match(sql, /AND oauth_visible = 0/);
  assert.match(sql, /hosted executor not registered/i);
  assert.doesNotMatch(sql, /SET\s+is_active\s*=\s*1/i);
  assert.doesNotMatch(sql, /SET\s+connector_visible\s*=\s*1/i);
});
