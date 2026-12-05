import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { oauthAad, sealOauthToken } from "../../../../packages/agentsam-vault/src/crypto/oauth-envelope.js";
import {
  listGitHubConnectionRepositories,
  resolveGithubConnectorAccess,
  resolveConnectorAccess,
  beginConnectorOAuth,
  completeConnectorOAuth,
  connectorStatus,
  connectorForCallback,
  isConnectorOAuthCallbackRequest,
  connectorProvider,
  isLocalStudioProviderGrant,
  disconnectConnector,
  handleConnectorWorkRequest,
  isConnectorWorkRequest,
  resolveRegisteredOAuthPlugin,
  registeredOAuthEntryUrl,
} from "./connector-oauth.js";

function fakeDb({ existingToken = null } = {}) {
  const log = [];
  let nonce = null;
  let grantPersisted = false;
  return {
    log,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              log.push({ sql, args });
              if (/^INSERT INTO oauth_state_nonces/.test(sql)) {
                nonce = { id: args[0], user_id: args[1], provider: args[2], state_hash: args[3],
                  code_verifier_encrypted: args[4], redirect_after: args[5], metadata_json:args[6], expires_at: args[7], consumed_at: null };
              }
              if (/^INSERT INTO user_oauth_tokens/.test(sql)) grantPersisted = true;
              if (/^UPDATE oauth_state_nonces SET consumed_at/.test(sql)) {
                if (!nonce || nonce.consumed_at) return { meta: { changes: 0 } };
                nonce.consumed_at = args[0];
              }
              return { meta: { changes: 1 } };
            },
            async first() {
              log.push({ sql, args });
              if (/FROM oauth_state_nonces/.test(sql)) return nonce && nonce.state_hash === args[0] && nonce.provider === args[1] ? nonce : null;
              if (/SELECT refresh_token_encrypted,\s*access_token_encrypted,\s*metadata_json/.test(sql)) {
                return existingToken;
              }
              if (/SELECT metadata_json FROM user_oauth_tokens/.test(sql)) {
                return {
                  metadata_json: JSON.stringify({ oauth_owner: "local-studio", oauth_client_id: "ghid" }),
                };
              }
              if (/FROM user_oauth_tokens/.test(sql) && /AS granted/.test(sql)) return grantPersisted && nonce?.consumed_at && args[0] === nonce.user_id && args[1] === nonce.provider.replace('connector_', '') ? { granted: 1 } : null;
              if (/FROM agentsam_plugins/.test(sql)) return { id: "plg_test_" + args[0] };
              return null;
            },
            async all() {
              log.push({ sql, args });
              if (/FROM agentsam_plugins/.test(sql)) {
                const provider = args[0];
                const drive = [
                  "https://www.googleapis.com/auth/drive",
                  "https://www.googleapis.com/auth/drive.file",
                  "https://www.googleapis.com/auth/drive.readonly",
                  "https://www.googleapis.com/auth/drive.metadata.readonly",
                  "https://www.googleapis.com/auth/drive.activity.readonly",
                ];
                const calendar = ["https://www.googleapis.com/auth/calendar.events"];
                const cloud = [
                  "https://www.googleapis.com/auth/cloud-platform.read-only",
                  "https://www.googleapis.com/auth/compute.readonly",
                  "https://www.googleapis.com/auth/cloud-platform",
                ];
                const defaults = provider === "google_drive"
                  ? ["openid", "email", "profile", "https://www.googleapis.com/auth/drive.file"]
                  : provider === "google_calendar"
                    ? ["openid", "email", "profile", "https://www.googleapis.com/auth/calendar.events"]
                    : provider === "google_cloud"
                      ? ["openid", "email", "profile", "https://www.googleapis.com/auth/cloud-platform.read-only"]
                      : ["offline_access"];
                const available = provider === "google_drive" ? drive
                  : provider === "google_calendar" ? calendar
                    : provider === "google_cloud" ? cloud : ["offline_access"];
                const required = provider === "google_drive" ? ["https://www.googleapis.com/auth/drive.file"]
                  : provider === "google_calendar" ? ["https://www.googleapis.com/auth/calendar.events"]
                    : provider === "google_cloud" ? ["https://www.googleapis.com/auth/cloud-platform.read-only"] : [];
                return { results: [{
                  id: "plg_" + provider,
                  plugin_key: provider.replace("_", "-"),
                  config_json: JSON.stringify({ oauth_permissions: {
                    default_scopes: defaults,
                    required_scopes: required,
                    available_scopes: available,
                  } }),
                }] };
              }
              return { results: [] };
            },
          };
        },
        async run() { log.push({ sql, args: [] }); return { meta: { changes: 1 } }; },
      };
    },
  };
}

