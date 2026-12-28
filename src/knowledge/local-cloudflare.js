/**
 * The user's own Cloudflare access: `wrangler login` or CLOUDFLARE_API_TOKEN.
 * No AgentSam or hosted connection is involved.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveProviderCredential } from '../lib/provider-credentials.js';

const exec = promisify(execFile);

export function wranglerBin(root) {
  const local = path.join(root || process.cwd(), 'node_modules/.bin/wrangler');
  return fs.existsSync(local) ? local : 'wrangler';
}

export function localCloudflareEnv(options = {}) {
  const env = { ...(options.env || process.env) };
  if (env.CLOUDFLARE_API_TOKEN) return env;
  try {
    const credential = resolveProviderCredential('cloudflare', options);
    if (credential.configured && credential.value) {
      env.CLOUDFLARE_API_TOKEN = credential.value;
      if (credential.account_id && !env.CLOUDFLARE_ACCOUNT_ID) env.CLOUDFLARE_ACCOUNT_ID = credential.account_id;
    }
  } catch { /* no saved token: Wrangler's own login still applies */ }
  return env;
}

/** Returns [{ uuid, name }] for every database the local login can see, or null. */
export async function listLocalD1Databases({ root = process.cwd(), runner = exec, ...options } = {}) {
  try {
    const { stdout } = await runner(wranglerBin(root), ['d1', 'list', '--json'], {
      cwd: root, env: localCloudflareEnv(options), timeout: 60_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    });
    const rows = JSON.parse(stdout);
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}
