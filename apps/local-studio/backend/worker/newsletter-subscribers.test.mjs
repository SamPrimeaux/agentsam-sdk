import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { handleNewsletterSubscribers } from "./newsletter-subscribers.js";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('a'),('b');");
  sqlite.exec(readFileSync(new URL("../migrations/1484_newsletter_subscribers.sql", import.meta.url), "utf8"));
  function statement(sql, params = []) {
    return {
      bind(...next) { return statement(sql, next); },
      async first() { return sqlite.prepare(sql).get(...params) || null; },
      async all() { return { results: sqlite.prepare(sql).all(...params) }; },
      async run() { const result = sqlite.prepare(sql).run(...params); return { meta: { changes: Number(result.changes) } }; },
    };
  }
  return { prepare: statement };
}
async function call(db, account, path = "", method = "GET", body, origin) {
  const request = new Request("https://studio.example/api/newsletter/subscribers" + path, {
    method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(origin ? { origin } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const response = await handleNewsletterSubscribers(request, db, account);
  return { status: response.status, body: await response.json() };
}
const consent = { email: " Person@Example.com ", name: "Person", consentConfirmed: true, consentAt: 1700000000, consentEvidence: "Signup receipt 123" };

test("requires an account and explicit consent evidence", async () => {
  const db = fixture();
  assert.equal((await call(db, null)).status, 401);
  assert.equal((await call(db, "a", "", "POST", { ...consent, consentConfirmed: false })).status, 400);
  assert.equal((await call(db, "a", "", "POST", { ...consent, email: "invalid" })).status, 400);
  assert.equal((await call(db, "a", "", "POST", consent, "https://evil.example")).status, 403);
});
test("isolates records and lifecycle changes by account", async () => {
  const db = fixture();
  const created = await call(db, "a", "", "POST", consent);
  assert.equal(created.status, 201);
  assert.equal((await call(db, "a", "", "POST", consent)).status, 409);
  assert.equal((await call(db, "b")).body.count, 0);
  assert.equal((await call(db, "b", "/" + created.body.id + "/unsubscribe", "POST")).status, 404);
  assert.equal((await call(db, "a", "?q=person&days=7")).body.summary.subscribed, 1);
  assert.equal((await call(db, "a", "/" + created.body.id + "/unsubscribe", "POST")).status, 200);
  const result = await call(db, "a", "?status=unsubscribed&limit=1&offset=0&days=7");
  assert.equal(result.body.count, 1);
  assert.equal(result.body.series.length, 7);
  assert.equal(result.body.subscribers[0].email, "person@example.com");
  assert.equal((await call(db, "a", "?status=invalid")).status, 400);
});