const env = (db = fakeDb()) => ({
  DB: db,
  VAULT_MASTER_KEY: "a".repeat(64),
  GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret",
  GOOGLE_CHROME_EXTENSION_CLIENT_ID: "agent-desktop-client",
  GITHUB_CLIENT_ID: "ghid", GITHUB_CLIENT_SECRET: "ghsecret",
});

const post = (path, body) => new Request("https://agentsam.inneranimalmedia.com" + path, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}),
});

test("route matcher admits registered Google Cloud and existing connector providers", () => {
  assert.ok(isConnectorWorkRequest("/api/work/connect/github/start"));
  assert.ok(isConnectorWorkRequest("/api/work/connect/google_calendar/disconnect"));
  assert.ok(isConnectorWorkRequest("/api/work/connect/google_cloud/start"));
  assert.ok(!isConnectorWorkRequest("/api/work/connect/google_gmail/start"));
  assert.ok(!isConnectorWorkRequest("/api/work/connect/github/start/extra"));
  for (const [path, state] of [
    ["/api/oauth/google/callback", "gdrive_state"],
    ["/api/oauth/google/callback", "gcal_state"],
    ["/api/oauth/google/callback", "gcp_state"],
    ["/api/oauth/github/callback", "ghub_state"],
  ]) {
    const request = new Request("https://agentsam.inneranimalmedia.com" + path + "?state=" + state);
    assert.ok(isConnectorOAuthCallbackRequest(request));
    assert.ok(connectorForCallback(request));
  }
  assert.ok(!isConnectorOAuthCallbackRequest(new Request("https://agentsam.inneranimalmedia.com/api/oauth/google/callback?state=unknown")));
  assert.ok(isConnectorOAuthCallbackRequest(new Request("https://agentsam.inneranimalmedia.com/api/oauth/github/callback")));
  assert.ok(!isConnectorOAuthCallbackRequest(new Request("https://agentsam.inneranimalmedia.com/api/oauth/other/callback?state=gdrive_state")));
});

