import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculateChatDockResize } from "./chat-dock.ts";

test("chat/stage divider resizes within its available bounds", () => {
  assert.deepEqual(calculateChatDockResize("left", 420, -80, 1000), { dock: "left", width: 500, docked: false });
  assert.deepEqual(calculateChatDockResize("left", 420, 400, 1000), { dock: "left", width: 240, docked: false });
});

test("dragging beyond the expanded stage limit docks AgentSam chat on the right", () => {
  assert.deepEqual(calculateChatDockResize("left", 1000, -90, 1000), { dock: "right", width: 1000, docked: true });
});

test("dragging beyond the collapsed stage limit docks AgentSam chat on the left", () => {
  assert.deepEqual(calculateChatDockResize("right", 280, 80, 1000), { dock: "left", width: 420, docked: true });
});

test("one pointer drag cannot bounce the chat pane repeatedly between sides", () => {
  assert.deepEqual(calculateChatDockResize("right", 1000, 900, 1000, true), { dock: "right", width: 240, docked: false });
});


test("ChatWorkspace moves the existing conversation pane instead of mounting a second assistant", async () => {
  const source = await readFile(new URL("./chat-workspace.tsx", import.meta.url), "utf8");
  assert.equal((source.match(/<ChatThread\s*\/>/g) ?? []).length, 1);
  assert.match(source, /chatDock === "left"/);
  assert.match(source, /\[sidePane, splitHandle, chatPane\]/);
  assert.match(source, /agentsam\.studio\.chatDock/);
  assert.match(source, /Move AgentSam chat to the right/);
});


