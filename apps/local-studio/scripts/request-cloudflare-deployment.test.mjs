import test from 'node:test';
import assert from 'node:assert/strict';
import { triggerCloudflareDeployHook, waitForProduction } from './request-cloudflare-deployment.mjs';

const url = 'https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/test-credential';
const options = { hookUrl: url, expectedWorker: 'agentsam-sdk' };
const accepted = { success: true, result: { build_uuid: 'test-build', branch: 'main', worker: 'agentsam-sdk' } };

test('POSTs the configured bearer hook without extra API token or redirect', async () => {
  const result = await triggerCloudflareDeployHook({ ...options, fetchImpl: async (target, init) => {
    assert.equal(target.toString(), url);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers, undefined);
    return Response.json(accepted);
  } });
  assert.deepEqual(result, accepted.result);
});

test('invalid hook or failing provider response is sanitized and never retried', async () => {
  await assert.rejects(triggerCloudflareDeployHook({ ...options, hookUrl: 'https://other.example/path', fetchImpl: () => assert.fail('must not call foreign URL') }), /cloudflare_deploy_hook_missing_or_invalid/);
  await assert.rejects(triggerCloudflareDeployHook({ ...options, fetchImpl: async () => { throw new Error(url); } }),
    error => error.message === 'cloudflare_deploy_hook_request_failed');
  await assert.rejects(triggerCloudflareDeployHook({ ...options, fetchImpl: async () => Response.json({ success: false }) }), /cloudflare_deploy_hook_not_accepted/);
  await assert.rejects(triggerCloudflareDeployHook({ ...options, fetchImpl: async () => Response.json({ success: true, result: {...accepted.result, branch: 'preview'} }) }), /cloudflare_deploy_hook_target_mismatch/);
});

test('target mismatch names the differing branch and worker without leaking the hook URL', async () => {
  await assert.rejects(
    triggerCloudflareDeployHook({ ...options, fetchImpl: async () => Response.json({ success: true, result: { ...accepted.result, branch: 'pre view', worker: 'other-worker' } }) }),
    error => error.message.startsWith('cloudflare_deploy_hook_target_mismatch:branch=pre?view:worker=other-worker:') && !error.message.includes(options.hookUrl),
  );
});

test('waits for exact main SHA and a new deployment, not just HTTP 200 or old health', async () => {
  const sha = 'a'.repeat(40);
  const other = 'b'.repeat(40);
  const responses = [
    { ok: true, git_sha: other, deployment_id: 'other' },
    { ok: true, git_sha: sha, deployment_id: 'old' },
    { ok: true, git_sha: sha, deployment_id: 'new' },
  ];
  const receipt = await waitForProduction({ origin: 'https://studio.example', sha, previousDeploymentId: 'old',
    attempts: 3, sleepImpl: async () => {}, fetchImpl: async () => Response.json(responses.shift()) });
  assert.deepEqual(receipt, { git_sha: sha, deployment_id: 'new' });
  await assert.rejects(waitForProduction({ origin: 'https://studio.example', sha, previousDeploymentId: 'old',
    attempts: 2, sleepImpl: async () => {}, fetchImpl: async () => Response.json({ ok: true, git_sha: sha, deployment_id: 'old' }) }), /cloudflare_release_sha_not_verified/);
});

test('hook response that omits branch/worker is accepted; health verification stays the guarantee', async () => {
  const receipt = await triggerCloudflareDeployHook({ ...options, fetchImpl: async () => Response.json({ success: true, result: { build_uuid: 'test-build' } }) });
  assert.equal(receipt.build_uuid, 'test-build');
});
