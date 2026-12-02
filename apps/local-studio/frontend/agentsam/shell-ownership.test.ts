import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (name: string) => readFileSync(new URL('./' + name, import.meta.url), 'utf8');

test('AgentSamShell is a composition root, not the owner of every shell subsystem', () => {
  const shell = source('AgentSamShell.tsx');
  const navigation = source('use-studio-navigation.tsx');
  const appearance = source('use-shell-appearance.ts');
  const account = source('use-shell-account.ts');
  const layout = source('use-shell-side-stage-layout.tsx');
  const runtime = source('use-shell-runtime-bridges.ts');

  assert.match(shell, /useStudioNavigation\(\)/);
  assert.match(shell, /useShellAppearance\(/);
  assert.match(shell, /useShellAccount\(user\)/);
  assert.match(shell, /useShellSideStageLayout\(compactViewport\)/);
  assert.match(shell, /useShellNavigationEvents\(/);
  assert.match(shell, /useWorkspaceNavigationBridge\(/);

  assert.match(navigation, /fetch\('\/api\/studio\/navigation'/);
  assert.match(navigation, /agentsam:navigation-changed/);
  assert.match(appearance, /THEME_PROJECTS_CHANGED/);
  assert.match(appearance, /applyStudioShellAppearance/);
  assert.match(account, /resolveHostedAccountId/);
  assert.match(account, /agentsam:account-profile-changed/);
  assert.match(account, /__agentsamSignOut/);
  assert.match(layout, /requestedStageWidth/);
  assert.match(layout, /agentsam\.studio\.agentPanelWidth/);
  assert.match(runtime, /agentsam:navigate/);
  assert.match(runtime, /__agentsamWorkspaceNavigation/);

  assert.doesNotMatch(shell, /fetch\('\/api\/studio\/navigation'/);
  assert.doesNotMatch(shell, /syncRegistryTheme/);
  assert.doesNotMatch(shell, /requestedStageWidth/);
  assert.doesNotMatch(shell, /resolveHostedAccountId/);
  assert.doesNotMatch(shell, /__agentsamWorkspaceNavigation/);
});

test('the shell still mounts the existing route, Code workspace, and shared desktop Side Stage', () => {
  const shell = source('AgentSamShell.tsx');
  const root = readFileSync(new URL('../src/routes/__root.tsx', import.meta.url), 'utf8');

  assert.match(root, /if \(isApp \|\| isStudioShellAdminPath\(pathname\)\) return <AgentSamShell \/>/);
  assert.match(root, /if \(usesIntegratedDesktopChrome\(\)\)/);
  assert.match(root, /return <Outlet \/>/);
  assert.match(shell, /<Outlet \/>/);
  assert.match(shell, /<CodeWorkspace active=\{isCodeApplication\} \/>/);
  assert.match(shell, /<SideStage workFocused=\{globalAssistantFocused\}/);
  assert.match(shell, /primaryChat=\{isCanvasRoute \?/);
});

test('macOS titlebar reuses shell navigation and side stage without changing hosted layouts', () => {
  const shell = source('AgentSamShell.tsx');
  const chrome = readFileSync(new URL('../src/components/desktop/DesktopWindowChrome.tsx', import.meta.url), 'utf8');
  const css = source('platform-console.css');
  assert.match(shell, /const desktopChrome = !embedded && usesIntegratedDesktopChrome\(\)/);
  assert.match(shell, /onSideToggle=\{toggleSharedSideStage\}/);
  assert.match(shell, /onNew=\{value.onCreateConversation\}/);
  assert.match(chrome, /useNav\(\)/);
  assert.match(chrome, /data-tauri-drag-region/);
  assert.match(chrome, /history.back\(\)/);
  assert.match(css, /\[data-desktop-chrome="true"\]/);
  assert.doesNotMatch(chrome, /traffic-light.*button/);
});
