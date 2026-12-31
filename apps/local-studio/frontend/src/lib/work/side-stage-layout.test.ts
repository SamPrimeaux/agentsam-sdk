import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSideDock, resolveSideDock, reorderSideTabs, shouldRestoreSideStageOnStartup, sideStageBounds, clampSideStageWidth, sideDockAtPosition } from "./side-stage-layout.ts";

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

test("Side Stage bounds track its actual container and never advertise an impossible minimum", () => {
  const wide = sideStageBounds(1200, 420);
  assert.deepEqual(wide, { min: 420, max: 856 });
  assert.equal(clampSideStageWidth(768, wide), 768);
  const narrow = sideStageBounds(500, 420);
  assert.deepEqual(narrow, { min: 290, max: 290 });
  assert.equal(clampSideStageWidth(768, narrow), 290);
  assert.equal(clampSideStageWidth(768, wide), 768);
  assert.deepEqual(sideStageBounds(0, 260), { min: 0, max: 0 });
});

test("dock drop resolves relative to the visible stage, not the screen or navigation", () => {
  assert.equal(sideDockAtPosition(350, 300, 1000), "left");
  assert.equal(sideDockAtPosition(1050, 300, 1000), "right");
  assert.equal(sideDockAtPosition(800, 300, 1000), "right");
});
