import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const read = path => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const staged = read('../backend/generated/asrust-vault-codec.mjs');
const bundle = read('../backend/.cloudflare/output/v1/workers/default/bundle/index.js');
const privateStaged = staged.includes('CreateKeyRequestSchema');
const privateBundled = bundle.includes('CreateKeyRequestSchema');
if (privateStaged !== privateBundled || (process.env.ASRUST_CHECKOUT && !privateBundled)) {
  throw new Error('ASRust Vault codec mode differs between staged module and cf deployment artifact');
}
console.log('[ASRust Vault] cf deployment artifact verified: ' + (privateBundled ? 'private' : 'legacy-only'));
