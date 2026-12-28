import test from 'node:test';
import assert from 'node:assert/strict';
import { isGithubIdeSourceRequest } from './github-ide-service.js';
import { readFileSync } from 'node:fs';

test('cloud Code routes are served and writes stay on agentsam/ branches', () => {
  assert.equal(isGithubIdeSourceRequest('/api/work/ide/github/pulls'), true);
  assert.equal(isGithubIdeSourceRequest('/api/work/ide/github/search'), true);
  const source = readFileSync(new URL('./github-ide-service.js', import.meta.url), 'utf8');
  assert.match(source, /name\.startsWith\('agentsam\/'\)/);
  assert.match(source, /body\.head\.startsWith\('agentsam\/'\)/);
  assert.match(source, /body\.expectedSha===null&&branch\.startsWith\('agentsam\/'\)/);
});

test('GitHub requests identify the client; GitHub rejects requests without a User-Agent', () => {
  const source = readFileSync(new URL('./github-ide-service.js', import.meta.url), 'utf8');
  assert.match(source, /'user-agent':'agentsam-local-studio'/);
});