for (const [key, authHost, cb, prefix] of [
  ["google_drive", "accounts.google.com", "/api/oauth/google/callback", "gdrive_"],
  ["google_calendar", "accounts.google.com", "/api/oauth/google/callback", "gcal_"],
  ["google_cloud", "accounts.google.com", "/api/oauth/google/callback", "gcp_"],
  ["github", "github.com", "/api/oauth/github/callback", "ghub_"],
]) {
  test(`${key}: start -> callback persists encrypted grant and installation`, async (t) => {
    const e = env();
    let calendarDb;
    if (key === "google_calendar") {
      calendarDb = new DatabaseSync(":memory:");
      t.after(() => calendarDb.close());
      calendarDb.exec(`CREATE TABLE user_oauth_tokens (
        account_id TEXT, provider TEXT, account_identifier TEXT, access_token_encrypted TEXT,
        refresh_token_encrypted TEXT, scopes TEXT, expires_at INTEGER, metadata_json TEXT,
        is_active INTEGER, created_at INTEGER, updated_at INTEGER, revoked_at INTEGER,
        refresh_failure_count INTEGER, last_refresh_error_code TEXT,
        PRIMARY KEY (account_id, provider, account_identifier)
      );
      INSERT INTO user_oauth_tokens
        (account_id, provider, account_identifier, access_token_encrypted, is_active, metadata_json)
        VALUES ('au_test', 'google_calendar', 'info@inneranimals.com', 'legacy-ciphertext', 1, '{}');`);
      const originalPrepare = e.DB.prepare.bind(e.DB);
      e.DB.prepare = (sql) => {
        if (sql.startsWith("PRAGMA")) return originalPrepare(sql);
        if (!sql.includes("user_oauth_tokens")) return originalPrepare(sql);
        const statement = calendarDb.prepare(sql);
        return { bind: (...args) => {
          e.DB.log.push({ sql, args });
          return {
            first: async () => statement.get(...args) || null,
            all: async () => ({ results: statement.all(...args) }),
            run: async () => ({ meta: { changes: Number(statement.run(...args).changes) } }),
          };
        } };
      };
    }
    const hasOwnerColumn = key === "google_drive";
    if (hasOwnerColumn) {
      const originalPrepare = e.DB.prepare.bind(e.DB);
      e.DB.prepare = (sql) => sql.includes("PRAGMA table_info(user_oauth_tokens)")
        ? { all: async () => ({ results: [{ name: "oauth_owner" }, { name: "oauth_client_id" }] }) }
        : originalPrepare(sql);
    }
    const res = await beginConnectorOAuth(post(`/api/work/connect/${key}/start`, { return_to: "/admin/settings/customize?view=plugins" }), e, "au_test", key);
    const { authorize_url } = await res.json();
    const auth = new URL(authorize_url);
    const stateWrite = e.DB.log.find((entry) => /INSERT INTO oauth_state_nonces/.test(entry.sql));
    assert.ok(stateWrite, "PKCE state was persisted");
    const stateMetadata = JSON.parse(stateWrite.args[6]);
    assert.equal(stateMetadata.oauth_owner, "local-studio");
    assert.equal(stateMetadata.oauth_client_id, key === "github" ? e.GITHUB_CLIENT_ID : e.GOOGLE_CLIENT_ID);
    assert.equal(auth.host, authHost);
    assert.equal(auth.searchParams.get("redirect_uri"), "https://agentsam.inneranimalmedia.com" + cb);
    const state = auth.searchParams.get("state");
    assert.ok(state.startsWith(prefix));
    assert.ok(auth.searchParams.get("code_challenge"));
    if (key === "github") { assert.equal(auth.searchParams.get("client_id"), e.GITHUB_CLIENT_ID); assert.equal(auth.searchParams.has("scope"), false); }
    else {
      assert.equal(auth.searchParams.get("access_type"), "offline");
      assert.equal(auth.searchParams.get("prompt"), "consent");
    }

    const callback = new Request("https://agentsam.inneranimalmedia.com" + cb + "?code=abc&state=" + state);
    assert.equal(connectorForCallback(callback)?.provider, key);

    const realFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = realFetch; });
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("token")) return Response.json({ access_token: "at", refresh_token: key === "github" ? undefined : "rt", expires_in: key === "github" ? undefined : 3600, scope: "x y" });
      if (u.includes("api.github.com")) return Response.json({ login: "SamPrimeaux", name: "Sam" });
      return Response.json({ email: "Info@InnerAnimals.com" });
    };
    const done = await completeConnectorOAuth(callback, e);
    assert.equal(done.status, 302);
    const loc = new URL(done.headers.get("location"));
    assert.equal(loc.pathname, "/admin/settings/customize");
    assert.equal(loc.searchParams.get("provider"), key);

    const upsert = e.DB.log.find((l) => /INSERT INTO user_oauth_tokens/.test(l.sql));
    assert.ok(upsert, "token upsert ran");
    const providerIndex = hasOwnerColumn ? 3 : 1;
    const accountIndex = hasOwnerColumn ? 4 : 2;
    const accessIndex = hasOwnerColumn ? 5 : 3;
    const metadataIndex = hasOwnerColumn ? 9 : 7;
    if (hasOwnerColumn) {
      assert.equal(upsert.args[1], "local-studio");
      assert.equal(upsert.args[2], e.GOOGLE_CLIENT_ID);
      assert.match(upsert.sql, /ON CONFLICT\(account_id, oauth_owner, provider, account_identifier\)/);
    }
    assert.equal(upsert.args[providerIndex], key === "github" ? key : "local-studio:" + key);
    if (calendarDb) {
      const legacy = calendarDb.prepare(
        "SELECT access_token_encrypted FROM user_oauth_tokens WHERE provider='google_calendar'"
      ).get();
      assert.equal(legacy.access_token_encrypted, "legacy-ciphertext");
      assert.equal(calendarDb.prepare("SELECT COUNT(*) AS count FROM user_oauth_tokens").get().count, 2);
      const listed = await connectorStatus(e, "au_test", key);
      assert.deepEqual(listed.map(row => row.id), ["google_calendar:info@inneranimals.com"]);
    }
    assert.equal(upsert.args[accountIndex], key === "github" ? "SamPrimeaux" : "info@inneranimals.com");
    assert.notEqual(upsert.args[accessIndex], "at", "access token is sealed, not plaintext");
    const grantMetadata = JSON.parse(upsert.args[metadataIndex]);
    assert.equal(grantMetadata.oauth_owner, "local-studio");
    assert.equal(grantMetadata.product, "local-studio");
    assert.equal(grantMetadata.oauth_client_id, key === "github" ? e.GITHUB_CLIENT_ID : e.GOOGLE_CLIENT_ID);
    assert.ok(e.DB.log.some((l) => /INSERT INTO agentsam_plugin_installations/.test(l.sql)));

    // The authorization code is single-use. A repeated browser callback may
    // redirect to the existing installed grant, but must not exchange it again.
    const previousExchanges = e.DB.log.filter(entry => /INSERT INTO user_oauth_tokens/.test(entry.sql)).length;
    const replay = await completeConnectorOAuth(callback, e);
    assert.equal(replay.status, 302);
    assert.match(replay.headers.get('location') || '', /result=connected/);
    assert.equal(e.DB.log.filter(entry => /INSERT INTO user_oauth_tokens/.test(entry.sql)).length, previousExchanges);
  });
}

