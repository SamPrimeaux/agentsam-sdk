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

test('hosted shell fills the viewport and migrates stale collapsed navigation state', () => {
  const shell = fs.readFileSync(path.join(root, 'frontend/agentsam/AgentSamShell.tsx'), 'utf8');
  const host = fs.readFileSync(path.join(root, 'frontend/public/admin/host-config.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'frontend/agentsam/platform-console.css'), 'utf8');
  assert.match(shell, /agentsam-nav:v2:/, 'React-only navigation preferences must migrate to the new default-open key');
  assert.match(host, /agentsam-nav:v2:/, 'the shared navigation host must use the same preference key');
  assert.match(css, /\.agentsam-shell\.platform-console\s*\{[^}]*display:\s*flex/s);
  assert.match(css, /\.agentsam-shell\.platform-console\s*\{[^}]*height:\s*100dvh/s);
  assert.match(css, /\.agentsam-shell\.platform-console\s*>\s*\.agentsam-main\s*\{[^}]*min-height:\s*0/s);
});

test('Projects directory is wide on desktop and mobile actions do not overlap its heading', () => {
  const css = fs.readFileSync(path.join(root, '../../packages/agentsam-work/src/frontend/theme.css'), 'utf8');
  assert.match(css, /Final responsive Projects directory geometry/);
  assert.match(css, /max-width:\s*min\(100%,\s*1480px\)/);
  assert.match(css, /aw-projects__head h1\s*\{[^}]*grid-column:\s*1;[^}]*grid-row:\s*1;/s);
  assert.match(css, /aw-projects__actions\s*\{[^}]*grid-column:\s*2;[^}]*grid-row:\s*1;/s);
});
