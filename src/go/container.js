import { spawnSync } from 'node:child_process';
import { probeGoDeploymentWithRetry } from './probe.js';

/**
 * Local Docker is an optional verification capability, never the deploy
 * authority for a Cloudflare Worker. Wrangler builds a Dockerfile image
 * with the local Docker daemon, so a machine without Docker cannot run
 * that deploy path at all. The clean path is Cloudflare Workers Builds:
 * Cloudflare builds the Dockerfile in its own environment on push to the
 * production branch. No local Docker, no API-token secret to manage.
 */
export const GO_WORKER_REMOTE_BUILD_HINT = [
  'Docker is not running on this machine, and a local Wrangler deploy of a',
  'Dockerfile container needs it. Do not start Docker just to deploy a',
  'Cloudflare Worker: use Cloudflare Workers Builds (one-time setup):',
  '  Workers & Pages > agentsam-go-worker > Settings > Builds > Connect',
  '  Repository: SamPrimeaux/agentsam-sdk   Production branch: main',
  '  Root directory: apps/agentsam-go-worker',
  '  Deploy command: npm run deploy:official:builds',
  '  Non-production branch builds: disabled',
  'After that, pushing to main deploys the Worker and container image;',
  'Cloudflare builds the image remotely. Verify at',
  'https://runtime.inneranimalmedia.com/health (source tag = git:<sha>).',
].join('\n');

export function dockerDaemonAvailable({ spawn = spawnSync } = {}) {
  try {
    const res = spawn('docker', ['info'], { encoding: 'utf8', timeout: 8000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

function runDocker(args, { productRoot, spawn = spawnSync } = {}) {
  const res = spawn('docker', args, {
    cwd: productRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    output: ((res.stdout || '') + '\n' + (res.stderr || '')).trim(),
  };
}

export async function verifyGoContainer({
  productRoot,
  product = 'agentsam-go-worker',
  expectedSource,
  expectedSourceCommit,
  spawn = spawnSync,
  fetchImpl = globalThis.fetch,
} = {}) {
  const tag = product + ':agentsam-verify';
  const build = runDocker(['build', '--platform', 'linux/amd64', '-t', tag, '.'], { productRoot, spawn });
  if (build.status !== 0) {
    const err = new Error('go_container_build_failed');
    err.detail = build.output.slice(-4000);
    err.hint = GO_WORKER_REMOTE_BUILD_HINT;
    throw err;
  }

  const inspected = runDocker(['image', 'inspect', tag], { productRoot, spawn });
  if (inspected.status !== 0) throw new Error('go_container_inspect_failed');
  let image = null;
  try { image = JSON.parse(inspected.stdout)?.[0] || null; } catch {}
  if (!image) throw new Error('go_container_inspect_invalid');
  if (image.Architecture !== 'amd64') throw new Error('go_container_architecture_invalid');
  const imageUser = String(image.Config?.User || '');
  if (!imageUser || imageUser === '0' || imageUser === 'root' || imageUser.startsWith('0:')) {
    throw new Error('go_container_root_user_forbidden');
  }

  const name = product + '-verify-' + process.pid + '-' + Date.now();
  const start = runDocker([
    'run', '-d', '--name', name,
    '-p', '127.0.0.1::8080',
    '-e', 'AGENTSAM_TARGET=container',
    tag,
  ], { productRoot, spawn });
  if (start.status !== 0) {
    const err = new Error('go_container_start_failed');
    err.detail = start.output.slice(-3000);
    throw err;
  }

  const containerId = start.stdout.trim();
  let stopped = false;
  let cleaned = false;
  try {
    let port = null;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const mapped = runDocker(['port', containerId, '8080/tcp'], { productRoot, spawn });
      const match = mapped.stdout.match(/:(\d+)\s*$/m);
      if (mapped.status === 0 && match) {
        port = Number(match[1]);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!port) throw new Error('go_container_port_missing');

    const origin = 'http://127.0.0.1:' + port;
    const probe = await probeGoDeploymentWithRetry(origin, {
      fetchImpl,
      expectedSource,
      expectedSourceCommit,
      expectedTarget: 'container',
      edge: false,
      attempts: 20,
      delayMs: 250,
    });
    if (!probe.ok) {
      const err = new Error('go_container_probe_failed');
      err.detail = probe;
      throw err;
    }

    const stop = runDocker(['stop', '-t', '5', containerId], { productRoot, spawn });
    stopped = stop.status === 0;
    if (!stopped) throw new Error('go_container_stop_failed');
    const cleanup = runDocker(['container', 'rm', containerId], { productRoot, spawn });
    cleaned = cleanup.status === 0;
    if (!cleaned) throw new Error('go_container_cleanup_failed');

    return {
      ok: true,
      tag,
      name,
      image_digest: image.Id || null,
      architecture: image.Architecture,
      os: image.Os || null,
      user: imageUser,
      container_id: containerId,
      clean_shutdown: true,
      clean_cleanup: true,
      probe,
      retained_stopped_container: false,
      build_output: build.output.slice(-2000),
    };
  } finally {
    if (!stopped) runDocker(['stop', '-t', '1', containerId], { productRoot, spawn });
    if (!cleaned) runDocker(['container', 'rm', containerId], { productRoot, spawn });
  }
}
