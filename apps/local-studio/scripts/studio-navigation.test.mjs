import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { studioNavigationProjection } from './studio-navigation.mjs';

test('navigation projects only included app screens and preserves host-owned destinations', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'agentsam-navigation-'));
  try {
    const fixtures = [
      ['local-studio', 'Custom host', '9.0.0', [{ id: 'local-studio.chat', route: '/admin/agentsam', host_core: true, installation_required: false, navigation: { surface: 'admin-nav', label: 'AgentSam' } }]],
      ['cad-creator', 'CAD product', '4.2.1', [{ id: 'cad-creator.workspace', route: '/admin/cad', navigation: { surface: 'admin-nav', label: 'CAD Creator' } }]],
      ['moviemode', 'Excluded product', '1.0.0', [{ id: 'moviemode.editor', route: '/admin/moviemode', navigation: { surface: 'admin-nav', label: 'MovieMode' } }]],
    ];
    for (const [id, name, version, screens] of fixtures) {
      const folder = path.join(root, 'apps', id);
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, 'agentsam.app.json'), JSON.stringify({ schema:'agentsam.app.v1', kind:'app', id, name, version, package: '@example/' + id, screens }));
    }
    const host = path.join(root, 'host.json');
    writeFileSync(host, JSON.stringify({ app_id: 'local-studio', included_apps: ['cad-creator'] }));
    const projection = studioNavigationProjection({ repoRoot: root, manifestPath: host });
    assert.deepEqual(projection.apps.map(app => [app.app_id, app.screen_id]), [['local-studio', 'local-studio.chat'], ['cad-creator', 'cad-creator.workspace']]);
    assert.equal(projection.apps[1].label, 'CAD Creator');
    assert.equal(projection.apps[1].href, '/admin/cad');
    assert.deepEqual(projection.primary.map(item => item.id), ['home', 'library', 'analytics', 'build']);
    assert.equal(projection.primary.find(item => item.id === 'build')?.href, '/admin/build');
    const analytics = projection.primary.find(item => item.id === 'analytics');
    assert.equal(analytics.href, '/admin/analytics');
    assert.deepEqual(analytics.children.map(item => [item.id, item.label, item.href]), [
      ['platform-analytics', 'Platform analytics', '/admin/analytics'],
      ['commerce-analytics', 'Commerce analytics', '/admin/analytics/overview'],
      ['finance', 'Commerce finance', '/admin/analytics/finance'],
      ['health', 'Commerce health', '/admin/analytics/health'],
    ]);
    assert.equal(analytics.children.find(item => item.id === 'platform-analytics').exact, true, 'Platform must not steal active state from merchant child routes');
    assert.deepEqual(projection.work.map(item => item.id), ['projects', 'tickets', 'mail']);
    assert.equal(projection.work.find(item => item.id === 'mail')?.href, '/admin/mail');
    assert.equal(projection.apps.some(item => item.href === '/admin/mail'), false, 'Mail is a Work destination, not an installed app');
    assert.equal(projection.channels.length, 0, 'A host without Ecommerce must not advertise sales channels');
    assert.equal(projection.primary.find(item => item.id === 'library')?.href, '/library');
    assert.deepEqual(projection.utilities, [], 'Utilities remain under Settings/account instead of global navigation');
    writeFileSync(host, JSON.stringify({ app_id: 'local-studio', included_apps: ['missing-app'] }));
    assert.throws(() => studioNavigationProjection({ repoRoot: root, manifestPath: host }), /has no manifest: missing-app/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('global React shell renders primary, Work, sales channels and installed apps in that order', () => {
  const shell = readFileSync(new URL('../frontend/agentsam/AgentSamShell.tsx', import.meta.url), 'utf8');
  const primary = shell.indexOf('...(navigation.primary || []).filter');
  const work = shell.indexOf("...(navigation.work?.length ? [{id:'work'");
  const channels = shell.indexOf("...(navigation.channels?.length ? [{id:'sales-channels'");
  const apps = shell.indexOf("{id:'installed-apps',label:'Apps'");
  assert.ok(primary >= 0, 'the primary navigation projection must be rendered');
  assert.ok(work > primary, 'Work must follow primary destinations');
  assert.ok(channels > work, 'sales channels must follow Work');
  assert.ok(apps > channels, 'installed apps must follow sales channels');
  const projection = readFileSync(new URL('./studio-navigation.mjs', import.meta.url), 'utf8');
  assert.match(projection, /id: "library", label: "Library", href: "\/library"/);
  assert.match(projection, /id: "projects", label: "Projects", href: "\/admin\/projects"/);
  // Settings owns Documentation; Help is not a global destination.
  assert.doesNotMatch(projection, /id: "help"/);
  const manifest = JSON.parse(readFileSync(new URL('../../ecommerce-cms-agentsam/agentsam.app.json', import.meta.url), 'utf8'));
  assert.equal(manifest.screens.find(screen => screen.id === 'ecommerce-cms-agentsam.inventory')?.route, '/admin/inventory');
});

test('Ecommerce shell.js legacy rail is replaced by agentsam-nav without a second-nav flash', async () => {
  const { readFile } = await import('node:fs/promises');
  const host = await readFile(new URL('../frontend/public/admin/host-config.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../frontend/agentsam/shared-nav-host.css', import.meta.url), 'utf8');
  assert.match(host, /legacyRail\.replaceChildren\(\)/, 'legacy rail is emptied synchronously after renderShell');
  assert.match(host, /data-shared-nav-pending/, 'rail is reserved while agentsam-nav loads');
  assert.match(host, /originalHydrateNav\(window\.__shellUser, active\)/, 'packaged rail restores only if shared navigation fails to load');
  assert.match(css, /\[data-shared-nav-pending\]\s*\{\s*visibility:hidden/);
});

test('one Products route with Create and bundled Completeful discovered from manifest', () => {
  const data = studioNavigationProjection();
  const products = data.channels.find(item => item.id === 'products');
  assert.equal(products?.href, '/admin/products');
  assert.equal(products?.children.filter(item=>item.href === products.href).length, 0);
  assert.equal(products?.children.find(item=>item.id === 'create')?.label, 'Create');
  assert.equal(data.primary.find(item=>item.id === 'library')?.label, 'Library');
  const supplier = data.apps.find(item=>item.id === 'completeful');
  assert.equal(supplier, undefined, 'Completeful is a provider integration, not a separately installed app');
  assert.ok(data.channels.find(item => item.id === 'audience')?.children.some(item => item.id === 'growth'));
});


test('Local Studio global shell has one navigation toggle and keeps AgentSam controls in its conversation home', () => {
  const host = readFileSync(new URL('../frontend/public/admin/host-config.js', import.meta.url), 'utf8');
  const legacyShell = readFileSync(new URL('../../ecommerce-cms-agentsam/frontend/shell.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../frontend/agentsam/shared-nav-host.css', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../frontend/agentsam/AgentSamPage.tsx', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../frontend/agentsam/AgentSamShell.tsx', import.meta.url), 'utf8');
  const frame = readFileSync(new URL('../frontend/agentsam/PackagedConsoleFrame.tsx', import.meta.url), 'utf8');
  const pageCss = readFileSync(new URL('../frontend/agentsam/shell.css', import.meta.url), 'utf8');
  const appShell = readFileSync(new URL('../frontend/src/components/shell/AppShellFrame.tsx', import.meta.url), 'utf8');

  assert.match(host, /data-shared-nav-toggle/, 'the hosted shell owns one navigation toggle');
  assert.match(host, /defaultOpen:\s*!window.matchMedia\("\(max-width: 901px\)"\).matches/);
  assert.match(shell, /defaultOpen=\{!compactViewport\}/);
  assert.match(host, /peekable:\s*false/);
  assert.doesNotMatch(host, /breadcrumbs:\s*leading/, 'route breadcrumbs are not mounted in the global header');
  assert.doesNotMatch(host, /console-route-label/);
  assert.match(css, /\.as-nav-sidenav-reserve \{ width:0!important; \}/, 'closed navigation leaves no permanent icon rail');
  assert.match(css, /\.console-topbar-spacer \{[^}]*width:48px; min-width:48px/s, 'the topbar keeps only the compact menu toggle');

  assert.match(host, /hostOwnsAgentControls: true/, 'Local Studio owns the scoped agent controls');
  assert.match(legacyShell, /options\.hostOwnsAgentControls \? "" : `[\s\S]*?id="agentsam-toggle"[\s\S]*?id="console-notifications-trigger"[\s\S]*?`\}/, 'legacy controls are suppressed by the host, preserving standalone ecommerce');
  assert.doesNotMatch(frame, /agentsam:assistant:activate/, 'the packaged shell does not install a global miniAgentSam trigger');
  assert.match(shell, /isAgentSamHome \? <AgentSamStatusBuddy \/> : null/);
  assert.match(shell, /isAgentSamHome \? <AgentSamDuoHandoff \/> : null/);

  assert.match(page, /const globalModeControl = isAgentSamConversationRoute && empty \?/, 'Chat/Work is only offered on a fresh AgentSam conversation');
  assert.match(page, /isAgentSamConversationRoute && globalHeaderTargets\.mode \? createPortal\(globalModeControl \|\| activeCompanionControl, globalHeaderTargets\.mode\)/, 'the mode/companion control is portaled only into AgentSam conversation chrome');
  assert.match(page, /const chatHeaderActions = <div className=\"agentsam-global-chat-actions\">[\s\S]*?!empty && !isMobile \? <NotificationsMenu \/>/, 'notifications remain conversation-only and desktop-scoped');
  assert.match(pageCss, /agentsam-header-enter 180ms/);
  assert.match(page, /<Nav\.ConversationActions additionalActions=\{mobileMoreActions\.filter\(action => action\.id !== 'workspace-actions'\)\} mobile \/>/);
  assert.match(page, /id: 'annotate-page'/);
  assert.match(page, /id: 'new-browser-tab'/);
  assert.match(page, /id: 'assistant'/);
  assert.match(page, /id: 'pinned-resources'/);
  assert.match(page, /\.\.\.\(pinned\.outputActions \|\| \[\]\)/);
  assert.match(page, /\.\.\.\(pinned\.sourceActions \|\| \[\]\)/);

  assert.match(pageCss, /#console-app\[data-agentsam-context="application"\].*agentsam-console-actions-slot/s);
  assert.doesNotMatch(appShell, /cadHostMode|onModeChange/, 'the application shell does not own a Chat/Work mode state');
});


test('mobile navigation reveal moves the hosted header and workspace together', () => {
  const css = readFileSync(new URL('../frontend/agentsam/shared-nav-host.css', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../frontend/agentsam/AgentSamShell.tsx', import.meta.url), 'utf8');
  assert.match(css, /body\.console-theme\.agentsam-shared-navigation:has\(\.as-nav-mobile-push-shell\[data-open="true"\]\) \.console-workspace \{\s*transform: translate3d\(var\(--agentsam-mobile-push-width\),0,0\)/);
  assert.match(css, /body\.console-theme\.agentsam-shared-navigation:has\(\.as-nav-mobile-push-shell\[data-open="true"\]\) \.console-workspace \{\s*transform: translate3d\(var\(--agentsam-mobile-push-width\),0,0\)/);
  assert.match(shell, /destinations: \[\s*\{id:'code',label:'Code'/);
  assert.match(shell, /state\.setActiveApplication\('code'\)/);
  assert.match(shell, /agentsam-mobile-brand-controls/);
  assert.match(shell, /productSwitcher: \{\s*active: isCodeApplication \? 'code' : 'agentsam'/);
});

test('Library uses the shared page frame instead of a route-specific header layout', () => {
  const chrome = readFileSync(new URL('../frontend/src/components/shell/page-chrome.tsx', import.meta.url), 'utf8');
  const library = readFileSync(new URL('../frontend/src/components/media/UnifiedLibraryPage.tsx', import.meta.url), 'utf8');
  assert.match(chrome, /headerClassName\?: string/);
  assert.match(chrome, /contentClassName\?: string/);
  assert.match(chrome, /toolbar\?: ReactNode/);
  assert.match(chrome, /dataAttributes\?: Record/);
  assert.match(library, /data-library-view': view/);
  assert.match(library, /import \{ PageChrome \}/);
  assert.match(library, /<PageChrome/);
  assert.match(library, /headerClassName="agentsam-library-header"/);
  assert.match(library, /contentClassName="agentsam-library-content"/);
});

test('Files opens as the primary workspace and keeps the shared IDE chrome compact', () => {
  const files = readFileSync(new URL('../frontend/src/components/workbench/files.tsx', import.meta.url), 'utf8');
  const sideStage = readFileSync(new URL('../frontend/src/components/workbench/side-stage.tsx', import.meta.url), 'utf8');
  const ideCss = readFileSync(new URL('../../../packages/agentsam-ide/src/surface/workspace-editor.css', import.meta.url), 'utf8');
  const stage = files.slice(files.indexOf('export function FilesStage'), files.indexOf('function FilesContent'));

  assert.match(files, /onRequestFocus\?: \(\) => void/);
  assert.match(files, /if \(!focusRequested\.current\)/);
  assert.match(sideStage, /onRequestFocus=\{\(\) => \{ if \(!codeActive && !workFocused\) onFocusToggle\?\.\(\); \}\}/);
  assert.doesNotMatch(stage, /<header/, 'the Files tab does not add a duplicate project-title toolbar');
  assert.match(files, /work-files-context-pill/);
  assert.match(files, /Connect workspace/);
  assert.match(files, /Open browser folder/);
  assert.match(files, /<WorkspaceGate/);
  const gate = readFileSync(new URL('../frontend/src/components/workbench/workspace-gate.tsx', import.meta.url), 'utf8');
  assert.match(gate, /Connect host/);
  assert.match(files, /onClick=\{\(\)=>setConnectOpen\(true\)\}>Connect workspace/);
  assert.match(files, /if \(active\) window\.dispatchEvent\(new CustomEvent\('agentsam:filesystem-context'/, 'inactive file tabs do not overwrite the active filesystem context');
  assert.match(ideCss, /width:100%; height:100%; min-height:0/);
  assert.match(ideCss, /work-files-stage \.asi-toolbar-identity \{ display:none; \}/);
  assert.match(ideCss, /scrollbar-width:none/);
  assert.match(ideCss, /\.asi-side-content:has\(\.asi-tree-viewport\) \{ overflow:hidden; \}/);
});
