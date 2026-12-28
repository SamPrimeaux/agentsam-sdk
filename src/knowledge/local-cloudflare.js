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

function savedTokenEnv(options = {}) {
  const env = { ...(options.env || process.env) };
  if (env.CLOUDFLARE_API_TOKEN) return null;
  try {
    const credential = resolveProviderCredential('cloudflare', options);
    if (!credential.configured || !credential.value) return null;
    env.CLOUDFLARE_API_TOKEN = credential.value;
    if (credential.account_id && !env.CLOUDFLARE_ACCOUNT_ID) env.CLOUDFLARE_ACCOUNT_ID = credential.account_id;
    return env;
  } catch {
    return null;
  }
}

async function d1List(root, env, runner) {
  try {
    const { stdout } = await runner(wranglerBin(root), ['d1', 'list', '--json'], {
      cwd: root, env, timeout: 60_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    });
    const rows = JSON.parse(stdout);
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

/**
 * Wrangler's own login (or an exported token) comes first. A token saved in
 * AgentSam is used only when that does not work, so it never narrows a login.
 */
export async function localCloudflareEnv({ root = process.cwd(), runner = exec, ...options } = {}) {
  const own = { ...(options.env || process.env) };
  const saved = savedTokenEnv(options);
  if (!saved || await d1List(root, own, runner)) return own;
  return saved;
}

/** Returns [{ uuid, name }] for every database the local access can see, or null. */
export async function listLocalD1Databases({ root = process.cwd(), runner = exec, ...options } = {}) {
  const rows = await d1List(root, { ...(options.env || process.env) }, runner);
  if (rows) return rows;
  const saved = savedTokenEnv(options);
  return saved ? d1List(root, saved, runner) : null;
}
