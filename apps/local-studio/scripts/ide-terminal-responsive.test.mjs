import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = path=>readFileSync(new URL(path,import.meta.url),'utf8');
test('Files connects real workspaces without embedding a launcher as its editor',()=>{
 const source=read('../frontend/src/components/workbench/files.tsx');
 assert.doesNotMatch(source,/<NewTabStage/);
 assert.match(source,/Connect workspace/);
 assert.match(source,/Connect local workspace/);
 assert.match(source,/Open browser folder/);
 assert.match(source,/Connect native host/);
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
