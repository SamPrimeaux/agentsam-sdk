import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const index = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
const customMcp = readFileSync(new URL('./custom-mcp.js', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../migrations/1360_account_mcp_servers.sql', import.meta.url), 'utf8');

test('legacy account MCP registry is retired without deleting its applied migration history', () => {
  assert.match(index, /const isLegacyMcpRegistry = url\.pathname === "\/api\/settings\/mcps"/);
  assert.match(index, /mcp_registry_deprecated/);
  assert.match(index, /replacement:'\/api\/plugins\/mcp'/);
  assert.doesNotMatch(index, /handleStudioMcps/);
  assert.match(migration, /ADD COLUMN account_id TEXT/);
  assert.match(customMcp, /riskAcknowledged !== true/);
});

test('custom MCP registration forwards its declared connection and trust choices', () => {
  assert.match(index, /description:body\?\.description/);
  assert.match(index, /authMode:body\?\.authMode/);
  assert.match(index, /connectionMode:body\?\.connectionMode/);
  assert.match(index, /riskAcknowledged:body\?\.riskAcknowledged===true/);
});
