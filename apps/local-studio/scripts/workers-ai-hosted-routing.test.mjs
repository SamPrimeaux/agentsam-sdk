import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const localStudioRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(resolve(localStudioRoot, path), 'utf8');

test('Cloudflare hosted models use only the configured AGENTSAM_WAI binding', () => {
  const workerConfig = read('backend/wrangler.jsonc');
  const previewConfig = read('backend/wrangler.preview.jsonc');
  const bindings = read('shared/agentsam/src/studio-vault.ts');
  const chat = read('frontend/src/routes/api/chat.ts');

  assert.match(workerConfig, /"binding"\s*:\s*"AGENTSAM_WAI"/);
  assert.match(previewConfig, /"binding"\s*:\s*"AGENTSAM_WAI"/);
  assert.match(bindings, /runtimeEnv\.AGENTSAM_WAI/);
  assert.match(bindings, /typeof binding\?\.run === "function"/);
  assert.match(chat, /providerId === "cloudflare" && !viaWorkersAI/);
  assert.match(chat, /workers_ai_binding_unavailable/);
  assert.match(chat, /runWorkersAIText\(bindings\.workersAI, modelId, messages\)/);
  assert.doesNotMatch(chat, /runCloudflareRestText|CLOUDFLARE_API_TOKEN|cloudflare_api_token_required/);
});
