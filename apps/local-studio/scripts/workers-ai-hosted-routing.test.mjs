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
  const canvas = read('backend/worker/work-canvas-generation.js');
  const workflow = read('backend/worker/work-workflow-runtime.js');
  const voice = read('backend/worker/voice.js');
  const markdown = read('backend/worker/work-workers-ai-markdown.js');
  const stream = read('frontend/src/lib/work/stream.ts');

  assert.match(workerConfig, /"binding"\s*:\s*"AGENTSAM_WAI"/);
  assert.match(previewConfig, /"binding"\s*:\s*"AGENTSAM_WAI"/);
  assert.match(bindings, /runtimeEnv\.AGENTSAM_WAI/);
  assert.match(bindings, /typeof binding\?\.run === "function"/);
  assert.match(chat, /providerId === "cloudflare" && !viaWorkersAI/);
  assert.match(chat, /workers_ai_binding_unavailable/);
  assert.match(chat, /runWorkersAIText\(bindings\.workersAI, modelId, messages, sessionAffinity\)/);
  assert.match(chat, /x-session-affinity/);
  assert.match(canvas, /env\.AGENTSAM_WAI\.run/);
  assert.match(canvas, /workers_ai_binding_unavailable/);
  assert.match(workflow, /env\.AGENTSAM_WAI\.run/);
  assert.match(workflow, /x-session-affinity/);
  assert.match(voice, /env\.AGENTSAM_WAI\.run/);
  assert.match(markdown, /binding\.toMarkdown/);
  assert.match(stream, /WORKERS_AI_VISION_MODEL_IDS/);
  assert.doesNotMatch([chat, canvas, workflow, voice, markdown].join('\n'), /\benv\.AI\b/);
  assert.doesNotMatch(chat, /runCloudflareRestText|CLOUDFLARE_API_TOKEN|cloudflare_api_token_required/);
});
