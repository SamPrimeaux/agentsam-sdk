import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSideDock, resolveSideDock, reorderSideTabs, shouldRestoreSideStageOnStartup, resolveSideStageBounds, resolveRestoredSideTabId, selectSideTabAfterClose } from "./side-stage-layout.ts";

test("normalizes persisted Side Stage docking without changing the Chat/Work default", () => {
  assert.equal(normalizeSideDock("left"), "left");
  assert.equal(normalizeSideDock("right"), "right");
  assert.equal(normalizeSideDock("auto"), "auto");
  assert.equal(normalizeSideDock("unexpected"), "auto");
  assert.equal(normalizeSideDock(null), "auto");
});

test("opens the Side Stage on the right by default while preserving explicit user placement", () => {
  assert.equal(resolveSideDock("auto"), "right");
  assert.equal(resolveSideDock("right"), "right");
  assert.equal(resolveSideDock("left"), "left");
});

test("reorders stable Side Stage tab identities in either direction", () => {
  const tabs = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  assert.deepEqual(reorderSideTabs(tabs, "a", "c"), [{ id: "b" }, { id: "c" }, { id: "a" }, { id: "d" }]);
  assert.deepEqual(reorderSideTabs(tabs, "d", "b"), [{ id: "a" }, { id: "d" }, { id: "b" }, { id: "c" }]);
  assert.equal(reorderSideTabs(tabs, "missing", "b"), tabs);
  assert.equal(reorderSideTabs(tabs, "a", "a"), tabs);
});


test("does not boot the Creative Workspace just because its tab was open before refresh", () => {
  const tabs = [
    { id: "files", kind: "files" },
    { id: "canvas", kind: "design" },
  ];
  assert.equal(shouldRestoreSideStageOnStartup(true, tabs, "canvas"), false);
  assert.equal(shouldRestoreSideStageOnStartup(true, tabs, "files"), true);
  assert.equal(shouldRestoreSideStageOnStartup(false, tabs, "files"), false);
  assert.equal(shouldRestoreSideStageOnStartup(true, [], null), true);
});

test("settings keep usable primary content while the companion remains open", () => {
  const wide = resolveSideStageBounds(1200, 260, 650);
  assert.deepEqual(wide, { min: 260, max: 538 });
  assert.equal(1200 - 12 - wide.max, 650);
  const narrow = resolveSideStageBounds(840, 420, 650);
  assert.deepEqual(narrow, { min: 348, max: 348 });
  assert.equal(840 - 12 - narrow.max, 480);
});

test("shared Side Stage bounds fit the measured host, including narrow embedded hosts", () => {
  for (const width of [400, 640, 760, 900, 1600, 2560]) {
    const bounds = resolveSideStageBounds(width, 420);
    assert.ok(bounds.min >= 0 && bounds.max >= bounds.min);
    assert.ok(bounds.max + 12 <= width);
    assert.ok(width - 12 - bounds.max >= Math.min(332, width - 12));
  }
});

test("restoration repairs missing tab selection while preserving route-owned Code chat", () => {
  const tabs = [{ id: "files", kind: "files" }, { id: "canvas", kind: "design" }];
  assert.equal(resolveRestoredSideTabId(tabs, "removed"), "files");
  assert.equal(resolveRestoredSideTabId(tabs, "canvas"), "canvas");
  assert.equal(resolveRestoredSideTabId([], "removed"), null);
  const synthetic = "primary-code-chat:session";
  assert.equal(resolveRestoredSideTabId(tabs, synthetic, synthetic), synthetic);
  assert.equal(resolveRestoredSideTabId(tabs, synthetic, "primary-code-chat:another"), "files");
  assert.equal(shouldRestoreSideStageOnStartup(true, [tabs[1]], synthetic, synthetic), true);
});

test("close preserves selection for other tabs and selects adjacent survivors", () => {
  const tabs = [{ id: "files" }, { id: "database" }, { id: "companion" }];
  assert.equal(selectSideTabAfterClose(tabs, "files", "database"), "files");
  assert.equal(selectSideTabAfterClose(tabs, "database", "database"), "companion");
  assert.equal(selectSideTabAfterClose(tabs, "companion", "companion"), "database");
  assert.equal(selectSideTabAfterClose([tabs[0]], "files", "files"), null);
  assert.equal(selectSideTabAfterClose(tabs, "primary-code-chat:session", "database"), "primary-code-chat:session");
});