test("project chats use the project folder header and compact mobile action menu", async () => {
  const source = await readFile(new URL("./chat-workspace.tsx", import.meta.url), "utf8");
  assert.match(source, /projects\.find\(\(project\) => project\.id === chat\.workProjectId/);
  assert.match(source, /Folder className=/);
  assert.match(source, /Open project \$\{workProject\.name\}/);
  assert.match(source, /to="\/admin\/projects\/\$projectId"/);
  assert.match(source, /More chat options/);
  assert.match(source, /DropdownMenuContent/);
  assert.match(source, /hidden items-center gap-1 md:flex/);
});

test("fullscreen expands the Side Stage, keeps the conversation composer mounted, and exposes an exit control", async () => {
  const workspace = await readFile(new URL("./chat-workspace.tsx", import.meta.url), "utf8");
  const stage = await readFile(new URL("../workbench/side-stage.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../styles.css", import.meta.url), "utf8");

  assert.match(workspace, /workFocused=\{stageFull\}/);
  assert.match(workspace, /onFocusToggle=\{\(\) => setStageFull/);
  assert.match(workspace, /agentsam-fullview-chat-resize-x/);
  assert.match(workspace, /agentsam-fullview-chat-resize-y/);
  assert.match(workspace, /<ChatThread\s*\/>/);
  assert.match(stage, /Exit fullscreen/);
  assert.match(stage, /<Composer targetId=\{codeSessionId\} targetKind="chat" workMode codeMode/);
  assert.match(styles, /\[data-chat-collapsed="true"\] \[data-agent-conversation-body\]/);
  assert.match(styles, /agentsam-fullview-chat \[data-agent-conversation-composer\]/);
});

test("Design Canvas uses the shared desktop Side Stage with an AgentSam tab and the + New tab action", async () => {
  const route = await readFile(new URL("../../routes/(apps)/admin/canvas.tsx", import.meta.url), "utf8");
  const shell = await readFile(new URL("../../../agentsam/AgentSamShell.tsx", import.meta.url), "utf8");
  const stage = await readFile(new URL("../workbench/side-stage.tsx", import.meta.url), "utf8");

  assert.match(route, /creativeHosts = \["page", "document", "spreadsheet", "slides", "design", "code", "system", "whiteboard"\]/);
  assert.match(route, /work\.setSideOpen\(true\)/);
  assert.match(route, /agentsam:side-stage-show-primary-chat/);
  assert.match(route, /sideOpen && primaryChatVisible/);
  assert.match(shell, /primaryChat=\{isCanvasRoute \?/);
  assert.doesNotMatch(shell, /state\.sideOpen && !isCanvasRoute && !compactViewport/);
  assert.match(stage, /data-side-tab-id="primary-canvas-chat"/);
  assert.match(stage, /openSideTab\("newtab", \{ ephemeral: false \}\)/);
  assert.match(stage, /setPrimaryChatSelected\(false\)/);
});

test("Code full view keeps the AgentSam composer over Monaco and exposes the Codex-style workspace controls", async () => {
  const stage = await readFile(new URL("../workbench/side-stage.tsx", import.meta.url), "utf8");
  const files = await readFile(new URL("../workbench/files.tsx", import.meta.url), "utf8");
  const remoteFiles = await readFile(new URL("../workbench/remote-files-source.tsx", import.meta.url), "utf8");
  const editor = await readFile(new URL("../../../../../../packages/agentsam-ide/src/surface/WorkspaceEditor.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../../../../../../packages/agentsam-ide/src/surface/workspace-editor.css", import.meta.url), "utf8");

  assert.ok(stage.includes("workFocused && codeActive && codeSessionId && !showingCodeChat"));
  assert.ok(stage.includes('data-fullview-composer="true"'));
  assert.ok(stage.includes('<Composer targetId={codeSessionId} targetKind="chat" workMode codeMode'));
  assert.ok(stage.includes('label="Close Side Stage"'));
  assert.ok(stage.includes('label={workFocused ? "Exit fullscreen" : "Enter fullscreen"}'));
  const codeWorkspace = await readFile(new URL("../workbench/code-workspace.tsx", import.meta.url), "utf8");
  assert.ok(codeWorkspace.includes('aria-label="Code conversation navigation"'));
  assert.ok(codeWorkspace.includes('label="Previous code session"'));
  assert.ok(codeWorkspace.includes('label="New code session"'));
  assert.ok(files.includes("Terminal sessions"));
  assert.ok(files.includes("New terminal"));
  assert.ok(files.includes("Runtime &amp; host settings"));
  assert.match(files, /explorerSide = 'right'/);
  assert.ok(files.includes("explorerSide={explorerSide}"));
  assert.ok(remoteFiles.includes("explorerSide={explorerSide}"));
  assert.ok(editor.includes("asi-explorer-toggle"));
  assert.ok(editor.includes("Collapse file tree"));
  assert.ok(editor.includes("data-explorer-side={explorerSide}"));
  assert.ok(styles.includes('data-explorer-side="right"'));
});

test("phone navigation stays available when a desktop stage is remembered", async () => {
  const dock = await readFile(new URL("../../../agentsam/AgentSamLaunchDock.tsx", import.meta.url), "utf8");
  const phone = dock.slice(dock.indexOf("if (isMobile && !storeRoute)"), dock.indexOf("if (conversationRoute) return null"));
  assert.match(phone, /if \(open\) return null/);
  assert.doesNotMatch(phone, /if \([^)]*sideOpen[^)]*\) return null/);
  for (const id of ["home", "agentsam", "more"]) assert.ok(phone.includes("id:'" + id + "'"));
  const page = await readFile(new URL("../../../agentsam/AgentSamPage.tsx", import.meta.url), "utf8");
  const shell = await readFile(new URL("../../../agentsam/AgentSamShell.tsx", import.meta.url), "utf8");
  assert.match(page, /mobileStageVisible && isCompactPreviewKind\(activeStage\?\.kind\)/);
  assert.match(shell, /state\.sideOpen && !compactViewport && resolvedSideDock/);
  assert.match(shell, /<Dialog open=\{Boolean\(compactPreview\)\}/);
});
