import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createFixtureWorkHost, populatedWorkFixture } from '../test/fixtures/work-host.ts';
import { WORK_THEME_CSS_VARS } from '../dist/contracts/index.js';

test('fixture host implements the portable WorkHost snapshot contract', async () => {
  const host = createFixtureWorkHost();
  const snapshot = await host.snapshot();
  assert.equal(snapshot.currentProjectId, populatedWorkFixture.currentProjectId);
  assert.ok(snapshot.projects.length > 0);
});


test('fixture host is test-only and absent from the public package', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const publicEntry = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.equal(pkg.exports['./fixtures'], undefined);
  assert.doesNotMatch(publicEntry, /fixtures/);
  assert.equal(existsSync(new URL('../dist/fixtures/index.js', import.meta.url)), false);
});

test('work theme contract exposes stable CSS variable authority', () => {
  assert.equal(WORK_THEME_CSS_VARS.canvas, '--agentsam-work-canvas');
  assert.equal(WORK_THEME_CSS_VARS.accent, '--agentsam-work-accent');
});


test('embedded WorkShell delegates chrome to the host application', () => {
  const built = readFileSync(new URL('../dist/frontend/index.js', import.meta.url), 'utf8');
  assert.match(built, /presentation/);
  assert.match(built, /embedded/);
  assert.match(built, /data-presentation/);
});


test('embedded Work surfaces retain host height and Mail owns its pane scrolling', () => {
  const theme = readFileSync(new URL('../dist/frontend/theme.css', import.meta.url), 'utf8');
  const workShell = readFileSync(new URL('../src/frontend/WorkShell.tsx', import.meta.url), 'utf8');

  const embeddedRoot = theme.match(/\.agentsam-work-shell\[data-presentation="embedded"\]\s*\{([^}]*)\}/)?.[1] || '';
  const embeddedStage = theme.match(/\.agentsam-work-shell\[data-presentation="embedded"\] \.agentsam-work-stage\s*\{([^}]*)\}/)?.[1] || '';
  const embeddedBody = theme.match(/\.agentsam-work-shell\[data-presentation="embedded"\] \.agentsam-work-stage__body\s*\{([^}]*)\}/)?.[1] || '';
  const mailBody = theme.match(/\.agentsam-work-shell\[data-presentation="embedded"\]\[data-surface="mail"\] \.agentsam-work-stage__body\s*\{([^}]*)\}/)?.[1] || '';

  assert.match(embeddedRoot, /height:\s*100%/);
  assert.match(embeddedRoot, /min-height:\s*0/);
  assert.match(embeddedRoot, /overflow:\s*hidden/);
  assert.match(embeddedStage, /height:\s*100%/);
  assert.match(embeddedStage, /min-height:\s*0/);
  assert.match(embeddedBody, /height:\s*100%/);
  assert.match(embeddedBody, /min-height:\s*0/);
  assert.match(mailBody, /overflow:\s*hidden/);
  assert.match(workShell, /data-surface=\{surface\}/);

  assert.match(theme, /grid-template-columns:\s*minmax\(220px, 250px\)/);
  assert.match(theme, /overflow-x:\s*hidden/);
});

test('Projects surface keeps the established Work grammar and now supports full CRUD', () => {
  const source = readFileSync(new URL('../src/frontend/surfaces/ProjectsSurface.tsx', import.meta.url), 'utf8');
  for (const label of ['All', 'Active', 'Live', 'Starred', 'Closed']) {
    assert.match(source, new RegExp(label));
  }
  assert.match(source, /Search projects/);
  assert.match(source, /\+ New project/);
  assert.match(source, /More actions for/);
  assert.match(source, /Current objective/);
  assert.doesNotMatch(source, /not available on hosted yet/);
});

