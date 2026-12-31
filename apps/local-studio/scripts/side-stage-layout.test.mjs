import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("Side Stage dock preference and tab order are part of the existing persisted Work store", async () => {
  const store = await read("frontend/src/lib/work/store.ts");
  const layout = await read("frontend/src/lib/work/side-stage-layout.ts");
  assert.match(layout, /export type SideDock = "auto" \| "left" \| "right"/);
  assert.match(store, /sideDock: normalizeSideDock\(raw\?\.sideDock\)/);
  assert.match(store, /setSideDock: \(sideDock\) => set\(\{ sideDock \}\)/);
  assert.match(store, /reorderSideTab: \(id, targetId\) => set\(/);
  assert.match(store, /reorderSideTabs\(s\.sideTabs, id, targetId\)/);
  assert.match(store, /sideDock: s\.sideDock/);
});

test("Side Stage tabs support native drag-and-drop and keyboard reordering", async () => {
  const stage = await read("frontend/src/components/workbench/side-stage.tsx");
  assert.match(stage, /draggable=\{visibleTabs\.length > 1\}/);
  assert.match(stage, /onDragStart=\{\(event\) => handleTabDragStart/);
  assert.match(stage, /onDragOver=\{/);
  assert.match(stage, /onDrop=\{\(event\) => \{ if \(!event.dataTransfer.types.includes\(SIDE_STAGE_DOCK_DRAG_TYPE\)\) handleTabDrop/);
  assert.match(stage, /event\.altKey/);
  assert.match(stage, /reorderSideTab\(item\.id, target\.id\)/);
  assert.match(stage, /data-drop-target=/);
});

test("Side Stage layout exposes working left/right dock controls, resize and full-view actions", async () => {
  const shell = await read("frontend/agentsam/AgentSamShell.tsx");
  const stage = await read("frontend/src/components/workbench/side-stage.tsx");
  const page = await read("frontend/agentsam/AgentSamPage.tsx");
  const css = await read("frontend/agentsam/platform-console.css");
  assert.match(shell, /state\.sideDock === ["']auto["']/);
  const frame = await read("frontend/agentsam/DockedStageFrame.tsx");
  assert.match(shell, /<DockedStageFrame stageRef=\{stageRef\} dock=\{resolvedSideDock\}/);
  assert.equal((shell.match(/<SideStage workFocused=/g) || []).length, 1);
  assert.equal((frame.match(/id="agentsam-side-stage"/g) || []).length, 1);
  assert.match(frame, /onDockChange\(dockAtEvent\(event\)\)/);
  assert.match(shell, /onDockChange=\{state\.setSideDock\}/);
  const layout = await read('frontend/agentsam/use-shell-side-stage-layout.tsx');
  assert.match(layout, /agentsam\.studio\.agentPanelWidth/);
  assert.match(shell, /useShellSideStageLayout\(compactViewport\)/);
  assert.match(stage, /Move Side Stage to left/);
  assert.match(stage, /Move Side Stage to right/);
  assert.match(stage, /onDockChange\?\.\("left"\)/);
  assert.match(stage, /onDockChange\?\.\("right"\)/);
  assert.match(stage, /label=\{workFocused \? "Exit fullscreen" : "Enter fullscreen"\}/);
  assert.match(page, /label=\{state\.sideOpen \? 'Close side workspace' : 'Open side workspace'\}/);
  assert.match(css, /data-side-dock="left".*platform-console-assistant \{ order: -2; \}/);
  assert.match(stage, /draggable=\{Boolean\(onDockChange\)\}/);
  assert.match(stage, /data-side-stage-actions=/);
  assert.match(shell, /Customize navigation.*settings\/themes\?view=navigation/);
});

test("Work project selection lives in the shared composer, not the global breadcrumb slot", async () => {
  const page = await read("frontend/agentsam/AgentSamPage.tsx");
  const composer = await read("frontend/src/components/workbench/composer.tsx");
  assert.doesNotMatch(page, /WorkProjectSelect|ProjectPicker/);
  assert.match(composer, /import \{ ProjectPicker \}/);
  assert.match(composer, /<ProjectPicker chatId=\{targetId\} showTrigger=\{false\} \/>/);
});
