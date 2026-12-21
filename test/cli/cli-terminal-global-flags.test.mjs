import test from 'node:test';
import assert from 'node:assert/strict';
import { identityLine, resolveCompanion, renderWhoamiHeader, centerLine, visibleWidth } from '../../src/ui/cli/terminal.js';
import { parseGlobalFlags } from '../../src/cli/global-flags.js';
import { applyModelSelection } from '../../src/commands/shell.js';

test('identity defaults to Geaux and swaps with companion', () => {
  assert.match(identityLine({ color: false }), /^🦍💎 AgentSam$/);
  assert.match(identityLine({ color: false, companion: 'bella' }), /^🐕💎 AgentSam$/);
  assert.equal(resolveCompanion(null, { env: { AGENTSAM_COMPANION: 'py' } }).emoji, '🐍');
});

test('whoami header only prints existing fields', () => {
  const lines = renderWhoamiHeader({
    authenticated: true, identity: { email: 'info@inneranimals.com' },
    active_auth: { kind: 'agentsam_api_key' }, browser_session: { configured: true },
  }, { color: false }).join('\n');
  assert.match(lines, /🦍💎 AgentSam · Account/);
  assert.match(lines, /Account\s+info@inneranimals\.com/);
  assert.match(lines, /Authority\s+AgentSam API Key/);
  assert.match(lines, /Status\s+Online/);
});

test('centerLine accounts for emoji width', () => {
  assert.equal(visibleWidth('🦍💎'), 4);
  assert.equal(centerLine('ab', 10), '    ab');
});

test('global flags parse pre-command only and reject conflicts', () => {
  const parsed = parseGlobalFlags(['--json', '--cwd', '/tmp', 'whoami']);
  assert.equal(parsed.command, 'whoami');
  assert.equal(parsed.flags.json, true);
  assert.equal(parsed.flags.cwd, '/tmp');
  assert.throws(() => parseGlobalFlags(['--quiet', '--verbose', 'status']), /cannot be combined/);
  assert.throws(() => parseGlobalFlags(['--timeout', '0', 'status']), /positive/);
  assert.equal(parseGlobalFlags(['whoami', '--json']).command, 'whoami');
});

test('applyModelSelection syncs effective config and invalidates provider state', () => {
  const state = {
    hookEffectiveConfig: { model_key: 'openai:old' },
    providerState: { previous_response_id: 'x' },
    modelInventory: { models: [] },
    session: null,
  };
  applyModelSelection(state, { modelPreference: 'anthropic:new', reasoningEffort: 'high', serviceTier: 'fast' });
  assert.equal(state.hookEffectiveConfig.model_key, 'anthropic:new');
  assert.equal(state.hookEffectiveConfig.reasoning_effort, 'high');
  assert.equal(state.providerState, null);
  assert.equal(state.modelInventory, null);
});
