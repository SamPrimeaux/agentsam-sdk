import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import * as canonical from '../dist/runtime-vocabulary.js';
import * as mirror from '../../runtime-protocol/src/schema.js';
import { MANAGED_AGENT_API_ROUTES } from '../dist/managed-agents.js';
import { assertAgentEnvironmentSelection } from '../dist/agent-environments.js';

test('runtime protocol imports the exact canonical vocabulary', () => {
  for (const key of Object.keys(canonical)) assert.deepEqual(mirror[key], canonical[key], key);
});
test('hosting selection is independent of compute and connectivity', () => {
  for (const value of [
    {type:'none'},
    {type:'agentsam_hosted',environment_template_id:'template_1'},
    {type:'self_hosted',workspace_directory:'/workspace',environment_id:'env_1'},
  ]) assert.doesNotThrow(() => assertAgentEnvironmentSelection(value));
  for (const value of [
    {type:'local'}, {type:'remote'}, {type:'container'}, {type:'none', provider:'cloudflare'},
    {type:'agentsam_hosted',environment_id:'a',environment_template_id:'b'},
    {type:'self_hosted'}, {type:'self_hosted',workspace_directory:'/work',secret:'secret'},
  ]) assert.throws(() => assertAgentEnvironmentSelection(value));
});

test('generated portability mirrors are current', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('../../../scripts/generate-runtime-vocabulary.mjs', import.meta.url)), '--check']);
});

test('the approved public route contract is unique, with connect-only grants and distinct inference authority', () => {
  const ids = new Set(MANAGED_AGENT_API_ROUTES.map(([method,path]) => method+' '+path));
  assert.equal(ids.size, MANAGED_AGENT_API_ROUTES.length);
  const envGrants = MANAGED_AGENT_API_ROUTES.filter(route => route.slice(2).includes('api.agents.environments.connect'));
  assert.deepEqual(envGrants, [['POST', '/v1/agents/environments/{environment_id}/connect', 'api.agents.environments.connect']]);
  const turns = MANAGED_AGENT_API_ROUTES.find(([method,path]) => method === 'POST' && path.endsWith('/turns'));
  assert.deepEqual(turns.slice(2), ['api.agents.write','api.responses.write']);
});