test("connector OAuth refuses to overwrite a Local Studio grant from another client", async (t) => {
  const existingToken = {
    metadata_json: JSON.stringify({ oauth_owner: "local-studio", oauth_client_id: "other-local-studio-client" }),
    access_token_encrypted: "existing-ciphertext",
    refresh_token_encrypted: "existing-refresh-ciphertext",
  };
  const db = fakeDb({ existingToken });
  const e = env(db);
  const start = await beginConnectorOAuth(
    post("/api/work/connect/github/start", { return_to: "/admin/settings/customize" }),
    e,
    "au_test",
    "github",
  );
  const { authorize_url } = await start.json();
  const state = new URL(authorize_url).searchParams.get("state");
  const callback = new Request(`https://agentsam.inneranimalmedia.com/api/oauth/github/callback?code=abc&state=${state}`);
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes("token")) return Response.json({ access_token: "new-token" });
    return Response.json({ login: "SamPrimeaux", name: "Sam" });
  };
  const result = await completeConnectorOAuth(callback, e);
  assert.equal(result.status, 409);
  assert.equal(db.log.some((entry) => /INSERT INTO user_oauth_tokens/.test(entry.sql)), false);
});

test("disconnect revokes token and resets installation", async () => {
  const e = env();
  const out = await disconnectConnector(e, "au_test", "github:SamPrimeaux");
  assert.deepEqual(out, { ok: true, provider: "github" });
  assert.ok(e.DB.log.some((l) => /SET is_active = 0/.test(l.sql) && l.args.includes("SamPrimeaux")));
  assert.ok(e.DB.log.some((l) => /setup_status = 'unconfigured'/.test(l.sql)));
  await assert.rejects(() => disconnectConnector(e, "au_test", "google_gmail:x@y.z"), /connection_required/);
});

test("missing client config fails closed", async () => {
  const e = env(); e.GITHUB_CLIENT_SECRET = "";
  const res = await handleConnectorWorkRequest(post("/api/work/connect/github/start"), e, "au_test");
  assert.equal(res.status, 503);
});

test("GitHub repository read uses only the account-bound sealed grant and never exposes tokens", async () => {
  const account = "au_user23";
  const e = env();
  const token = "test_github_access_token_secret";
  const encoded = await sealOauthToken(e.VAULT_MASTER_KEY,token,oauthAad("github",account,"user23"));
  let lookedUpAccount=null,lookedUpUser=null,providerAuth="";
  e.DB={prepare(sql){
    assert.match(sql,/account_id\s*=\s*\?/);
    return {bind(...args){lookedUpAccount=args[0];lookedUpUser=args[1];return {async first(){
      if(args[0]!==account||args[1]!=="user23")return null;
      return {account_identifier:"user23",access_token_encrypted:encoded,expires_at:null,metadata_json:JSON.stringify({scope_provenance:"github_installation_permissions",oauth_owner:"local-studio",oauth_client_id:"ghid"})};
    }};}};
  }};
  const read=async (url, options)=>{
    assert.equal(new URL(url).hostname,"api.github.com");
    providerAuth=options.headers.authorization;
    return Response.json([{id:1,full_name:"user23/my-project",private:true,default_branch:"main",permissions:{push:true,pull:true,admin:false},description:"Project"}]);
  };
  const path="https://agentsam.inneranimalmedia.com/api/work/github/repos?connection_id=github%3Auser23";
  const success=await listGitHubConnectionRepositories(new Request(path),e,account,read);
  assert.equal(success.status,200);
  const result=await success.json();
  assert.equal(result.repositories[0].fullName,"user23/my-project");
  assert.equal(result.repositories[0].permissions.push,true);
  assert.equal(lookedUpAccount,account);
  assert.equal(lookedUpUser,"user23");
  assert.equal(providerAuth,"Bearer "+token);
  assert.ok(!JSON.stringify(result).includes(token));
  assert.ok(!JSON.stringify(result).includes(encoded));
  const denied=await listGitHubConnectionRepositories(new Request(path),e,"au_other",read);
  assert.equal(denied.status,404);
  const invalid=await listGitHubConnectionRepositories(new Request(path.replace("user23","../../evil")),e,account,read);
  assert.equal(invalid.status,400);
  assert.ok(isConnectorWorkRequest("/api/work/github/repos"));
});

