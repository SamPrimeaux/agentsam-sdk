import assert from "node:assert/strict";
import test from "node:test";
import { createCmsTestDb } from "./cms-test-db.mjs";
import { createCmsSite, ensureDefaultCmsSite, listCmsSites, resolveCmsSite } from "../backend/cms/site-context.mjs";

function d1(db) {
  return {
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) { params = values; return statement; },
        async first() { return db.prepare(sql).get(...params) || null; },
        async all() { return { results: db.prepare(sql).all(...params) }; },
        async run() { return db.prepare(sql).run(...params); },
      };
      return statement;
    },
  };
}

test("site inventory is read-only; explicit site provisioning remains available", async () => {
  const db = createCmsTestDb();
  try {
    db.prepare("INSERT INTO accounts(id) VALUES ('acct-a')").run();
    const store = d1(db);
    const sites = await listCmsSites(store, "acct-a");
    assert.equal(sites.length, 0, "a GET inventory must never provision a website");
    const created = await ensureDefaultCmsSite(store, "acct-a");
    assert.equal(created.slug, "default");
    assert.equal(created.is_default, 1);
    assert.equal((await listCmsSites(store, "acct-a"))[0].id, created.id);
  } finally { db.close(); }
});

test("a merchant can create multiple sites with their own domains and resolve each safely", async () => {
  const db = createCmsTestDb();
  try {
    db.prepare("INSERT INTO accounts(id) VALUES ('acct-a'),('acct-b')").run();
    const store = d1(db);
    const primary = await ensureDefaultCmsSite(store, "acct-a");
    const second = await createCmsSite(store, "acct-a", {
      id: "site-second", name: "Campaign site", slug: "campaign",
      primary_domain: "campaign.example.com", domain_aliases: ["www.campaign.example.com"],
    });
    assert.equal(second.is_default, 0);
    assert.equal((await resolveCmsSite(store, { accountId: "acct-a", siteId: second.id })).id, second.id);
    assert.equal((await resolveCmsSite(store, { hostname: "www.campaign.example.com" })).id, second.id);
    assert.equal((await resolveCmsSite(store, { accountId: "acct-a", hostname: "www.campaign.example.com" })).id, second.id);
    await assert.rejects(resolveCmsSite(store, { accountId: "acct-b", hostname: "www.campaign.example.com" }), /not_found/);
    await assert.rejects(resolveCmsSite(store, { accountId: "acct-b", siteId: second.id }), /not_found/);
    assert.equal((await listCmsSites(store, "acct-a")).length, 2);
    assert.equal(primary.is_default, 1);
  } finally { db.close(); }
});

test("site creation validates slugs and hostnames and rejects account-local slug collisions", async () => {
  const db = createCmsTestDb();
  try {
    db.prepare("INSERT INTO accounts(id) VALUES ('acct-a')").run();
    const store = d1(db);
    await ensureDefaultCmsSite(store, "acct-a");
    await assert.rejects(createCmsSite(store, "acct-a", { id: "not a valid id", name: "Bad", slug: "bad-id" }), /id_invalid/);
    await assert.rejects(createCmsSite(store, "acct-a", { name: "Bad", slug: "../bad" }), /slug_invalid/);
    await assert.rejects(createCmsSite(store, "acct-a", { name: "Bad", slug: "bad", primary_domain: "not a host" }), /domain_invalid/);
    await createCmsSite(store, "acct-a", { name: "Campaign", slug: "campaign" });
    await assert.rejects(createCmsSite(store, "acct-a", { name: "Duplicate", slug: "campaign" }), /UNIQUE|constraint/i);
  } finally { db.close(); }
});

test("merchant with two existing sites is prompted to select, never assigned a platform site", async () => {
  const db = createCmsTestDb();
  try {
    db.prepare("INSERT INTO accounts(id) VALUES ('acct-a'),('acct-b')").run();
    db.prepare(`INSERT INTO cms_sites(id,account_id,name,slug,status,is_default)
      VALUES ('a1','acct-a','Existing A','existing-a','active',0),
             ('a2','acct-a','Existing B','existing-b','active',0)`).run();
    const store = d1(db);
    const listed = await listCmsSites(store, "acct-a");
    assert.equal(listed.length, 2);
    assert.equal(listed.filter(site => site.is_default).length, 0);
    await assert.rejects(ensureDefaultCmsSite(store, "acct-a"), /cms_site_selection_required/);
    await assert.rejects(
      resolveCmsSite(store, { accountId: "acct-a", createDefault: true }),
      /cms_site_selection_required/
    );
    assert.equal((await listCmsSites(store, "acct-a")).length, 2);
    assert.equal(
      (await resolveCmsSite(store, { accountId: "acct-a", siteId: "a2" })).id, "a2");
    await assert.rejects(
      resolveCmsSite(store, { accountId: "acct-b", siteId: "a2" }), /not_found/);
    assert.equal((await listCmsSites(store, "acct-b")).length, 0,
      "visiting another account's empty site list must not manufacture a site");
  } finally { db.close(); }
});

test("platform application sites share the CMS site registry without becoming merchant websites or defaults", async () => {
  const db = createCmsTestDb();
  try {
    db.prepare("INSERT INTO accounts(id) VALUES ('acct-a')").run();
    db.prepare(`INSERT INTO cms_sites(id,account_id,name,slug,status,is_default,settings_json)
      VALUES ('platform-app','acct-a','AgentSam','agentsam-platform','active',0,
        '{"system":{"kind":"platform_application","surface":"application"}}')`).run();
    const store = d1(db);
    assert.equal((await listCmsSites(store, "acct-a")).length, 0);
    const website = await ensureDefaultCmsSite(store, "acct-a");
    assert.equal(website.id, (await listCmsSites(store, "acct-a"))[0].id);
    assert.notEqual(website.id, "platform-app");
    assert.equal(website.is_default, 1);
    assert.equal((await resolveCmsSite(store, { accountId: "acct-a", siteId: "platform-app" })).id, "platform-app");
  } finally { db.close(); }
});

test("a single pre-existing merchant site is reused without creating another", async () => {
  const db = createCmsTestDb();
  try {
    db.prepare("INSERT INTO accounts(id) VALUES ('acct-a')").run();
    db.prepare(`INSERT INTO cms_sites(id,account_id,name,slug,status,is_default)
      VALUES ('existing_1','acct-a','My company','my-company','active',0)`).run();
    const store = d1(db);
    assert.equal((await ensureDefaultCmsSite(store, "acct-a")).id, "existing_1");
    assert.equal((await listCmsSites(store, "acct-a")).length, 1);
    assert.equal((await listCmsSites(store, "acct-a"))[0].is_default, 1);
  } finally { db.close(); }
});