test('mobile Projects uses clear filters and touch-sized search while project creation stays type-neutral', () => {
  const read = (name) => readFileSync(new URL('../src/frontend/' + name, import.meta.url), 'utf8');
  const projects = read('surfaces/ProjectsSurface.tsx');
  const editor = read('ProjectEditor.tsx');
  const detail = read('surfaces/ProjectDetailSurface.tsx');
  const preview = readFileSync(new URL('../scripts/preview-entry.tsx', import.meta.url), 'utf8');
  const theme = read('theme.css');
  assert.match(projects, /aw-projects__scopes/);
  assert.match(projects, /aw-projects__mobile-search/);
  assert.match(detail, /aw-project-mobile-tabs/);
  const topbar = detail.slice(detail.indexOf('<header className="aw-project-topbar"'), detail.indexOf('</header>'));
  assert.match(topbar, /className="aw-project-topbar__projects"[\s\S]*?>Projects<\/button>/);
  assert.match(topbar, /className="aw-project-topbar__slash"[^>]*>\//);
  assert.match(topbar, /className="aw-project-topbar__project-trigger"/);
  assert.doesNotMatch(topbar, /FolderOpen|ChevronLeft/);
  assert.match(detail, /More project options/);
  assert.doesNotMatch(detail, /Muse Spark|Muse Wonder/);
  assert.doesNotMatch(detail, /Isolated preview|this preview|Add to preview/);
  const createDialog = editor.slice(editor.indexOf('export function ProjectCreateDialog'));
  assert.doesNotMatch(createDialog, /projectType:\s*"internal-tool"/);
  assert.match(createDialog, /Add context/);
  assert.match(createDialog, /type="file"/);
  assert.match(createDialog, /multiple/);
  assert.match(createDialog, /onSave: \(input: WorkProjectInput & \{ name: string \}, files: File\[\]\)/);
  assert.match(createDialog, /contextFiles/);
  assert.doesNotMatch(createDialog, /Optional project context|Add background, references/);
  assert.match(createDialog, /What are you trying to achieve/);
  assert.match(createDialog, /Describe your project, goals, subject/);
  assert.doesNotMatch(createDialog, /Add details/);
  assert.match(preview, /aw-preview-session__project/);
  assert.doesNotMatch(preview, /Muse Spark|Muse Wonder|Live responses are disabled|Preview only/);
  assert.match(theme, /aw-project-detail\[data-active-tab="home"\] \.aw-project-start-section/);
  assert.match(theme, /aw-project-mobile-tabs/);
});

test('every Work surface hides controls the host cannot perform (capability gated)', () => {
  const read = (name) => readFileSync(new URL(`../src/frontend/${name}`, import.meta.url), 'utf8');
  assert.match(read('surfaces/TicketsSurface.tsx'), /caps\.create/);
  assert.match(read('surfaces/ProjectsSurface.tsx'), /caps\.delete/);
  assert.match(read('surfaces/CalendarSurface.tsx'), /caps\.update/);
});

test('theme: no literal colors in Work UI source; hex only in the standalone defaults block', () => {
  const COLOR = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/;
  const dir = new URL('../src/frontend/', import.meta.url);
  const files = [];
  const walk = (url) => {
    for (const entry of readdirSync(url, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? '/' : ''), url);
      if (entry.isDirectory()) walk(child);
      else if (/\.(tsx|ts)$/.test(entry.name) && entry.name !== 'theme.ts') files.push(child);
    }
  };
  walk(dir);
  for (const file of files) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), COLOR, `literal color in ${file.pathname.split('/src/')[1]}`);
  }
  const css = readFileSync(new URL('../src/frontend/theme.css', import.meta.url), 'utf8');
  const afterDefaults = css.slice(css.indexOf('.agentsam-work {'));
  assert.doesNotMatch(afterDefaults, COLOR, 'theme.css has literal colors outside the :root defaults block');
});


test('mobile work flow exposes real Quick Create actions while preserving five-item navigation', () => {
  const read = (name) => readFileSync(new URL('../src/frontend/' + name, import.meta.url), 'utf8');
  const shell = read('WorkShell.tsx');
  const product = read('WorkProduct.tsx');
  const theme = read('theme.css');
  assert.match(shell, /onQuickCreate/);
  assert.match(shell, /aw-mobile-create/);
  for (const action of ['createTicket', 'createProject', 'createEvent']) assert.match(product, new RegExp(action));
  for (const editor of ['ProjectEditor', 'TicketEditor', 'EventEditor']) assert.match(product, new RegExp(editor));
  assert.match(theme, /safe-area-inset-bottom/);
  assert.match(theme, /min-height: 44px/);
  assert.match(theme, /aw-quick-create-sheet/);
  for (const nav of ['calendar', 'tickets', 'mail', 'projects', 'artifacts']) assert.match(shell, new RegExp('id: "' + nav + '" as const'));
});

