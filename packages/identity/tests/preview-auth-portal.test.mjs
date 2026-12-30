import assert from 'node:assert/strict';
import { describe, it, after } from 'node:test';
import { createAuthPortalPreviewServer } from '../scripts/preview-auth-portal.mjs';

describe('auth portal preview server', () => {
  /** @type {import('node:http').Server | null} */
  let server = null;
  let baseUrl = '';

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('serves portable auth paths and login HTML', async () => {
    const started = await createAuthPortalPreviewServer({ port: 0, host: '127.0.0.1' });
    server = started.server;
    baseUrl = started.baseUrl;

    const loginRes = await fetch(`${baseUrl}/auth/login`);
    assert.equal(loginRes.status, 200);
    const loginHtml = await loginRes.text();
    assert.match(loginHtml, /<title>Sign in<\/title>/);
    assert.match(loginHtml, /data-company-name>App</);

    const signupRes = await fetch(`${baseUrl}/auth/signup`);
    assert.equal(signupRes.status, 200);
    const signupHtml = await signupRes.text();
    assert.match(signupHtml, /\/api\/auth\/signup/);
    assert.match(signupHtml, /<button type="submit" id="submitBtn" class="btn-primary">Create account<\/button>/);
    assert.match(signupHtml, /Creating account\.\.\./);

    const brandingRes = await fetch(`${baseUrl}/shared/company-branding.js`);
    assert.equal(brandingRes.status, 200);

    const companyRes = await fetch(`${baseUrl}/api/company`);
    const companyJson = await companyRes.json();
    assert.equal(companyJson.ok, true);
    assert.equal(companyJson.company.supportEmail, 'support@example.com');
    assert.equal(companyJson.company.name, 'Preview App');

    const apiRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'preview@example.com', password: 'preview' }),
    });
    const apiJson = await apiRes.json();
    assert.equal(apiJson.ok, true);
    assert.equal(apiJson.redirect, '/preview/dashboard');

    const signupApiRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'new@example.com', password: 'preview-fixture-password' }),
    });
    const signupApiJson = await signupApiRes.json();
    assert.equal(signupApiJson.ok, true);
  });
});
