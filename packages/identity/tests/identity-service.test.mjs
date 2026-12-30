import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IDENTITY_ROUTE_IDS } from '../src/contracts/route-ids.js';
import {
  createRouteRegistry,
  defineRouteProjection,
} from '../src/contracts/route-projection.js';
import { createIdentityService } from '../src/server/identity-service.js';

function createTestRouting() {
  const app = { id: 'identity-test-app' };
  const routeRegistry = createRouteRegistry([
    defineRouteProjection({
      appId: app.id,
      routes: {
        [IDENTITY_ROUTE_IDS.LOGIN]: '/auth/login',
        [IDENTITY_ROUTE_IDS.RECOVERY]: '/auth/reset',
        [IDENTITY_ROUTE_IDS.APP_AUTHENTICATED]: '/agentsam',
        [IDENTITY_ROUTE_IDS.OAUTH_CALLBACK]: '/api/oauth/:provider/callback',
        'app.mount./projects': { path: '/projects', auth: 'required' },
      },
    }),
  ]);
  return { app, routeRegistry };
}

function createMemoryAdapter() {
  const users = new Map();
  const sessions = new Map();
  const identities = new Map();

  return {
    users,
    async findUserByEmail(email) {
      return [...users.values()].find((u) => u.email === email) || null;
    },
    async findUserById(id) {
      return users.get(id) || null;
    },
    async createUser({ email, passwordHash, salt, displayName }) {
      const id = `au_test_${users.size + 1}`;
      const user = {
        id,
        email,
        display_name: displayName,
        password_hash: passwordHash,
        salt,
        status: 'active',
        account_status: 'active',
      };
      users.set(id, user);
      return user;
    },
    async findUserByProvider(provider, subject) {
      const key = `${provider}:${subject}`;
      const accountId = identities.get(key);
      return accountId ? users.get(accountId) : null;
    },
    async upsertProviderIdentity({ accountId, provider, providerSubject }) {
      identities.set(`${provider}:${providerSubject}`, accountId);
      return `aid_${identities.size}`;
    },
    async createSession({ userId, email, displayName, provider, providerSubject }) {
      const id = `sess_${sessions.size + 1}`;
      const session = {
        id,
        user_id: userId,
        email,
        display_name: displayName,
        provider: provider || 'email',
        provider_subject: providerSubject || null,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        revoked_at: null,
      };
      sessions.set(id, session);
      return session;
    },
    async getSession(id) {
      const s = sessions.get(id);
      if (!s || s.revoked_at) return null;
      return s;
    },
    async revokeSession(id) {
      const s = sessions.get(id);
      if (s) s.revoked_at = Math.floor(Date.now() / 1000);
    },
    async saveOAuthState() {},
    async consumeOAuthState() { return null; },
  };
}

