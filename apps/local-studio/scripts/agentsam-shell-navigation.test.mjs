import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('desktop conversation header exposes the global navigation toggle', () => {
  const shell = fs.readFileSync(path.join(root, 'frontend/agentsam/AgentSamShell.tsx'), 'utf8');
  const marker = 'data-global-navigation-trigger="true"';
  const index = shell.indexOf(marker);
  assert.notEqual(index, -1, 'conversation header must render the branded global-navigation toggle');
  const excerpt = shell.slice(Math.max(0, index - 100), index + 180);
  assert.match(excerpt, /agentsam-mobile-brand-controls/);
  assert.doesNotMatch(excerpt, /agentsam-nav-compact-only/, 'desktop navigation toggle must not be hidden by the compact-only rule');
  assert.match(shell, /defaultOpen=\{!compactViewport\}/, 'desktop navigation should be the default on wide screens');
});

test('legacy admin navigation also defaults open on desktop', () => {
  const host = fs.readFileSync(path.join(root, 'frontend/public/admin/host-config.js'), 'utf8');
  assert.match(host, /sidenav: aside, value: navigationValue\(\), defaultOpen: true/);
});
