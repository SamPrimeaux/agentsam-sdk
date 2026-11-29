import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPublicConfig } from '../backend/worker/public-config.js';

describe('public-config', () => {
  it('exposes public Google client ids from Worker vars without secrets', () => {
    const cfg = buildPublicConfig({
      IAM_OAUTH_ISSUER: 'https://inneranimalmedia.com',
      IAM_CLIENT_ID: 'iam_agentsam_sdk_web',
      GOOGLE_CLIENT_ID: 'web-client.apps.googleusercontent.com',
      GOOGLE_AGENT_DESKTOP_CLIENT_ID: 'agent-desktop.apps.googleusercontent.com',
      GOOGLE_DESKTOP_CLIENT_ID: 'desktop-client.apps.googleusercontent.com',
      CLOUDFLARE_OAUTH_CLIENT_ID: 'cf-oauth-public-client-id',
      GOOGLE_CLIENT_SECRET: 'must-not-appear',
      GOOGLE_AGENT_DESKTOP_CLIENT_SECRET: 'must-not-appear-either',
      GOOGLE_DESKTOP_CLIENT_SECRET: 'must-not-appear-desktop-secret',
      AGENTSAM_BRIDGE_KEY: 'must-not-appear',
    }, { origin: 'https://agentsam.inneranimalmedia.com' });

    assert.equal(cfg.schema, 'agentsam.public-config.v1');
    assert.equal(cfg.google_agent_desktop_client_id, 'agent-desktop.apps.googleusercontent.com');
    assert.equal(cfg.google_desktop_client_id, 'desktop-client.apps.googleusercontent.com');
    assert.equal(cfg.google_client_id, 'web-client.apps.googleusercontent.com');
    assert.equal(cfg.cloudflare_oauth_client_id, 'cf-oauth-public-client-id');
    assert.equal(cfg.cloudflare_oauth_start_path, '/api/oauth/cloudflare/start');
    assert.equal(Object.hasOwn(cfg, 'iam_oauth_issuer'), false);
    assert.equal(Object.hasOwn(cfg, 'iam_client_id'), false);
    assert.equal(cfg.runtime_protocol, 'agentsam.runtime.v1');
    const blob = JSON.stringify(cfg);
    assert.equal(blob.includes('must-not-appear'), false);
    assert.equal(blob.includes('GOOGLE_CLIENT_SECRET'), false);
    assert.equal(blob.includes('GOOGLE_AGENT_DESKTOP_CLIENT_SECRET'), false);
    assert.equal(blob.includes('GOOGLE_DESKTOP_CLIENT_SECRET'), false);
  });
});