test("GitHub repository read rejects missing grants and revoked provider responses", async () => {
  const e=env();
  const missing=await listGitHubConnectionRepositories(new Request("https://agentsam.inneranimalmedia.com/api/work/github/repos?connection_id=github%3Anope"),e,"au_missing",async()=>{throw new Error("network should not be called");});
  assert.equal(missing.status,404);
  const encoded=await sealOauthToken(e.VAULT_MASTER_KEY,"test_revoke_token",oauthAad("github","au_one","owner"));
  e.DB={prepare(sql){return {bind(){return {async first(){return {account_identifier:"owner",access_token_encrypted:encoded,expires_at:null,metadata_json:JSON.stringify({scope_provenance:"github_installation_permissions",oauth_owner:"local-studio",oauth_client_id:"ghid"})};}};}};}};
  const revoked=await listGitHubConnectionRepositories(new Request("https://agentsam.inneranimalmedia.com/api/work/github/repos?connection_id=github%3Aowner"),e,"au_one",async()=>Response.json({message:"Requires reauthorization"},{status:401}));
  assert.equal(revoked.status,403);
  assert.equal((await revoked.json()).error,"github_repository_access_denied");
});


test("expired GitHub App user token refreshes before the account-scoped repository read", async () => {
  const e=env(), owner="au_refresh_owner", account="ExampleOwner";
  const aad=oauthAad("github",owner,account);
  const oldAccess=await sealOauthToken(e.VAULT_MASTER_KEY,"old-expired-access",aad);
  const refresh=await sealOauthToken(e.VAULT_MASTER_KEY,"refresh-once",aad);
  const oldExpiry=Math.floor(Date.now()/1000)-50;
  const events=[];
  e.DB={prepare(sql){return {bind(...args){return {
    async first(){
      assert.match(sql,/account_id=\?/);
      assert.deepEqual(args,[owner,account,"ghid"]);
      return {account_identifier:account,access_token_encrypted:oldAccess,refresh_token_encrypted:refresh,expires_at:oldExpiry,metadata_json:JSON.stringify({scope_provenance:"github_installation_permissions",oauth_owner:"local-studio",oauth_client_id:"ghid"})};
    },
    async run(){
      events.push({sql,args});
      return {meta:{changes:1}};
    },
  };}};}};
  const fetcher=async (url,options)=>{
    if(String(url).startsWith("https://api.github.com/")){
      assert.equal(options.headers.authorization,"Bearer fresh-access");
      return Response.json([{id:7,full_name:"ExampleOwner/repo",default_branch:"main"}]);
    }
    assert.equal(options.method,"POST");
    assert.equal(options.body.get("grant_type"),"refresh_token");
    assert.equal(options.body.get("refresh_token"),"refresh-once");
    return Response.json({access_token:"fresh-access",refresh_token:"next-refresh",expires_in:28800});
  };
  const response=await listGitHubConnectionRepositories(new Request(
    "https://agentsam.inneranimalmedia.com/api/work/github/repos?connection_id=github%3AExampleOwner"
  ),e,owner,fetcher);
  assert.equal(response.status,200);
  const json=await response.json();
  assert.equal(json.repositories[0].fullName,"ExampleOwner/repo");
  assert.equal(events.length,2,"refresh lease and rotated token persisted to account row");
  assert.ok(!JSON.stringify(json).includes("fresh-access"),"no secret returned to browser");
});

test("repository transport failure is redacted but distinguishes timeout",async()=>{
  const e=env(),owner="au_timeout",account="ExampleOwner";
  const encrypted=await sealOauthToken(e.VAULT_MASTER_KEY,"existing-account-token",oauthAad("github",owner,account));
  e.DB={prepare(){return {bind(){return {async first(){return {access_token_encrypted:encrypted,expires_at:null,metadata_json:JSON.stringify({scope_provenance:"github_installation_permissions",oauth_owner:"local-studio",oauth_client_id:"ghid"})};}};}};}};
  const response=await listGitHubConnectionRepositories(new Request(
    "https://agentsam.inneranimalmedia.com/api/work/github/repos?connection_id=github%3AExampleOwner"
  ),e,owner,async()=>{const error=new Error("sensitive upstream URL and bearer text");error.name="TimeoutError";throw error;});
  assert.equal(response.status,502);
  const result=await response.json();
  assert.deepEqual(result,{ok:false,error:"github_repositories_unreachable",reason:"timeout"});
  assert.ok(!JSON.stringify(result).includes("sensitive"));
});

