import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { canAttachAuthorizedTerminal, usesHostedTerminalTransport } from './index.ts';

test('authenticated hosted websocket permits PTY without any project', () => {
  assert.equal(canAttachAuthorizedTerminal({ hostedWebsocketUrl: 'wss://runtime.example/attach' }), true);
});

test('paired native runtime permits PTY without any project', () => {
  assert.equal(canAttachAuthorizedTerminal({ runtimeBaseUrl: 'http://127.0.0.1:18765', runtimeCapability: 'local' }), true);
});

test('workspace selection, unpaired local runtime, and empty URL do not authorize execution', () => {
  assert.equal(canAttachAuthorizedTerminal({}), false);
  assert.equal(canAttachAuthorizedTerminal({ runtimeBaseUrl: 'http://127.0.0.1:18765' }), false);
  assert.equal(canAttachAuthorizedTerminal({ runtimeCapability: 'local' }), false);
  assert.equal(canAttachAuthorizedTerminal({ hostedWebsocketUrl: '   ' }), false);
});

test('Desktop keeps native agentsamd as its out-of-the-box terminal path', () => {
  assert.equal(usesHostedTerminalTransport({ hostedWeb: false, lane: 'local' }), false);
  assert.equal(usesHostedTerminalTransport({ hostedWeb: false, lane: 'local', runtimeProviderId: 'agentsamd', executionLocation: 'local', isolationMode: 'none' }), false);
});

test('Desktop dispatches remote, container and sandbox selections through the authorized hosted path', () => {
  for (const target of [
    { lane: 'remote' }, { lane: 'sandbox' },
    { runtimeProviderId: 'docker_engine', lane: 'local' },
    { isolationMode: 'container', lane: 'local' },
    { executionLocation: 'remote' },
    { runtimeProviderId: 'cloudflare_sandbox' },
  ]) assert.equal(usesHostedTerminalTransport({ hostedWeb: false, ...target }), true);
  assert.equal(usesHostedTerminalTransport({ hostedWeb: true, lane: 'local' }), true);
  // An invitation to an account-owned local-lane machine is still a remote attach from this desktop.
  assert.equal(usesHostedTerminalTransport({ hostedWeb: false, lane: 'local', runtimeTransport: 'hosted', runtimeProviderId: 'agentsamd' }), true);
});