test('desktop WorkHost transports the same CRUD API paths through the authenticated generic bridge', () => {
  const localStudio = readFileSync(new URL('../../../apps/local-studio/frontend/src/components/work/LocalStudioWorkPage.tsx', import.meta.url), 'utf8');
  const bridge = readFileSync(new URL('../../agentsam-desktop-shell/src-tauri/src/commands/local_identity.rs', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8');
  assert.match(localStudio, /createWorkCrud\(request\)/);
  assert.match(localStudio, /snapshotRequest.from/);
  assert.match(localStudio, /snapshotRequest.to/);
  for (const prefix of ['/api/projects', '/api/calendar/events', '/api/tickets']) {
    assert.ok(client.includes(prefix), 'shared Work client missing route ' + prefix);
  }
  // Desktop deliberately transports the same-origin /api namespace generically;
  // it must not maintain a second, incomplete app-specific route allowlist.
  assert.match(bridge, /path\.starts_with\("\/api\/"\)/);
  assert.match(bridge, /studio_service_api_path_invalid/);
  assert.match(bridge, /generic_api_transport_accepts_same_origin_api_paths_without_app_route_allowlists/);
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) assert.match(bridge, new RegExp('"'+ method + '" => Method::' + method));
});

test('project portfolio keeps real ticket planning and project timeline is an editable calendar', () => {
  const read = (name) => readFileSync(new URL('../src/frontend/' + name, import.meta.url), 'utf8');
  const portfolio = read('ProjectPortfolio.tsx');
  const plan = read('ticket-plan.ts');
  const calendar = read('ProjectTimelineCalendar.tsx');
  const detail = read('surfaces/ProjectDetailSurface.tsx');
  assert.match(portfolio, /sameProject/);
  assert.match(portfolio, /onOpenTicket/);
  assert.match(portfolio, /timelineItems/);
  assert.match(plan, /provenance: "scheduled"/);
  assert.match(plan, /provenance: "activity"/);
  assert.match(detail, /ProjectTimelineCalendar/);
  assert.match(detail, /hideTimelineMode/);
  assert.match(calendar, /data-view=\{view\}/);
  assert.match(calendar, /onDrop=\{\(event\) => handleDrop\(event, day\)\}/);
  assert.match(calendar, /moveTicket/);
  assert.match(calendar, /createTicketOn/);
  assert.match(calendar, /EventEditor/);
});

test('ticket queue uses compact actionable recommendations and supports collapsing filters', () => {
  const file = readFileSync(new URL('../src/frontend/surfaces/TicketsSurface.tsx', import.meta.url), 'utf8');
  assert.match(file, /aw-focus-item/);
  assert.match(file, /aw-ticket-search/);
  assert.match(file, /aria-expanded=\{showFilters\}/);
  assert.doesNotMatch(file, /plan\.batch\.slice\(0, 4\)\.map/);
});


test('Work project conversations are assigned Local Studio chats, not IAM records', () => {
  const read = (name) => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
  const detail = read('frontend/surfaces/ProjectDetailSurface.tsx');
  const panel = read('frontend/ProjectChatsPanel.tsx');
  const contracts = read('contracts/index.ts');
  assert.match(detail, /ProjectChatsPanel/);
  assert.match(detail, /chatHost=|host=\{chatHost/);
  assert.match(panel, /Assign an existing conversation/);
  assert.match(panel, /New chat/);
  assert.match(panel, /\/chats\//);
  assert.doesNotMatch(panel, /\/trails|IAM session|\/api\/agent\/sessions/);
  assert.match(contracts, /listProjectChats/);
  assert.match(contracts, /assignProjectChat/);
  assert.match(contracts, /createProjectChat/);
});

test('project detail keeps project-aware context, host-backed composition and contextual resources', () => {
  const detail = readFileSync(new URL('../src/frontend/surfaces/ProjectDetailSurface.tsx', import.meta.url), 'utf8');
  const projects = readFileSync(new URL('../src/frontend/surfaces/ProjectsSurface.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/frontend/theme.css', import.meta.url), 'utf8');
  const localStudio = readFileSync(new URL('../../../apps/local-studio/frontend/src/components/work/LocalStudioWorkPage.tsx', import.meta.url), 'utf8');
  const appShell = readFileSync(new URL('../../../apps/local-studio/frontend/src/components/shell/AppShellFrame.tsx', import.meta.url), 'utf8');
  const adapter = readFileSync(new URL('../../../apps/local-studio/frontend/src/lib/project-chat-links.ts', import.meta.url), 'utf8');
  const workspace = readFileSync(new URL('../../../apps/local-studio/frontend/src/components/shell/chat-workspace.tsx', import.meta.url), 'utf8');
  const composerControls = readFileSync(new URL('../../../apps/local-studio/frontend/src/components/work/ProjectComposerControls.tsx', import.meta.url), 'utf8');
  const workProduct = readFileSync(new URL('../src/frontend/WorkProduct.tsx', import.meta.url), 'utf8');
  assert.match(detail, /className="aw-project-composer"/);
  assert.match(detail, /createProjectChat\(project\.id, message \|\| undefined, project\.contextFiles \?\? \[\]\)/);
  assert.match(detail, /stageProjectContextFiles/);
  assert.match(detail, /type="file"[\s\S]*?multiple/);
  assert.match(workProduct, /host\.stageProjectContextFiles\(project\.id, files, project\.accountId\)/);
  assert.match(adapter, /setPendingComposerAttachments/);
  assert.match(adapter, /attachments/);
  assert.match(detail, /aw-project-sidebar/);
  assert.match(detail, /aw-project-metrics/);
  assert.match(detail, /aw-project-work-item/);
  assert.match(detail, /chat\.starred/);
  assert.match(detail, /Recents/);
  assert.match(detail, /aria-label="Recent sessions"/);
  assert.match(detail, /aw-project-topbar/);
  assert.match(detail, /aw-project-mobile-tabs/);
  assert.match(detail, /aria-haspopup="menu"/);
  assert.match(detail, /aw-project-topbar__projects/);
  assert.match(detail, /aw-project-topbar__slash/);
  const topbar = detail.slice(detail.indexOf('<header className="aw-project-topbar"'), detail.indexOf('</header>'));
  assert.doesNotMatch(topbar, /FolderOpen|ChevronLeft/);
  assert.match(detail, /composerControls/);
  assert.doesNotMatch(detail, /modelMenuOpen|effortMenuOpen|runModeMenuOpen|selectedModel|selectedEffort/);
  assert.match(workProduct, /composerControls=\{composerControls\}/);
  assert.match(composerControls, /ModelSelect gauge workStyle/);
  assert.match(composerControls, /RunModeSelect/);
  assert.match(detail, /navigationToggle/);
  assert.match(projects, /aw-projects-page/);
  assert.match(css, /\.agentsam-work \.aw-projects-page \{ width: 100%; max-width: 1040px;/);
  assert.match(css, /\.aw-project-home-layout/);
  assert.match(css, /\.aw-project-detail \.aw-project-home-layout \{\s*max-width: none;/);
  assert.match(css, /\.aw-project-metrics/);
  assert.match(css, /\.aw-project-sidebar/);
  assert.match(css, /\.aw-project-topbar/);
  assert.match(localStudio, /navigationToggle=\{surface === "project-detail" \? <Nav\.Trigger \/>/);
  assert.match(localStudio, /composerControls=\{surface === "project-detail" \? <ProjectComposerControls \/>/);
  assert.match(appShell, /isProjectDetailRoute/);
  assert.match(css, /\.aw-work-content-layout\[data-ticket-open="true"\] \.aw-work-content-primary \{ display: none; \}/);
  assert.match(adapter, /modelSelection = \{ \.\.\.store\.modelSelection \}/);
  assert.match(adapter, /store\.setRunMode\(id, runMode\)/);
  assert.match(adapter, /store\.send\(id, "chat", message, \{ projectId, modelSelection, runMode, attachments \}\)/);
  assert.match(workspace, /Math\.min\(560, window\.innerWidth \* 0\.36\)/);
});

test('Work delegates installed project apps to the host instead of defining a second project registry', () => {
  const contracts = readFileSync(new URL('../src/contracts/index.ts', import.meta.url), 'utf8');
  const detail = readFileSync(new URL('../src/frontend/surfaces/ProjectDetailSurface.tsx', import.meta.url), 'utf8');
  const localStudio = readFileSync(new URL('../../../apps/local-studio/frontend/src/components/work/LocalStudioWorkPage.tsx', import.meta.url), 'utf8');
  assert.match(contracts, /projectApps\?\(project: WorkProject\)/);
  assert.match(detail, /chatHost\?\.projectApps\?\.\(project\)/);
  assert.match(detail, /onNavigate\(app.href\)/);
  assert.match(localStudio, /projectApps: studioProjectApps/);
  assert.match(localStudio, /\/admin\/cad\?project=/);
  assert.doesNotMatch(detail, /\/admin\/cad/);
});

test("isolated preview calendar supports local-only event create, edit, and delete",()=>{
  const preview=readFileSync(new URL('../scripts/preview-host.ts',import.meta.url),'utf8');
  assert.match(preview,/calendar: \{ create: true, update: true, delete: true \}/);
  assert.match(preview,/async createEvent\(input: WorkEventInput/);
  assert.match(preview,/async updateEvent\(id: string, patch: WorkEventInput\)/);
  assert.match(preview,/async deleteEvent\(id: string\)/);
  assert.match(preview,/source: "primary"/);
  assert.match(preview,/commit\(\);/);
});

test("Project context uses explicit project-linked media and project covers can be selected from Media",()=>{
  const detail=readFileSync(new URL('../src/frontend/surfaces/ProjectDetailSurface.tsx',import.meta.url),'utf8');
  const editor=readFileSync(new URL('../src/frontend/ProjectEditor.tsx',import.meta.url),'utf8');
  const projects=readFileSync(new URL('../src/frontend/surfaces/ProjectsSurface.tsx',import.meta.url),'utf8');
  const artifacts=readFileSync(new URL('../src/frontend/surfaces/ArtifactsSurface.tsx',import.meta.url),'utf8');
  assert.match(detail,/artifact\.projectId === project\.id/);
  assert.match(detail,/panel === "context"/);
  assert.match(detail,/await actions\.updateProject\(project\.id, \{ description: contextDraft\.trim\(\) \}\)/);
  assert.doesNotMatch(detail,/localContextEntries/);
  assert.doesNotMatch(detail,/tab === "gallery"/);
  assert.match(detail,/openArtifact/);
  assert.match(editor,/coverImageUrl/);
  assert.match(editor,/mediaLibraryHref/);
  assert.match(editor,/Upload in Media Library/);
  assert.match(editor,/onRefreshAssets/);
  assert.ok(projects.includes("coverImages={artifacts}"));
  assert.match(artifacts,/initialSource/);
  assert.match(artifacts,/view === "trash"/);
  assert.match(artifacts,/onOpenArtifact/);
});

test('Artifacts is a shared Library with six focused creation routes and responsive menus', () => {
  const surface = readFileSync(new URL('../src/frontend/surfaces/ArtifactsSurface.tsx', import.meta.url), 'utf8');
  const stage = readFileSync(new URL('../../../apps/local-studio/frontend/src/components/workbench/artifacts.tsx', import.meta.url), 'utf8');
  const launcher = readFileSync(new URL('../../../apps/local-studio/frontend/src/lib/work/artifact-launcher.ts', import.meta.url), 'utf8');
  const mapper = readFileSync(new URL('../../../apps/local-studio/backend/worker/work-library-resources.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/frontend/theme.css', import.meta.url), 'utf8');
  for (const label of ['All', 'Yours', 'Shared', 'Docs', 'Slides', 'Sheets', 'Design', 'Data', 'Whiteboard']) {
    assert.match(surface, new RegExp('label: "' + label + '"'));
  }
  assert.match(surface, /agentsam-workbench\/creative-covers/);
  for (const cover of ['docs', 'slides', 'sheets', 'design', 'data', 'whiteboard']) {
    assert.match(surface, new RegExp('cover: CREATIVE_WIDGET_COVERS\.' + cover));
  }
  assert.equal([...surface.matchAll(/src=\{option\.cover\}/g)].length, 2, 'both quick-create tiles and the create menu must use the same SVG artwork');
  assert.doesNotMatch(surface, /option\.icon|<Icon size=\{31\}/, 'creation art must not fall back to Lucide icons');
  assert.match(surface, /aria-label="Search artifacts"/);
  assert.match(surface, /aria-label="Filter artifacts"/);
  assert.match(surface, /aria-label="Filter by view"/);
  assert.match(surface, /sorted\.slice\(0, 50\)/);
  assert.match(surface, /view === "starred"/);
  assert.match(surface, /view === "recent"/);
  assert.match(surface, /aria-label="Sort artifacts"/);
  assert.match(surface, /aria-label="Create artifact"/);
  assert.match(surface, /openInWorkspace/);
  assert.match(surface, /new URL\(artifact\.open \|\| artifact\.preview/);
  assert.match(surface, /artifact\.id\.startsWith\("local:"\)/);
  assert.match(stage, /sharedLiveWorkHost\(\)/);
  assert.match(stage, /surface: "artifacts"/);
  assert.doesNotMatch(stage, /NewTabStage|if \(!project\)/);
  assert.match(stage, /onOpenArtifact=\{openLibraryArtifact\}/);
  assert.match(launcher, /artifactType === "design-canvas"/);
  assert.match(launcher, /export function startArtifactCreation/);
  assert.match(launcher, /if \(kind === "data"\)/);
  assert.match(launcher, /export function openLibraryArtifact/);
  assert.match(launcher, /localArtifactTarget/);
  assert.match(launcher, /setSideOpen\(false\)/);
  assert.match(launcher, /navigateApp\("\/admin\/canvas\?host="/);
  assert.doesNotMatch(launcher, /CREATION_PROMPTS|setDraft\(chatId/);
  assert.match(mapper, /row\.artifact_type === 'design-canvas'/);
  assert.match(css, /@media\(max-width:900px\)/);
  assert.match(css, /@media\(max-width:560px\)/);
});

test('Work project timer uses the same transport in hosted and desktop Work', async () => {
  const { createWorkCrud } = await import('../dist/client/index.js');
  const calls=[];
  const crud=createWorkCrud(async (path,method,body)=>{
    calls.push({path,method,body});
    return new Response(JSON.stringify({measurements:{projectId:'p1'},metricsPersisted:true}),{
      status:200,headers:{'content-type':'application/json'}
    });
  });
  const result=await crud.projectTimer('p1','start');
  assert.equal(result.metricsPersisted,true);
  await crud.projectTimer('p1','stop','te_a');
  assert.deepEqual(calls,[
    {path:'/api/work/projects/p1/timer/start',method:'POST',body:{}},
    {path:'/api/work/projects/p1/timer/stop',method:'POST',body:{timerId:'te_a'}},
  ]);
});


test('Artifacts library paginates large result sets and preserves container-responsive creation tiles', () => {
  const surface = readFileSync(new URL('../src/frontend/surfaces/ArtifactsSurface.tsx', import.meta.url), 'utf8');
  const theme = readFileSync(new URL('../src/frontend/theme.css', import.meta.url), 'utf8');
  assert.match(surface, /ARTIFACT_PAGE_SIZE = 60/);
  assert.match(surface, /displayedArtifacts = visible\.slice\(0, visibleLimit\)/);
  assert.match(surface, /displayedArtifacts\.map\(/);
  assert.match(surface, /visible\.length > visibleLimit/);
  assert.match(surface, /setVisibleLimit\(\(limit\) => Math\.min\(/);
  assert.match(surface, /\[query, source, kind, view, sortBy\]/);
  assert.match(theme, /container-type:inline-size/);
  assert.match(theme, /@container \(max-width:660px\)/);
  assert.match(theme, /@container \(max-width:330px\)/);
  assert.match(theme, /agentsam-artifact-hub__create-card:focus-visible/);
});


test('Mail surface fits embedded Work containers and keeps overlays scoped to its workspace', () => {
  const mail = readFileSync(new URL('../src/frontend/surfaces/MailSurface.tsx', import.meta.url), 'utf8');
  const theme = readFileSync(new URL('../src/frontend/theme.css', import.meta.url), 'utf8');
  const product = readFileSync(new URL('../src/frontend/WorkProduct.tsx', import.meta.url), 'utf8');
  assert.match(mail, /className="agentsam-work-mail-surface" data-active-pane=\{activePane\}/);
  assert.doesNotMatch(mail, /minWidth:\s*880/);
  assert.doesNotMatch(mail, /position:\s*"fixed"/);
  assert.match(mail, /agentsam-work-mail-mobile-toolbar/);
  assert.match(mail, /Your inbox is clear/);
  assert.match(mail, /The sender address can differ from the mailbox connected/);
  assert.match(theme, /container-name:\s*aw-work-content/);
  assert.match(theme, /@container aw-work-content \(max-width: 640px\)/);
  assert.match(theme, /\.agentsam-work-mail-surface\[data-active-pane="reader"\]/);
  assert.match(theme, /\.agentsam-work-mail-composer\s*\{[^}]*position:\s*absolute/s);
  assert.match(theme, /\.agentsam-work-mail-connections\s*\{[^}]*position:\s*absolute/s);
  assert.match(product, /loading=\{snapshotLoading && !loadError\}/);
  assert.match(product, /data-surface=\{surface\}/);
});
