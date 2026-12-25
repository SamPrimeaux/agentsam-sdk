import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { INNERANIMAL_COMPANIONS, extendBuiltInCompanion, companionStateAsset } from './companions.ts';
import { COMPANION_COSTUME_PACKS, COMPANION_DUO_DYNAMICS, COMPANION_HABITATS, COMPANION_QUIZ_QUESTIONS, recommendCompanionFromQuiz } from './companion-ecosystem.ts';

test('habitats reference canonical companion identities without creating duplicates', () => {
  const ids = new Set(INNERANIMAL_COMPANIONS.map((item) => item.id));
  assert.equal(INNERANIMAL_COMPANIONS.length, 20);
  assert.equal(ids.size, INNERANIMAL_COMPANIONS.length);
  for (const habitat of COMPANION_HABITATS) {
    assert.ok(habitat.companionIds.length > 0, `${habitat.id} must contain companions`);
    assert.ok(habitat.collectionKey.startsWith('inneranimal.habitat.'));
    assert.ok(['included', 'collectible'].includes(habitat.accessMode));
    for (const id of habitat.companionIds) assert.ok(ids.has(id), `${habitat.id} references unknown companion ${id}`);
  }
  assert.equal(INNERANIMAL_COMPANIONS.find((item) => item.id === 'architect')?.animal, 'Great horned owl');
  assert.deepEqual(COMPANION_HABITATS.find((item) => item.id === 'night-shift')?.companionIds, ['architect', 'bat', 'badger']);
});

test('planned companions never advertise missing runtime artwork as selectable', () => {
  const planned = INNERANIMAL_COMPANIONS.filter((item) => item.status === 'planned');
  assert.equal(planned.length, 8);
  for (const item of planned) {
    assert.equal(item.selectable, false, `${item.id} must wait for runtime art`);
    assert.equal(item.avatarUrl, null);
    assert.deepEqual(item.states, {});
    assert.ok(item.habitatIds.length);
    assert.ok(item.capabilities.length);
  }
  const approvedAtlasProfiles = planned.filter((item) => item.artworkStatus === 'generated-awaiting-ingest');
  assert.equal(approvedAtlasProfiles.length, 0);
  assert.ok(approvedAtlasProfiles.every((item) => item.visualApproval === 'approved'));
  assert.equal(planned.filter((item) => item.artworkStatus === 'brief-only').length, 8);
});

test('four-question quiz resolves to a selectable founding companion', () => {
  assert.equal(COMPANION_QUIZ_QUESTIONS.length, 4);
  const answers = {
    'work-style': 'automate',
    'problem-style': 'automate-first',
    notice: 'repetition',
    presence: 'quiet',
  };
  const match = recommendCompanionFromQuiz(answers);
  assert.equal(match, 'py');
  assert.equal(INNERANIMAL_COMPANIONS.find((item) => item.id === match)?.selectable, true);
  assert.equal(recommendCompanionFromQuiz({
    'work-style': 'architecture', 'problem-style': 'structure', notice: 'dependencies', presence: 'strategic',
  }), 'architect');
});

test('Geaux and Bella have an explicit strategy-to-execution duo contract', () => {
  const duo = COMPANION_DUO_DYNAMICS.find((item) => item.id === 'geaux-bella-handoff');
  assert.ok(duo);
  assert.equal(duo.fromId, 'geaux');
  assert.equal(duo.toId, 'bella');
  assert.equal(duo.trigger, 'strategy-to-execution');
});


test('PrimeTechPy is a ten-direction costume pack on the existing Py identity', () => {
  assert.equal(COMPANION_COSTUME_PACKS.length, 1);
  const pack = COMPANION_COSTUME_PACKS[0];
  assert.equal(pack.id, 'primetechpy');
  assert.equal(pack.companionId, 'py');
  assert.equal(pack.costumeDirections.length, 10);
  assert.ok(pack.costumeDirections.every((item) => item.visualEnhancement && item.signatureMotion));
  assert.equal(INNERANIMAL_COMPANIONS.filter((item) => item.id === 'py').length, 1);
});

test('built-in character overlay extends animation gallery without modifying packaged source', () => {
  const source = INNERANIMAL_COMPANIONS.find((item) => item.id === 'bella')!;
  const before = source.galleryStates?.length;
  const extended = extendBuiltInCompanion(source, [{
    companionId: 'bella',
    animations: [{ id: 'celebrating', label: 'Celebrating', description: '',
      src: '/brand/custom/bella-celebrating.png', fps: 8, frames: 12, loop: true, kind: 'apng' }],
  }]);
  assert.equal(source.galleryStates?.length, before);
  assert.equal(extended.galleryStates?.length, (before || 0) + 1);
  assert.equal(extended.galleryStates?.at(-1)?.id, 'celebrating');
  assert.equal(companionStateAsset(extended, 'celebrating'), '/brand/custom/bella-celebrating.png');
});

