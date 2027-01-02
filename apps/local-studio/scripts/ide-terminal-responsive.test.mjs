import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = path=>readFileSync(new URL(path,import.meta.url),'utf8');
// #1188 intentionally keeps host onboarding out of the disconnected Files viewer.
// Guard the actual browser gesture and the Code workspace's authorized host flow.
test('Files stays a file-source surface and workspace connection remains available from Code',()=>{
 const source=read('../frontend/src/components/workbench/files.tsx');
 const code=read('../frontend/src/components/workbench/code-workspace.tsx');
 const gate=read('../frontend/src/components/workbench/workspace-gate.tsx');
 assert.doesNotMatch(source,/<NewTabStage/);
 const empty=source.slice(source.indexOf('// Disconnected Files remains'),source.indexOf('if (!workspace)'));
 assert.match(empty,/if \(!project \|\| projectNeedsConnection\(project\) \|\| !ready\)/);
 assert.match(empty,/browserFsaReady\?<IconAction[^>]*label="Open folder" onClick=\{\(\)=>void openBrowserFolder\(\)\}/);
 assert.doesNotMatch(empty,/<AgentSamFilesystem|<WorkspaceGate|Connect native host|Connect workspace/);
 assert.match(source,/await chooseBrowserFsaIDEWorkspace\(browserScope\)/);
 assert.match(source,/await reconnectBrowserFsaIDEWorkspace\(browserScope,/);
 assert.match(source,/createRuntimeIDEWorkspace\(runtimeProbeBaseUrl, runtimeProbeCapability,/);
 assert.match(code,/onClick=\{\(\) => \{ setConnectOpen\(false\); setConnectDialogOpen\(true\); \}\}>[\s\S]*?Connect a local workspace/);
 assert.match(code,/<WorkspaceGate[\s\S]*?application="code"[\s\S]*?presentation="dialog"[\s\S]*?open=\{connectDialogOpen\}/);
 assert.match(gate,/useWorkStore\(\(s\) => s.createFilesystemProject\)/);
 assert.match(gate,/await requestAgentsamdPairing\(\)/);
 assert.match(gate,/onClick=\{\(\) => void onOpenBrowserFolder\(\)\}/);
});
test('Terminal is a Side Stage tool and does not create a second mobile dock or safe area',()=>{
 const shell=read('../frontend/agentsam/shell.css');
 const stage=read('../frontend/src/components/workbench/side-stage.tsx');
 const dock=read('../frontend/agentsam/AgentSamLaunchDock.tsx');
 assert.match(stage,/tab\?\.kind === "terminal" \? <TerminalPane variant="side" \/> : null/);
 assert.match(stage,/data-side-stage-kind=/);
 assert.match(shell,/:not\(:has\(\[data-side-stage-kind="terminal"\] \[data-terminal-viewport\] textarea:focus\)\)/);
 assert.doesNotMatch(dock,/terminalStageActive|workSurface === 'terminal'/);
});
test('Portable IDE uses actual container width and retains access to secondary actions',()=>{
 const source=read('../../../packages/agentsam-ide/src/surface/WorkspaceEditor.tsx');
 const css=read('../../../packages/agentsam-ide/src/surface/workspace-editor.css');
 assert.match(source,/data-compact-pane=\{compactPane\}/);
 assert.match(source,/setActive\(file.path\);setCompactPane\('editor'\)/);
 assert.match(source,/aria-label="More editor actions"/);
 assert.match(css,/@container \(max-width:720px\)/);
 assert.match(css,/\.asi-ide\[data-compact-pane=editor\] \.asi-main \.asi-aside \{ display:none;/);
 assert.doesNotMatch(css,/minmax\(130px,34%\)/);
});

test('Virtualized file rows do not give the action button the explorer width',()=>{
 const css=read('../../../packages/agentsam-ide/src/surface/workspace-editor.css');
 const tree=read('../../../packages/agentsam-ide/src/surface/WorkspaceTreeView.tsx');
 assert.doesNotMatch(css,/\.asi-tree-viewport\s+\.asi-tree\s+button\s*\{\s*width:\s*100%/);
 assert.match(css,/\.asi-tree-viewport\s+\.asi-tree-row\s*>\s*\.asi-tree-open\s*\{[^}]*flex:1 1 0;[^}]*width:auto;/);
 assert.match(tree,/entry\.displayName\?\.trim\(\)/);
});
test('Code header and model picker retain compact explicit controls',()=>{
 const code=read('../frontend/src/components/workbench/code-workspace.tsx');
 const models=read('../frontend/src/components/workbench/model-select.tsx');
 assert.match(code,/<h1>What should we build\?<\/h1>/);
 assert.match(code,/variant="ghost" size="icon-sm" label="Previous code session"/);
 // #1091: use only model-declared controls and show active effort without redundant automatic label.
 assert.match(models,/const effortOptions = useMemo\(\(\) => reasoningEffortOptions\(current\), \[current\]\)/);
 assert.match(models,/const effort = activeReasoningEffort\(current, selection\)/);
 assert.match(models,/const effortDisplayLabel = effortOptions.length && effort !== "auto" \? reasoningEffortLabel\(current, effort\) : null/);
 assert.match(models,/effortDisplayLabel \? <span className="as-model-pill__effort">\{effortDisplayLabel\}<\/span>/);
 assert.match(models,/effortOptions.length > 1 \? \(/);
 assert.match(models,/<input\s+type="range"[\s\S]*?max=\{effortOptions.length - 1\}[\s\S]*?aria-label="Reasoning effort"[\s\S]*?onChange=\{event => setEffort\(effortOptions\[Number\(event.target.value\)\]\?\.value \|\| "auto"\)\}/);
 assert.match(models,/aria-label="Reset model controls to provider defaults"/);
});
test('Terminal retry is limited to the failed session and does not reload the app',()=>{
 const terminal=read('../frontend/src/components/workbench/terminal.tsx');
 const runtime=read('../frontend/src/lib/work/terminal-runtime.ts');
 assert.doesNotMatch(terminal,/window\.location\.reload\(/);
 assert.match(terminal,/retrySharedTerminal\(sessionId, hostRef\.current/);
 assert.match(runtime,/export async function retrySharedTerminal\(sessionId:/);
 const retry=runtime.slice(runtime.indexOf('export async function retrySharedTerminal'),runtime.indexOf('export async function closeSharedTerminalSession'));
 assert.doesNotMatch(retry,/method:\s*"DELETE"|closeSharedTerminalSession\(/);
 assert.match(retry,/bootstraps\.has\(sessionId\)/);
 assert.match(retry,/session\.state === "connecting" \|\| session\.state === "connected"/);
 assert.match(runtime,/session\.state !== "error" && session\.state !== "exited"/);
});

test('Terminal session strip stays separate from its fixed action group and responds to its own width',()=>{
 const terminal=read('../frontend/src/components/workbench/terminal.tsx');
 const css=read('../frontend/src/components/workbench/terminal-pane.css');
 assert.match(terminal,/className="studio-terminal-session-strip"/);
 assert.match(terminal,/className="studio-terminal-toolbar-actions"/);
 assert.match(terminal,/aria-pressed=\{session.id === resolvedSessionId\}/);
 assert.match(css,/container-name:\s*studio-terminal/);
 assert.match(css,/@container studio-terminal \(max-width: 560px\)/);
 assert.match(css,/\.studio-terminal-session-strip\s*\{[^}]*overflow-x:\s*auto/);
 assert.doesNotMatch(css,/flex-wrap:\s*wrap/);
});
test('Code workspace names the actual split-pane container used by responsive rules',()=>{
 const css=read('../frontend/src/components/workbench/code-workspace.css');
 assert.match(css,/\.code-workspace\s*\{[^}]*container-name:\s*code-workspace/);
 assert.match(css,/@container code-workspace \(max-width: 900px\)/);
 assert.match(css,/@container code-workspace \(max-width: 640px\)/);
});
