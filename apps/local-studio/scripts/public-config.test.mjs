import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPublicConfig } from '../backend/worker/public-config.js';
import { listNativeOAuthAvailability } from '../../../packages/identity/src/contracts/sign-in-options.js';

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

it('projects only native browser OAuth lanes using canonical credential readiness', () => {
  const env = {
    GOOGLE_CLIENT_ID:'fixture-web', GOOGLE_CLIENT_SECRET:'secret-google',
    GOOGLE_AGENT_DESKTOP_CLIENT_ID:'fixture-native', GOOGLE_DESKTOP_CLIENT_ID:'fixture-cli',
    GITHUB_CLIENT_ID:'legacy-gh', GITHUB_CLIENT_SECRET:'secret-legacy',
    GITHUB_OAUTH_CLIENT_ID:'incomplete-standalone',
    IAM_CLIENT_ID:'fixture-iam', IAM_CLIENT_SECRET:'secret-iam',
    CLOUDFLARE_OAUTH_CLIENT_ID:'cf-pkce',
    OPENAI_API_KEY:'secret-openai',
  };
  const providers = listNativeOAuthAvailability(env);
  const availability = Object.fromEntries(providers.map(row => [row.id,row.available]));
  assert.deepEqual(availability,{cloudflare:true,google:true,github:false,inneranimalmedia:true,openai:false});
  assert.equal(listNativeOAuthAvailability({GOOGLE_AGENT_DESKTOP_CLIENT_ID:'not-web'}).find(p=>p.id==='google').available,false);
  const cfg = buildPublicConfig(env,{nativeOAuthProviders:providers});
  assert.deepEqual(cfg.native_oauth_providers,providers);
  assert.equal(JSON.stringify(cfg).includes('secret-'),false);
  assert.equal(cfg.native_oauth_providers.some(p=>p.id==='chatgpt'),false);
  const openai = {...env,AGENTSAM_OPENAI_OAUTH_CLIENT_ID:'oaiapp_test',AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET:'secret-login',AGENTSAM_OPENAI_OAUTH_REDIRECT_URI:'https://studio.example.test/api/oauth/openai/callback'};
  const configured = listNativeOAuthAvailability(openai);
  assert.equal(configured.find(p=>p.id==='openai').available,true);
  assert.equal(JSON.stringify(buildPublicConfig(openai,{nativeOAuthProviders:configured})).includes('secret-login'),false);
  const complete = {...env,GITHUB_OAUTH_CLIENT_SECRET:'secret-gh',GITHUB_OAUTH_REDIRECT_URI:'https://studio.example.test/api/auth/github/oauth/callback'};
  assert.equal(listNativeOAuthAvailability(complete).find(p=>p.id==='github').available,true);
});
