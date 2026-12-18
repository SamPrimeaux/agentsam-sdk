import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { StudioIdentityUnavailableError, resolveStudioSession, resolveStudioSessionUser, resolveStudioAccountIdForUser, guardStudioDocumentSession, guardStudioAdminBoundary } from './studio-session.js';

const app = {id:'local-studio'};
const DB = {prepare(){throw new Error('identity test factory owns the session lookup');}};
const request = (path='/settings/themes') => new Request('https://studio.example'+path,{headers:{cookie:'opaque-session=example'}});
const options = (sessionFromRequest) => ({app,routeRegistry:{},createIdentity:()=>({sessionFromRequest})});

test('credential absence does not query identity or require a datastore', async () => {
  const user=await resolveStudioSessionUser(new Request('https://studio.example/admin/home'),{},options(()=>{throw Error('must not query');}));
  assert.equal(user,null);
});
test('the resolver passes the original request to the existing identity authority', async () => {
  const source=request();let observed;
  const user=await resolveStudioSessionUser(source,{DB},options(async req=>{observed=req;return {user:{id:'account-a'}};}));
  assert.equal(observed,source);assert.equal(user.id,'account-a');
});
test('a verified expired session is absent; missing DB and lookup failures are unavailable', async () => {
  assert.equal(await resolveStudioSessionUser(request(),{DB},options(async()=>null)),null);
  await assert.rejects(resolveStudioSessionUser(request(),{},options(async()=>null)),StudioIdentityUnavailableError);
  await assert.rejects(resolveStudioSessionUser(request(),{DB},options(async()=>{throw Error('private database detail');})),StudioIdentityUnavailableError);
});
test('all document paths preserve their requested destination on verified absence', async () => {
  for(const path of ['/admin/home','/admin/agentsam','/admin/cad','/admin/moviemode','/admin/settings/themes?filter=mine','/admin/artifacts','/admin/collaborate']) {
    const response=await guardStudioDocumentSession(request(path),{resolveUser:async()=>null,loginPath:'/auth/login'});
    assert.equal(response.status,302);const target=new URL(response.headers.get('location'));
    assert.equal(target.pathname,'/auth/login');assert.equal(target.searchParams.get('next'),path);
    assert.match(response.headers.get('cache-control'),/no-store/);
  }
});
test('identity outage returns a retryable 503, never a login redirect or permissive fallthrough', async () => {
  const response=await guardStudioDocumentSession(request(),{resolveUser:async()=>{throw new StudioIdentityUnavailableError();},loginPath:'/auth/login'});
  assert.equal(response.status,503);assert.equal(response.headers.get('location'),null);
  assert.equal(response.headers.get('retry-after'),'5');
  assert.deepEqual(await response.json(),{ok:false,error:'identity_unavailable',retryable:true});
});
test('only a verified principal permits the document and unrelated failures still fail closed', async () => {
  assert.equal(await guardStudioDocumentSession(request(),{resolveUser:async()=>({id:'account-a'}),loginPath:'/auth/login'}),null);
  await assert.rejects(guardStudioDocumentSession(request(),{resolveUser:async()=>{throw Error('unexpected');},loginPath:'/auth/login'}));
});

test('an anonymous user cannot cross any admin route, including site-owned theme drafts', async () => {
  const next = '/admin/theme-project-editor?site_id=site-a&project=theme_plain-jane';
  for (const route of ['/admin', '/admin/', '/admin/store?theme_sku=iam.theme.plain-jane&action=try',
    next, '/admin/theme-code-editor?site_id=site-a&project=theme_plain-jane',
    '/admin/host-config.js', '/admin/custom-random-route']) {
    const denied = await guardStudioAdminBoundary(new Request('https://studio.example' + route), {
      resolveUser: async () => null, loginPath: '/auth/login',
    });
    assert.equal(denied.status, 302, route);
    const login = new URL(denied.headers.get('location'));
    assert.equal(login.pathname, '/auth/login');
    assert.equal(login.searchParams.get('next'), route);
    assert.equal(denied.headers.get('cache-control'), 'private, no-store');
  }
});

test('admin mutations require a real account, not an untrusted client identity', async () => {
  const request = new Request('https://studio.example/admin/theme-project-editor', {
    method: 'POST', headers: { 'x-account-id': 'claimed-account' },
  });
  const denied = await guardStudioAdminBoundary(request, {
    resolveUser: async () => null, loginPath: '/auth/login',
  });
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).error, 'unauthorized');
});