function envWithRegisteredPlugin(plugin) {
  const e=env();
  const original=e.DB.prepare.bind(e.DB);
  e.DB.prepare=(sql)=> {
    if (sql.includes("FROM agentsam_plugins WHERE id=?")) return {
      bind:(id)=>({first:async()=> id===plugin.id ? plugin : null}),
    };
    return original(sql);
  };
  return e;
}

test("registered plugin OAuth rejects InnerAnimalMedia IAM routes and oauth_via_iam", async () => {
  const base = {
    id: 'plg_abcdef123456', plugin_key: 'google-drive', provider_key: 'google_drive',
    plugin_kind: 'oauth', config_json: '{}',
  };
  const iamUrlEnv = envWithRegisteredPlugin({
    ...base, auth_type: 'oauth',
    oauth_connect_url: 'https://inneranimalmedia.com/api/integrations/google_drive/connect',
  });
  const iamUrlPlugin = await resolveRegisteredOAuthPlugin(iamUrlEnv, base.id);
  assert.ok(iamUrlPlugin);
  assert.equal(registeredOAuthEntryUrl(iamUrlPlugin, 'https://agentsam.inneranimalmedia.com', '/admin'), null);

  const iamAuthType = envWithRegisteredPlugin({
    ...base, auth_type: 'oauth_via_iam',
    oauth_connect_url: '/api/oauth/google/start',
  });
  assert.equal(await resolveRegisteredOAuthPlugin(iamAuthType, base.id), null);
});

test("registered plugin OAuth permits only same-origin Local Studio entrypoints", () => {
  const origin = 'https://agentsam.inneranimalmedia.com';
  assert.equal(
    registeredOAuthEntryUrl({ connectUrl: '/api/oauth/custom/start' }, origin, '/admin'),
    `${origin}/api/oauth/custom/start?return_to=%2Fadmin`,
  );
  assert.equal(
    registeredOAuthEntryUrl({ connectUrl: 'https://inneranimalmedia.com/api/oauth/custom/start' }, origin, '/admin'),
    null,
  );
  assert.equal(
    registeredOAuthEntryUrl({ connectUrl: '/api/integrations/google_drive/connect' }, origin, '/admin'),
    null,
  );
});

test("Google Drive plugin ID resolves the existing OAuth flow instead of hardcoded UI URLs",async()=>{
  const plugin={
    id:'plg_2ca659475bd1ee6a',
    plugin_key:'google-drive',provider_key:'google_drive',plugin_kind:'oauth',auth_type:'oauth',
    oauth_connect_url:'/api/oauth/google/start',
    config_json:'{}',
  };
  const e=envWithRegisteredPlugin(plugin);
  assert.equal((await resolveRegisteredOAuthPlugin(e,plugin.id)).provider,'google_drive');
  const route='/api/work/connect/plugins/'+plugin.id+'/start';
  assert.ok(isConnectorWorkRequest(route));
  const response=await handleConnectorWorkRequest(post(route,{return_to:'/admin/agentsam'}),e,'au_test');
  assert.equal(response.status,200);
  const body=await response.json();
  assert.ok(body.authorize_url.startsWith('https://accounts.google.com/'));
  const auth=new URL(body.authorize_url);
  assert.ok(auth.searchParams.get('scope').includes('drive.file'));
  assert.equal(auth.searchParams.get('redirect_uri'),'https://agentsam.inneranimalmedia.com/api/oauth/google/callback');
});

test("Cloudflare parent plugin connects through its registered host flow and preserves explicit pack selection",async()=>{
  const plugin={
    id:'plg_7e87811e8fc59e99',plugin_key:'cloudflare',provider_key:'cloudflare',
    plugin_kind:'oauth',auth_type:'oauth',
    oauth_connect_url:'/api/connections/cloudflare/start',
    config_json:JSON.stringify({oauth_permissions:{version:1,default_packs:['store','build','create']}}),
  };
  const e=envWithRegisteredPlugin(plugin);
  const cloudflareAccount = 'a'.repeat(32);
  const response=await handleConnectorWorkRequest(
    post('/api/work/connect/plugins/'+plugin.id+'/start',{
      return_to:'/media?source=r2',packs:['create'],connection_id:'cloudflare:'+cloudflareAccount,
    }),e,'au_test');
  const body=await response.json();
  assert.equal(response.status,200);
  const target=new URL(body.authorize_url);
  assert.equal(target.origin,'https://agentsam.inneranimalmedia.com');
  assert.equal(target.pathname,'/api/connections/cloudflare/start');
  assert.equal(target.searchParams.get('packs'),'create');
  assert.equal(target.searchParams.get('return_to'),'/media?source=r2');
  assert.equal(target.searchParams.get('connection_id'),cloudflareAccount);
  assert.equal(target.searchParams.has('account_id'),false);
  assert.equal(registeredOAuthEntryUrl({...plugin,connectUrl:'https://evil.example/steal'},target.origin),null);
});

