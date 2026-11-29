import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_PATH, defaultConfig, readConfig } from '../../src/knowledge/config.js';
import { loadOrBuildConfig } from '../../src/commands/codebaseindex.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-knowledge-preferences-'));
  const config = defaultConfig({ repositoryId: 'repo-preferences-test', scope: 'account-project' });
  config.scope.include = ['apps', 'packages'];
  config.scope.exclude = ['dist', 'node_modules'];
  config.embedding = {
    provider: 'openai', model: 'text-embedding-3-small', revision: '1',
    dimensions: 1536, parameters: { task: 'code retrieval' },
  };
  config.storage = {
    driver: 'd1', database: 'inneranimalmedia-business', binding: 'DB',
    config: 'apps/local-studio/backend/wrangler.jsonc',
  };
  config.lane = {
    id: 'account-project-vectorize', backend: 'cloudflare_vectorize',
    resource: null, binding: 'AGENTSAM_VECTORS', index: 'agentsam-knowledge', metric: 'cosine',
  };
  fs.mkdirSync(path.dirname(path.join(root, CONFIG_PATH)), { recursive: true });
  fs.writeFileSync(path.join(root, CONFIG_PATH), JSON.stringify(config, null, 2) + '\n');
  return { root, config };
}

test('a normal codebaseindex run preserves the saved database, model, scope, and vector preferences', () => {
  const { root, config } = fixture();
  try {
    const saved = loadOrBuildConfig(root, { repositoryId: config.repository_id });
    assert.deepEqual(saved.storage, config.storage);
    assert.deepEqual(saved.embedding, config.embedding);
    assert.deepEqual(saved.scope, config.scope);
    assert.deepEqual(saved.lane, config.lane);
    assert.deepEqual(readConfig(root), saved);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('explicit preferences replace only the selected fields', () => {
  const { root, config } = fixture();
  try {
    const saved = loadOrBuildConfig(root, {
      repositoryId: config.repository_id,
      scopeName: 'docs-only',
      include: ['docs'],
      exclude: [],
      embedding: { provider: 'none', model: 'none', revision: '1', dimensions: 0, parameters: {} },
      storage: 'sqlite',
      vectors: 'none',
    });
    assert.deepEqual(saved.storage, { driver: 'sqlite' });
    assert.deepEqual(saved.embedding, { provider: 'none', model: 'none', revision: '1', dimensions: 0, parameters: {} });
    assert.deepEqual(saved.scope, { name: 'docs-only', include: ['docs'], exclude: [] });
    assert.equal(saved.lane.backend, 'local_exact');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
