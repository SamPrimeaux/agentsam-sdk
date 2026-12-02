import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const shell = read('../frontend/agentsam/AgentSamShell.tsx');
const appearance = read('../frontend/agentsam/use-shell-appearance.ts');
const host = read('../frontend/public/admin/host-config.js');
const css = read('../frontend/agentsam/shell.css');
const platform = read('../frontend/agentsam/platform-console.css');
const hostCss = read('../frontend/agentsam/shared-nav-host.css');
test('React and packaged navigation share the same mobile breakpoint', () => {
  const breakpoint = shell.match(/mobileBreakpoint=\{(\d+)\}/)?.[1];
  assert.equal(breakpoint, host.match(/mobileBreakpoint: (\d+)/)?.[1]);
  assert.match(platform, /@media \(min-width: 901px\) \{\s*\.platform-console \.agentsam-nav-compact-only/);
  assert.match(shell, /agentsam-mobile-brand-controls agentsam-nav-compact-only/);
});
test('mobile push preserves full foreground width and shares drawer dimensions', () => {
  for (const source of [css, hostCss]) assert.match(source, /--agentsam-mobile-push-width:\s*min\(80dvw,\s*20rem\)/);
  assert.match(css, /flex: 0 0 100%;\s*width: 100%;\s*min-width: 0;\s*max-width: 100%;/);
  assert.match(css, /border-radius: 54px;/);
  assert.match(platform, /\[hidden\] \{ display: none !important; \}/);
});
test('phone conversations do not mount a second dock and Home resyncs on entry', () => {
  assert.match(shell, /!\(compactViewport && isConversation\) && !isCodeApplication \? <AgentSamLaunchDock/);
  assert.match(appearance, /frame\.closest\('\.agentsam-shell'\)/);
  assert.match(appearance, /\[frameRef, pathname, theme, accent, navTokens\]/);
  assert.match(shell, /useEmbeddedHomeAppearance\(embeddedHomeFrame, pathname, theme, accent, navTokens\)/);
});