test('admin routing requires verified identity and fails closed when identity is unavailable', async () => {
  const request = new Request('https://studio.example/admin/theme-project-editor?site_id=site-a');
  assert.equal(await guardStudioAdminBoundary(request, {
    resolveUser: async () => ({ id: 'real-session-account' }), loginPath: '/auth/login',
  }), null);
  const unavailable = await guardStudioAdminBoundary(request, {
    resolveUser: async () => { throw new StudioIdentityUnavailableError(); }, loginPath: '/auth/login',
  });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('location'), null);
  const publicRoute = await guardStudioAdminBoundary(new Request('https://studio.example/auth/signup'), {
    resolveUser: async () => { throw Error('identity must not be checked for signup'); },
    loginPath: '/auth/login',
  });
  assert.equal(publicRoute, null);
  const loginAlias = await guardStudioAdminBoundary(new Request('https://studio.example/admin/login'), {
    resolveUser: async () => { throw Error('login alias must remain reachable'); }, loginPath: '/auth/login',
  });
  assert.equal(new URL(loginAlias.headers.get('location')).pathname, '/auth/login');
  const loginAliasWithNext = await guardStudioAdminBoundary(new Request(
    'https://studio.example/admin/login?next=%2Fadmin%2Fstore%3Faction%3Dtry'), {
    resolveUser: async () => { throw Error('login alias must remain reachable'); }, loginPath: '/auth/login',
  });
  assert.equal(new URL(loginAliasWithNext.headers.get('location')).searchParams.get('next'),
    '/admin/store?action=try');
});


test('account-owned settings use the verified session account and membership', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`
    CREATE TABLE accounts(id TEXT, status TEXT);
    CREATE TABLE auth_users(id TEXT, default_account_id TEXT);
    CREATE TABLE account_memberships(account_id TEXT, user_id TEXT, status TEXT);
    INSERT INTO auth_users VALUES ('user-1','account-default'),('user-2','account-default'),('user-3',NULL);
    INSERT INTO accounts VALUES
      ('user-1','active'),('user-3','active'),('account-default','active'),('account-selected','active'),
      ('account-unowned','active'),('account-inactive','disabled');
    INSERT INTO account_memberships VALUES
      ('account-default','user-1','active'),('account-selected','user-1','active'),
      ('account-unowned','user-1','revoked'),('account-inactive','user-1','active');
  `);
  const db = { prepare: sql => ({ bind: (...values) => ({ first: () => sqlite.prepare(sql).get(...values) }) }) };
  const ctx = await resolveStudioSession(request(), { DB:db }, options(async () => ({
    user:{ id:'user-1' }, session:{ account_id:'account-selected' },
  })));
  assert.equal(await resolveStudioAccountIdForUser(db, ctx.user.id, ctx.session.account_id), 'account-selected');
  assert.equal(await resolveStudioAccountIdForUser(db, ctx.user.id), 'account-default');
  assert.equal(await resolveStudioAccountIdForUser(db, ctx.user.id, 'account-unowned'), null);
  assert.equal(await resolveStudioAccountIdForUser(db, ctx.user.id, 'account-inactive'), null);
  assert.equal(await resolveStudioAccountIdForUser(db, ctx.user.id, ctx.user.id), null);
  assert.equal(await resolveStudioAccountIdForUser(db, 'user-2'), null);
  assert.equal(await resolveStudioAccountIdForUser(db, 'user-3'), null);
  assert.equal(await resolveStudioAccountIdForUser(db, null), null);
  await assert.rejects(resolveStudioAccountIdForUser(null, 'user-1'), StudioIdentityUnavailableError);
});


test('verified account selection requires real active membership, never same-string user ID', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(`
      CREATE TABLE auth_users(id TEXT PRIMARY KEY,default_account_id TEXT);
      CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT);
      CREATE TABLE account_memberships(user_id TEXT,account_id TEXT,status TEXT);
      INSERT INTO auth_users VALUES('user-a','au_default'),('au_collision',NULL),('user-b','au_default');
      INSERT INTO accounts VALUES('au_default','active'),('au_selected','active'),('au_collision','active'),('au_disabled','disabled'),('au_revoked','active');
      INSERT INTO account_memberships VALUES('user-a','au_default','active'),('user-a','au_selected','active'),('user-a','au_disabled','active'),('user-a','au_revoked','revoked');
    `);
    const db={prepare(sql){return {bind(...args){return {first:async()=>sqlite.prepare(sql).get(...args)||null};}};}};
    assert.equal(await resolveStudioAccountIdForUser(db,'user-a'),'au_default');
    assert.equal(await resolveStudioAccountIdForUser(db,'user-a','au_selected'),'au_selected');
    for(const id of ['au_disabled','au_revoked','au_collision','missing']) assert.equal(await resolveStudioAccountIdForUser(db,'user-a',id),null);
    assert.equal(await resolveStudioAccountIdForUser(db,'au_collision'),null);
    assert.equal(await resolveStudioAccountIdForUser(db,'user-b'),null);
  } finally { sqlite.close(); }
});
