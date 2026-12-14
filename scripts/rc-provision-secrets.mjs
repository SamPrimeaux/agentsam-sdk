#!/usr/bin/env node
/**
 * Provision the AgentSam Remote Control deployment secrets straight into Worker secrets.
 * Key material is generated in memory and piped to `wrangler secret put` over stdin:
 * it is never printed, logged or written to disk.
 *
 *   node scripts/rc-provision-secrets.mjs --config apps/local-studio/backend/wrangler.jsonc [--rotate-key]
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { generateRcSigningKey } from '../src/mcp/server/rc/product.js';

const args = process.argv.slice(2);
const config = args[args.indexOf('--config') + 1];
if (!config || args.indexOf('--config') < 0) { console.error('usage: rc-provision-secrets.mjs --config <wrangler config>'); process.exit(2); }

const put = (name, value) => {
  const r = spawnSync('npx', ['wrangler', 'secret', 'put', name, '--config', config], { input: value, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) { console.error(`failed to set ${name}`); process.exit(1); }
};
const key = await generateRcSigningKey({ kid: `rc-${new Date().toISOString().slice(0, 10)}` });
put('AGENTSAM_RC_SIGNING_JWK', JSON.stringify(key));
put('AGENTSAM_RC_CONSENT_SECRET', randomBytes(48).toString('base64url'));
console.log(`provisioned AGENTSAM_RC_SIGNING_JWK (kid ${key.kid}) and AGENTSAM_RC_CONSENT_SECRET`);