describe('identity service', () => {
  it('owns its projected fallback and rejects external OAuth return targets', () => {
    const { app, routeRegistry } = createTestRouting();
    const identity = createIdentityService({
      adapter: createMemoryAdapter(),
      app,
      routeRegistry,
    });

    assert.equal(identity.resolvePostLoginPath('/projects?tab=recent'), '/projects?tab=recent');
    assert.equal(identity.resolvePostLoginPath('https://attacker.example/'), '/agentsam');
    assert.equal(identity.resolvePostLoginPath('//attacker.example/'), '/agentsam');
    assert.equal(identity.resolvePostLoginPath(null), '/agentsam');

    assert.throws(
      () => createIdentityService({ adapter: createMemoryAdapter() }),
      (error) => error?.code === 'AUTH_APP_UNRESOLVED',
    );
  });

  it('signup and login issue session', async () => {
    const { app, routeRegistry } = createTestRouting();
    const identity = createIdentityService({
      adapter: createMemoryAdapter(),
      app,
      routeRegistry,
    });
    const signup = await identity.signup({
      email: 'user@example.com',
      password: 'secret-passphrase-2026',
      displayName: 'User',
    });
    assert.equal(signup.ok, true);
    assert.ok(signup.sessionId);

    const login = await identity.loginWithPassword({
      email: 'user@example.com',
      password: 'secret-passphrase-2026',
    });
    assert.equal(login.ok, true);

    const nativeRequest = new Request('https://example.test/api/auth/login', {
      headers: { 'X-AgentSam-Native-Client': '1' },
    });
    assert.equal(identity.isNativeSessionRequest(nativeRequest), true);
    const nativeResponse = identity.buildNativeLoginSuccessResponse(login, '/agentsam');
    const nativeBody = await nativeResponse.json();
    assert.equal(nativeBody.ok, true);
    assert.equal(nativeBody.session_id, login.sessionId);
    assert.equal(nativeBody.user.email, 'user@example.com');
    assert.equal(nativeResponse.headers.get('set-cookie'), null);

    const bearerCtx = await identity.sessionFromRequest(new Request('https://example.test/api/auth/me', {
      headers: { Authorization: `Bearer ${login.sessionId}` },
    }));
    assert.equal(bearerCtx?.user?.email, 'user@example.com');

    const bad = await identity.loginWithPassword({
      email: 'user@example.com',
      password: 'wrong',
    });
    assert.equal(bad.ok, false);
  });

  it('denies login, existing sessions, and OAuth linking for non-active IAM accounts', async () => {
    const { app, routeRegistry } = createTestRouting();
    const adapter = createMemoryAdapter();
    const identity = createIdentityService({ adapter, app, routeRegistry });
    const signup = await identity.signup({
      email: 'suspended@example.com',
      password: 'secret-passphrase-2026',
      displayName: 'Suspended',
    });
    assert.equal(signup.ok, true);

    const user = adapter.users.get(signup.user.id);
    user.account_status = 'suspended';
    assert.equal((await identity.loginWithPassword({
      email: 'suspended@example.com',
      password: 'secret-passphrase-2026',
    })).ok, false);
    assert.equal(await identity.sessionFromRequest(new Request('https://example.test/api/auth/me', {
      headers: { Authorization: `Bearer ${signup.sessionId}` },
    })), null);
    await assert.rejects(
      () => identity.provisionOAuthUser({
        provider: 'github',
        providerSubject: 'github-suspended',
        email: 'suspended@example.com',
      }),
      (error) => error?.code === 'account_not_active',
    );
  });
});

describe('identity session transports (Slice F alignment)', () => {
  it('a stale bearer never masks a valid cookie session, and logout revokes both', async () => {
    const { app, routeRegistry } = createTestRouting();
    const adapter = createMemoryAdapter();
    const identity = createIdentityService({ adapter, app, routeRegistry });
    const signup = await identity.signup({
      email: 'aligned@example.com', password: 'correct-horse-battery', displayName: 'Aligned',
    });
    assert.equal(signup.ok, true);
    const cookie = `${identity.cookieName}=${signup.sessionId}`;

    // Revoked desktop bearer / API key presented alongside a live cookie.
    const viaCookie = await identity.sessionFromRequest(new Request('https://example.test/api/auth/me', {
      headers: { Authorization: 'Bearer aak_stale_or_revoked', Cookie: cookie },
    }));
    assert.equal(viaCookie?.user?.email, 'aligned@example.com');
    assert.equal(viaCookie?.sessionId, signup.sessionId);

    // Stale cookie alongside a live bearer resolves the bearer.
    const viaBearer = await identity.sessionFromRequest(new Request('https://example.test/api/auth/me', {
      headers: { Authorization: `Bearer ${signup.sessionId}`, Cookie: `${identity.cookieName}=sess_gone` },
    }));
    assert.equal(viaBearer?.sessionId, signup.sessionId);

    // Logout revokes every presented transport on the same spine.
    const second = await identity.loginWithPassword({
      email: 'aligned@example.com', password: 'correct-horse-battery',
    });
    await identity.logout(new Request('https://example.test/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${second.sessionId}`, Cookie: cookie },
    }));
    assert.equal(await identity.sessionFromRequest(new Request('https://example.test/api/auth/me', {
      headers: { Cookie: cookie },
    })), null);
    assert.equal(await identity.sessionFromRequest(new Request('https://example.test/api/auth/me', {
      headers: { Authorization: `Bearer ${second.sessionId}` },
    })), null);
  });
});
