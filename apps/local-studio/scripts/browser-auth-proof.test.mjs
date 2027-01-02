import test from "node:test";
import assert from "node:assert/strict";
import { browserAuthConfig, scopeBrowserStorage, assertBrowserContext, assertDashboardRoute, verifyBrowserSession, publicBrowserProof } from "./browser-auth-proof.mjs";

const destination = "https://qa.example.test/admin/dashboard";
const env = { BROWSER_SMOKE_AUTH_STATE: "qa.json", BROWSER_SMOKE_EXPECTED_ACCOUNT_ID: "acct_qa", BROWSER_SMOKE_READY_TEXT: "Dashboard" };
const config = browserAuthConfig(destination, env);

test("remote protected route cannot get an anonymous smoke verdict", () => {
  assert.throws(() => browserAuthConfig(destination, {}), /configuration_required/);
  assert.equal(browserAuthConfig("https://qa.example.test/", {}), null);
  assert.equal(browserAuthConfig("http://localhost:8080/admin/dashboard", {}), null);
  assert.throws(() => browserAuthConfig(destination, { ...env, BROWSER_SMOKE_AUTH_STATE: "../vault.json" }), /configuration_invalid/);
  assert.throws(() => browserAuthConfig("http://qa.example.test/admin/dashboard", env), /https_route/);
  assert.throws(() => browserAuthConfig(destination + "?token=private", env), /https_route/);
});

test("storage state excludes unrelated domains and origins", () => {
  const valid = { domain: ".example.test", name: "session", value: "test" };
  assert.deepEqual(scopeBrowserStorage({ cookies: [valid, { domain: "other.test" }],
    origins: [{ origin: "https://other.test" }, { origin: config.origin }] }, config.origin),
    { cookies: [valid], origins: [{ origin: config.origin }] });
  assert.throws(() => scopeBrowserStorage({ cookies: [{ domain: "other.test" }], origins: [] }, config.origin), /cookie_missing/);
});

const session = {ok:true,authenticated:true,auth_type:"local_studio_session",account_id:"acct_qa",session:{id:"test-session",account_id:"acct_qa"}};
test("account proof rejects API keys, wrong account, absent or mismatched browser session", () => {
  assert.doesNotThrow(() => assertBrowserContext(session, config.accountId));
  for (const wrong of [{...session, auth_type:"api_key"}, {...session, account_id:"acct_other"}, {...session, session:null}, {...session, session:{id:"test-session",account_id:"acct_other"}}, {ok:false}]) {
    assert.throws(() => assertBrowserContext(wrong, config.accountId), /session_mismatch/);
  }
});

test("a login redirect or another route is not dashboard acceptance", () => {
  assert.doesNotThrow(() => assertDashboardRoute(destination, config));
  assert.throws(() => assertDashboardRoute("https://qa.example.test/auth/login", config), /unexpected_route/);
  assert.throws(() => assertDashboardRoute("https://other.test/admin/dashboard", config), /unexpected_route/);
});

test("session verification rejects non-200 and never returns response payload", async () => {
  let disposed = 0;
  const page = status => ({ request: { get: async (url, options) => {
    assert.equal(url, "https://qa.example.test/api/sdk/context");
    assert.equal(options.maxRedirects, 0);
    return { status: () => status, json: async () => session, dispose: async () => { disposed++; } };
  } } });
  assert.equal(await verifyBrowserSession(page(200), config, 1000), undefined);
  await assert.rejects(verifyBrowserSession(page(401), config, 1000), /session_not_verified/);
  await assert.rejects(verifyBrowserSession(page(302), config, 1000), /session_not_verified/);
  assert.equal(disposed, 3);
});

test("authenticated terminal receipt excludes account and private proof artifacts", () => {
  const receipt = publicBrowserProof({ url: destination, verdictFile: "/private/qa.json", viewports: { desktop: { status: 200, title: "private title", bodyTextHash: "private hash", screenshot: "/private/dashboard.png", authenticationProof: { accountId: "acct_private", sessionVerified: true, ready: true }, horizontalOverflow: false, consoleErrors: ["private error"], pageErrors: [] } } });
  assert.deepEqual(receipt, { authenticated: true, viewports: { desktop: { status: 200, sessionVerified: true, ready: true, horizontalOverflow: false, consoleErrorCount: 1, pageErrorCount: 0 } }, divergesFromBaseline: false });
  assert.doesNotMatch(JSON.stringify(receipt), /private/);
});