test('Chat/Work stays in AgentSam while Code uses the shared shell and corner controls', () => {
  const shell = readFileSync(new URL('./AgentSamShell.tsx', import.meta.url), 'utf8');
  const page = readFileSync(new URL('./AgentSamPage.tsx', import.meta.url), 'utf8');
  const frame = readFileSync(new URL('./PackagedConsoleFrame.tsx', import.meta.url), 'utf8');
  const styles = readFileSync(new URL('./shell.css', import.meta.url), 'utf8');
  assert.match(shell, /const isCodeApplication = pathname === '\/admin\/agentsam' && state\.activeApplication === 'code'/);
  assert.match(shell, /const isAgentSamHome = pathname === '\/admin\/agentsam' && state\.activeApplication === 'agentsam'/);
  assert.match(shell, /const isConversation = isAgentSamHome \|\| pathname\.startsWith\('\/admin\/chats'\)/);
  assert.match(shell, /isConversation && !desktopChrome \? \(/);
  assert.match(shell, /productSwitcher: \{\s*active: isCodeApplication \? 'code' : 'agentsam'/);
  assert.match(shell, /: isCodeApplication \|\| \(isCanvasRoute && !compactViewport\) \? null : \(/);
  assert.match(shell, /<div id="agentsam-chat-header-context-slot" \/>/);
  assert.match(shell, /id="agentsam-chat-header-mode-slot"/);
  assert.doesNotMatch(shell, /HostedGlobalModeHeader/);
  assert.match(page, /const globalModeControl = isAgentSamConversationRoute && empty \?/);
  assert.match(page, /const activeCompanionControl = isAgentSamConversationRoute && !empty \? <button/);
  assert.match(page, /state\.openSideTab\('companion'\)/);
  assert.match(page, /const headerActions = isMobile && empty \? <IconAction label="New chat"/);
  assert.match(page, /createPortal\(globalModeControl \|\| activeCompanionControl, globalHeaderTargets\.mode\)/);
  assert.match(page, /createPortal\(chatHeaderActions, globalHeaderTargets\.actions\)/);
  assert.match(shell, /isAgentSamHome \? <AgentSamStatusBuddy \/> : null/);
  assert.match(frame, /pathname === '\/admin\/agentsam' \? 'conversation' : 'application'/);
  assert.match(styles, /data-agentsam-context="application"[^\n]*agentsam-toggle/);
  assert.match(styles, /#console-notifications-trigger/);
  assert.match(styles, /display:none !important/);
});

test('Code keeps agentic conversation primary and uses the shared global Side Stage controls', () => {
  const shell = readFileSync(new URL('./AgentSamShell.tsx', import.meta.url), 'utf8');
  const sideLayout = readFileSync(new URL('./use-shell-side-stage-layout.tsx', import.meta.url), 'utf8');
  const code = readFileSync(new URL('../src/components/workbench/code-workspace.tsx', import.meta.url), 'utf8');
  const files = readFileSync(new URL('../src/components/workbench/files.tsx', import.meta.url), 'utf8');
  const sideStage = readFileSync(new URL('../src/components/workbench/side-stage.tsx', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('./platform-console.css', import.meta.url), 'utf8');
  const codeStyles = readFileSync(new URL('../src/components/workbench/code-workspace.css', import.meta.url), 'utf8');
  const composer = readFileSync(new URL('../src/components/workbench/composer.tsx', import.meta.url), 'utf8');
  const modelSelect = readFileSync(new URL('../src/components/workbench/model-select.tsx', import.meta.url), 'utf8');
  assert.match(shell, /productSwitcher: \{\s*active: isCodeApplication \? 'code' : 'agentsam'/);
  assert.match(shell, /: isCodeApplication \|\| \(isCanvasRoute && !compactViewport\) \? null : \(/);
  assert.doesNotMatch(shell, /agentsam-code-header-context-slot|agentsam-code-header-actions-slot/);
  assert.match(shell, /platform-console-code-controls/);
  assert.match(shell, /<SidePanelToggle \/>/);
  assert.match(shell, /state\.activeApplication === \"code\"/);
  assert.match(shell, /const newTab = state\.sideTabs\.find\(tab => tab\.kind === \"newtab\"\)/);
  assert.match(shell, /state\.openSideTab\(\"newtab\", \{ title: \"New tab\", ephemeral: false \}\)/);
  assert.match(shell, /window\.matchMedia\('\(max-width: 767px\)'\)/);
  assert.match(shell, /data-side-stage=\{state\.sideOpen/);
  assert.match(shell, /useShellSideStageLayout\(compactViewport\)/);
  assert.match(sideLayout, /if \(compactViewport && sideOpen && !isCompactPreviewKind\(activeSideTab\?\.kind\)\) setSideOpen\(false\);/);
  assert.match(shell, /<Dialog open=\{Boolean\(compactPreview\)\}/);
  assert.match(sideLayout, /agentsam\.studio\.filesPanelWidth/);
  assert.match(sideLayout, /filesWorkspaceActive/);
  assert.match(shell, /state\.sideOpen && !compactViewport && resolvedSideDock === 'left'/);
  assert.match(shell, /state\.sideOpen && !compactViewport && resolvedSideDock === 'right'/);
  assert.doesNotMatch(shell, /<Dialog open=\{compactViewport && state\.sideOpen/);
  assert.match(code, /code-workspace__header/);
  assert.doesNotMatch(code, /code-workspace__session-picker|aria-label=\"Code session\"/);
  assert.match(code, /data-code-primary=\"conversation\"/);
  assert.match(code, /code-workspace__start-thread/);
  assert.match(code, /<MessageList/);
  assert.doesNotMatch(code, /Recent engineering sessions|code-workspace__recent|code-workspace__composer-label|Ask AgentSam|Work in|Choose workspace/);
  assert.match(code, /<strong>Workspace<\/strong>/);
  assert.match(code, /title=\{codeProject \? `Workspace: \$\{codeProject\.name\}` : "Select workspace"\}/);
  assert.match(code, /data-has-project=\{codeProject \? "true" : "false"\}/);
  assert.doesNotMatch(codeStyles, /code-workspace__recent|code-workspace__composer-label|work-in-label|work-in-project/);
  assert.match(codeStyles, /code-workspace__context-chip\[data-has-project="false"\]/);
  assert.match(codeStyles, /code-workspace__workspace-name/);
  assert.match(code, /<Composer/);
  assert.match(code, /CodeBranchPicker/);
  assert.match(code, /setActiveSideTab\(filesTab\.id\)/);
  assert.match(code, /openSideTab\("files"/);
  assert.match(code, /Select workspace/);
  assert.match(code, /Connect a local workspace/);
  assert.doesNotMatch(composer, /GPT-6 Sol Light|displayLabel=/);
  assert.doesNotMatch(modelSelect, /displayLabel|triggerDisplayLabel/);
  assert.match(modelSelect, /preferredChatModel/);
  assert.match(modelSelect, /const triggerLabel = current/);
  assert.match(modelSelect, /Recommended model routing/);
  assert.match(code, /AgentSam local host/);
  assert.doesNotMatch(code, /label=\{sideOpen \? \"Close Side Stage\"/);
  assert.match(sideStage, /filter\(item => !hasPrimaryChat \|\| item\.kind !== "design"\)/);
  assert.doesNotMatch(sideStage, /codeActive \|\| item\.kind !== "files"/);
  assert.match(files, /explorerSide = 'right'/);
  assert.ok(files.includes("explorerSide={explorerSide}"));
  assert.match(layout, /platform-console-code-controls/);
  assert.match(layout, /Keep the contextual top-right control/);
  assert.match(layout, /agentsam-mobile-tool-sheet/);
  assert.match(codeStyles, /@container code-workspace \(max-width: 900px\)/);
  assert.match(codeStyles, /@container code-workspace \(max-width: 640px\)/);
  assert.match(codeStyles, /code-workspace__context-row/);
});

test('AgentSam host-core app remains in Apps and the global selector switches AgentSam and Code', () => {
  const shell = readFileSync(new URL('./AgentSamShell.tsx', import.meta.url), 'utf8');
  const navigation = readFileSync(new URL('./use-studio-navigation.tsx', import.meta.url), 'utf8');
  const manifest = JSON.parse(readFileSync(new URL('../../agentsam.app.json', import.meta.url), 'utf8'));
  const agentSamScreen = manifest.screens.find((item: { id: string }) => item.id === 'local-studio.chat');

  assert.ok(agentSamScreen);
  assert.equal(agentSamScreen.host_core, true);
  assert.equal(agentSamScreen.installation_required, false);
  assert.equal(agentSamScreen.route, '/admin/agentsam');
  assert.doesNotMatch(navigation, /app\.host_core !== true/);
  assert.match(navigation, /app\.hidden !== true/);
  assert.match(shell, /withProductDestination/);
  assert.match(shell, /state\.setActiveApplication\('agentsam'\); go\('\/admin\/agentsam'\)/);
  assert.match(shell, /productSwitcher:/);
  assert.match(shell, /<AgentSamProductMark product="code" \/>/);
});