test("Cloudflare domain plugin connects through its registered host flow and preserves explicit pack selection",async()=>{
  const plugin={
    id:'plg_cfd3e10d2caa9011',plugin_key:'cloudflare-developer-platform',provider_key:'cloudflare',
    plugin_kind:'oauth',auth_type:'oauth',
    oauth_connect_url:'/api/connections/cloudflare/start?packs=cloudflare-developer-platform',
    config_json:JSON.stringify({oauth_permissions:{version:1,default_packs:[],packs:[{id:'cloudflare-developer-platform',scopes:['workers-scripts.read']}]}}),
  };
  const e=envWithRegisteredPlugin(plugin);
  const response=await handleConnectorWorkRequest(
    post('/api/work/connect/plugins/'+plugin.id+'/start',{return_to:'/admin/agentsam',packs:['cloudflare-developer-platform']}),e,'au_test');
  const body=await response.json();
  assert.equal(response.status,200);
  const target=new URL(body.authorize_url);
  assert.equal(target.origin,'https://agentsam.inneranimalmedia.com');
  assert.equal(target.pathname,'/api/connections/cloudflare/start');
  assert.equal(target.searchParams.get('packs'),'cloudflare-developer-platform');
  assert.equal(target.searchParams.get('return_to'),'/admin/agentsam');
  assert.equal(registeredOAuthEntryUrl({...plugin,connectUrl:'https://evil.example/steal'},target.origin),null);
});


test("plugin resolver does not invent OAuth for unknown or non-OAuth plugin IDs",async()=>{
  const plugin={
    id:'plg_1234567890abcdef',plugin_key:'other',provider_key:'other',
    plugin_kind:'native',auth_type:'none',oauth_connect_url:'https://evil.example/login',config_json:'{}',
  };
  const e=envWithRegisteredPlugin(plugin);
  assert.equal(await resolveRegisteredOAuthPlugin(e,plugin.id),null);
  const response=await handleConnectorWorkRequest(
    post('/api/work/connect/plugins/'+plugin.id+'/start'),e,'au_test');
  assert.equal(response.status,404);
});

test('Drive reconnect retains the selected account full-drive permission instead of downgrading to drive.file',async()=>{
  const e=env();
  const old=e.DB.prepare.bind(e.DB);
  e.DB.prepare=(sql)=>{
    if(sql.includes("ORDER BY LOWER(provider)=? DESC LIMIT 1"))return {
      bind:(owner,provider,_storageProvider,account)=>({first:async()=>owner==='au_test'&&provider==='google_drive'&&account==='connected@example.com'
        ? {scopes:'https://www.googleapis.com/auth/drive',metadata_json:JSON.stringify({oauth_owner:'local-studio',oauth_client_id:'gid'})} : null}),
    };
    return old(sql);
  };
  const response=await beginConnectorOAuth(post('/api/work/connect/google_drive/start',{
    return_to:'/admin/agentsam',connection_id:'google_drive:connected@example.com',
  }),e,'au_test','google_drive');
  assert.equal(response.status,200);
  const data=await response.json();
  const url=new URL(data.authorize_url);
  const scopes=url.searchParams.get('scope').split(' ');
  assert.ok(scopes.includes('https://www.googleapis.com/auth/drive'));
  assert.ok(scopes.includes('https://www.googleapis.com/auth/drive.file'));
  assert.ok(!scopes.includes('https://www.googleapis.com/auth/calendar.events'));
});
test('Google Drive can request catalog-approved read-only media access for a new connection',async()=>{
  const e=env();
  const old=e.DB.prepare.bind(e.DB);
  e.DB.prepare=(sql)=>{
    return old(sql);
  };
  const response=await beginConnectorOAuth(post('/api/work/connect/google_drive/start',{
    return_to:'/media?source=drive',
    requested_scopes:['https://www.googleapis.com/auth/drive.readonly'],
  }),e,'au_test','google_drive');
  assert.equal(response.status,200);
  const data=await response.json();
  const scopes=new URL(data.authorize_url).searchParams.get('scope').split(' ');
  assert.deepEqual(scopes,['https://www.googleapis.com/auth/drive.readonly']);
});

