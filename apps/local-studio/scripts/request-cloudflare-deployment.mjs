import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { assertCurrentMainDeployment, parseRemoteMainRef } from './deploy-main-guard.mjs';
import { resolveLocalStudioHostOrigin } from '@inneranimalmedia/agentsam-sdk/app-authority';

const HOOK_PATH = /^\/client\/v4\/workers\/builds\/deploy_hooks\/[A-Za-z0-9-]+$/;
const SHA = /^[a-f0-9]{40}$/i;

function validatedHook(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('cloudflare_deploy_hook_missing_or_invalid'); }
  if (url.origin !== 'https://api.cloudflare.com' || !HOOK_PATH.test(url.pathname) ||
      url.username || url.password || url.search || url.hash) throw new Error('cloudflare_deploy_hook_missing_or_invalid');
  return url;
}

/** The hook URL is a bearer secret; never disclose URL, raw body, or fetch errors. */
export async function triggerCloudflareDeployHook({ hookUrl, expectedWorker, fetchImpl = fetch }) {
  const url = validatedHook(hookUrl);
  if (!expectedWorker) throw new Error('cloudflare_deploy_target_missing');
  let response;
  try {
    response = await fetchImpl(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000) });
  } catch { throw new Error('cloudflare_deploy_hook_request_failed'); }
  if (!response.ok) throw new Error('cloudflare_deploy_hook_http_' + response.status);
  const body = await response.json().catch(() => null);
  const result = body?.result;
  if (body?.success !== true || !/^[A-Za-z0-9-]{1,128}$/.test(String(result?.build_uuid || ''))) {
    throw new Error('cloudflare_deploy_hook_not_accepted');
  }
  // Deploy hooks may omit branch/worker; when present they must match. Exact-SHA health verification is the final guarantee.
  if ((result.branch != null && result.branch !== 'main') || (result.worker != null && result.worker !== expectedWorker)) {
    // Branch and worker names are not secrets; naming the differing value makes the failure actionable.
    const safe = value => String(value ?? '').replace(/[^A-Za-z0-9._/-]/g, '?').slice(0, 64);
    throw new Error('cloudflare_deploy_hook_target_mismatch:branch=' + safe(result.branch) + ':worker=' + safe(result.worker) +
      ':expected_branch=main:expected_worker=' + safe(expectedWorker));
  }
  return { build_uuid: result.build_uuid, branch: result.branch, worker: result.worker };
}

export async function readProductionHealth({ origin, sha, fetchImpl = fetch }) {
  const url = new URL('/health', origin);
  url.searchParams.set('release', sha);
  try {
    const r = await fetchImpl(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return null;
    const h = await r.json();
    return h?.ok === true && SHA.test(String(h.git_sha || '')) && h.deployment_id
      ? { git_sha: h.git_sha, deployment_id: String(h.deployment_id) } : null;
  } catch { return null; }
}

/** A hook acceptance is not a deployment. Wait for the exact revision and a
 * new deployment identity when the requested revision was already live. */
export async function waitForProduction({ origin, sha, previousDeploymentId, fetchImpl = fetch,
  attempts = 110, intervalMs = 15_000, sleepImpl = sleep }) {
  if (!SHA.test(String(sha))) throw new Error('cloudflare_release_sha_invalid');
  for (let n = 0; n < attempts; n++) {
    const health = await readProductionHealth({ origin, sha, fetchImpl });
    if (health?.git_sha === sha && health.deployment_id !== previousDeploymentId) return health;
    if (n + 1 < attempts) await sleepImpl(intervalMs);
  }
  throw new Error('cloudflare_release_sha_not_verified');
}

async function main() {
  const origin = resolveLocalStudioHostOrigin();
  if (!origin) throw new Error('local_studio_production_host_missing');
  const expectedWorker = process.env.CLOUDFLARE_EXPECTED_WORKER;
  const hookUrl = process.env.CLOUDFLARE_DEPLOY_HOOK_URL;
  validatedHook(hookUrl);
  const git = args => execFileSync('git', args, { encoding: 'utf8', timeout: 15000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
  const checkout = git(['rev-parse', 'HEAD']);
  if (checkout !== process.env.GITHUB_SHA) throw new Error('cloudflare_release_checkout_mismatch');
  const previous = await readProductionHealth({ origin, sha: checkout });
  // The hook builds current branch HEAD, not an arbitrary SHA. Recheck
  // immediately before POST, and require exact SHA on health afterward.
  const sha = assertCurrentMainDeployment(checkout, parseRemoteMainRef(git(['ls-remote', '--exit-code', 'origin', 'refs/heads/main'])));
  if (previous?.git_sha === sha && previous.deployment_id) {
    console.log(JSON.stringify({ event: 'production_revision_already_verified', ...previous }));
    return;
  }
  const receipt = await triggerCloudflareDeployHook({ hookUrl, expectedWorker });
  console.log(JSON.stringify({ event: 'cloudflare_build_requested', ...receipt, git_sha: sha }));
  const health = await waitForProduction({ origin, sha, previousDeploymentId: previous?.deployment_id });
  console.log(JSON.stringify({ event: 'production_revision_verified', ...health }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    // Only our own safe error messages; never dump environment or remote bodies.
    console.error(/^(cloudflare|local_studio|deploy)_[a-z0-9_]+(:? ?[a-z_]+=[A-Za-z0-9._\/?-]{0,64};?)*(; [a-z ]{0,60})?$/.test(error?.message || '') ? error.message : 'cloudflare_release_failed');
    process.exitCode = 1;
  });
}
