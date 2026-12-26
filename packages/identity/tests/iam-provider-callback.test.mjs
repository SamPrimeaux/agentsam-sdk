import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRouteRegistry, projectionFromAppManifest } from '../src/index.js';
import { iamPlatformOAuthStart } from '../src/oauth/iam-platform.js';

const manifest = JSON.parse(fs.readFileSync(new URL('../../../apps/local-studio/agentsam.app.json', import.meta.url)));

test('inneranimalmedia sign-in sends the registered callback for the real app manifest', async () => {
  const projection = projectionFromAppManifest(manifest);
  const identity = {
    app: { id: projection.appId },
    routeRegistry: createRouteRegistry([projection]),
    resolvePostLoginPath: () => '/',
  };
  const adapter = { saveOAuthState: async () => {}, logAuthEvent: async () => {} };
  const response = await iamPlatformOAuthStart(
    new Request('https://studio.example.test/api/oauth/inneranimalmedia/start'),
    { IAM_CLIENT_ID: 'client', IAM_CLIENT_SECRET: 'fixture' }, adapter, identity,
  );
  assert.equal(response.status, 302);
  const redirect = new URL(response.headers.get('location')).searchParams.get('redirect_uri');
  assert.equal(redirect, 'https://studio.example.test/api/oauth/inneranimalmedia/callback');
});