test('OAuth account mismatch cannot inherit unrelated provider permissions',async()=>{
  const response=await beginConnectorOAuth(post('/api/work/connect/google_drive/start',{
    connection_id:'github:connected@example.com',
  }),env(),'au_test','google_drive');
  assert.equal(response.status,503);
  assert.equal((await response.json()).error,'oauth_account_provider_mismatch');
});

test('GitHub connector rejects a sign-in grant or a different app client', async () => {
  for (const metadata_json of ['{}', JSON.stringify({scope_provenance:'github_installation_permissions',oauth_client_id:'other-client'})]) {
    const e=env(); e.DB={prepare(){return {bind(){return {async first(){return {metadata_json,expires_at:null}}}}}}};
    const result=await resolveGithubConnectorAccess(e,'au_fixture','owner',{fetchImpl:async()=>{throw Error('unexpected provider call')}});
    assert.deepEqual(result,{ok:false,code:'github_oauth_reconnect_required'});
  }
});

test('GitHub refresh lease contention prevents replaying a rotating refresh token',async()=>{
  const e=env(),aad=oauthAad('github','au_fixture','owner');
  const row={metadata_json:JSON.stringify({scope_provenance:'github_installation_permissions',oauth_owner:'local-studio',oauth_client_id:'ghid'}),expires_at:Math.floor(Date.now()/1000)-60,refresh_token_encrypted:await sealOauthToken(e.VAULT_MASTER_KEY,'fixture-refresh',aad)};
  e.DB={prepare(){return {bind(){return {async first(){return row},async run(){return {meta:{changes:0}}}}}}}};
  const result=await resolveGithubConnectorAccess(e,'au_fixture','owner',{fetchImpl:async()=>{throw Error('refresh token must not be replayed')}});
  assert.equal(result.code,'github_oauth_refresh_concurrent_retry');
});


test("Google connector access rejects another application's provider grant", async () => {
  const e=env();
  const account="drive@example.com", user="au_fixture";
  const aad=oauthAad("google_drive",user,account);
  const encrypted=await sealOauthToken(e.VAULT_MASTER_KEY,"foreign-access",aad);
  const original=e.DB.prepare.bind(e.DB);
  e.DB.prepare=(sql)=>{
    if(sql.includes("SELECT provider, account_identifier, access_token_encrypted")) return {
      bind:()=>({first:async()=>({
        account_identifier:account,
        access_token_encrypted:encrypted,
        refresh_token_encrypted:null,
        scopes:"https://www.googleapis.com/auth/drive.file",
        expires_at:null,
        metadata_json:JSON.stringify({oauth_owner:"inneranimalmedia",oauth_client_id:"iam-google-client"}),
      })}),
    };
    return original(sql);
  };
  const result=await resolveConnectorAccess(e,user,"google_drive",account);
  assert.deepEqual(result,{ok:false,code:"oauth_reconnect_required"});
});


test("Google connector grants require the exact Local Studio OAuth owner and client", () => {
  const env = { GOOGLE_CLIENT_ID: "local-studio-google-client" };
  const provider = connectorProvider("google_drive");
  assert.equal(isLocalStudioProviderGrant({
    metadata_json: JSON.stringify({ oauth_owner: "local-studio", oauth_client_id: env.GOOGLE_CLIENT_ID }),
  }, env, provider), true);
  assert.equal(isLocalStudioProviderGrant({
    metadata_json: JSON.stringify({ product: "agentsam-work", oauth_client_id: env.GOOGLE_CLIENT_ID }),
  }, env, provider), false);
  assert.equal(isLocalStudioProviderGrant({
    oauth_owner: "local-studio", oauth_client_id: "another-client", metadata_json: "{}",
  }, env, provider), false);
  assert.equal(isLocalStudioProviderGrant({
    metadata_json: JSON.stringify({ oauth_owner: "local-studio", oauth_client_id: "legacy-local-studio" }),
  }, env, provider), false);
});


test("OAuth token persistence leaves plugin health unknown until a provider probe", async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./connector-oauth.js', import.meta.url), 'utf8');
  assert.match(source, /VALUES \(\?, \?, \?, 1, 'connected', \?, 'unknown', NULL, NULL/);
  assert.match(source, /health_status = 'unknown'/);
  assert.match(source, /last_health_at = NULL, last_healthy_at = NULL/);
});
