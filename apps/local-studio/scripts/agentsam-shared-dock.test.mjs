import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const launch = read('../frontend/agentsam/AgentSamLaunchDock.tsx');
const page = read('../frontend/agentsam/AgentSamPage.tsx');
const shell = read('../frontend/agentsam/AgentSamShell.tsx');
const layout = read('../frontend/src/components/workbench/work-layout.css');
const navCss = read('../../../packages/agentsam-nav/src/shell.css');
const shellCss = read('../frontend/agentsam/shell.css');

test('landing and Library routes share one dock; Chat/Work and Code stay in their proper navigation surfaces', () => {
  for (const route of ['/admin/home', '/admin/ideas', '/admin/goalguru', '/goalguru']) {
    assert.ok(launch.includes(route), `${route} is an opted-in dock destination`);
  }
  assert.match(launch, /<Nav\.LaunchDock coverage="tablet"/);
  assert.match(launch, /if \(conversationRoute\) return null/);
  assert.doesNotMatch(launch, /setWorkSurface|id: 'code'|label: 'Code'/,
    'Chat/Work stays in the conversation header and Code stays in global navigation');
  assert.match(shell, /\{id:'code',label:'Code'/);
  assert.match(shell, /state\.setActiveApplication\('code'\)/);
  assert.doesNotMatch(page, /WorkSurfaceBar/);
  assert.doesNotMatch(layout, /work-surface-bar/);
});

test('compact tablet work uses container width and reserves one dock clearance', () => {
  assert.match(page, /new ResizeObserver\(update\)/);
  assert.match(page, /element\.getBoundingClientRect\(\)\.width < 920/);
  assert.match(page, /compactWorkLayout/);
  assert.match(layout, /max-width: 1099px/);
  assert.match(navCss, /min-width: 768px/);
  assert.match(navCss, /as-nav-launch-dock\[data-nav-dock-coverage="tablet"\]/);
  assert.match(shellCss, /padding-bottom: calc\(77px \+ env\(safe-area-inset-bottom, 0px\)\)/);
});
