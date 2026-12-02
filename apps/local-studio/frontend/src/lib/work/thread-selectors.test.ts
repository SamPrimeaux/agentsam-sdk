import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { useShallow } from "zustand/react/shallow";
import type { Artifact, Chat } from "@inneranimalmedia/agentsam-local-shared";
import {
  EMPTY_PROJECT_FILES,
  selectProjectFiles,
  selectProjectTrails,
  type ProjectFilesState,
  type ProjectTrailsState,
} from "./thread-selectors.ts";

const artifact: Artifact = {
  id: "artifact-1",
  path: "README.md",
  language: "markdown",
  content: "# Project",
  updatedAt: 1,
  kind: "code",
  origin: "editor",
};

test("project-file selector returns a stable empty array for every missing-project case", () => {
  const noProject: ProjectFilesState = { activeProjectId: "", projects: [] };
  assert.strictEqual(selectProjectFiles(noProject), EMPTY_PROJECT_FILES);
  assert.strictEqual(selectProjectFiles(noProject), EMPTY_PROJECT_FILES);
  assert.strictEqual(selectProjectFiles(noProject, "missing-project"), EMPTY_PROJECT_FILES);
  assert.strictEqual(
    selectProjectFiles({ activeProjectId: "empty-project", projects: [{ id: "empty-project" }] }),
    EMPTY_PROJECT_FILES,
  );
  assert.strictEqual(selectProjectFiles(noProject, null), EMPTY_PROJECT_FILES);
});

test("project-file selector preserves the actual project's file-array reference", () => {
  const files = [artifact];
  const state: ProjectFilesState = {
    activeProjectId: "project-1",
    projects: [{ id: "project-1", files }],
  };

  assert.strictEqual(selectProjectFiles(state), files);
  assert.strictEqual(selectProjectFiles(state, "project-1"), files);
  assert.strictEqual(selectProjectFiles(state, null), EMPTY_PROJECT_FILES);
});

test("project-trail selector is stabilized by Zustand useShallow across repeated snapshots", () => {
  const firstChat = { id: "chat-1", projectId: "project-1" } as unknown as Chat;
  const secondChat = { id: "chat-2", projectId: "project-2" } as unknown as Chat;
  const state: ProjectTrailsState = {
    activeProjectId: "project-1",
    chats: [firstChat, secondChat],
  };

  assert.notStrictEqual(selectProjectTrails(state), selectProjectTrails(state));

  function Probe() {
    const stableSelector = useShallow(selectProjectTrails);
    const first = stableSelector(state);
    const repeated = stableSelector(state);
    const equivalentSnapshot = stableSelector({ ...state, chats: [...state.chats] });
    const changedProject = stableSelector({ ...state, activeProjectId: "project-2" });

    assert.strictEqual(repeated, first);
    assert.strictEqual(equivalentSnapshot, first);
    assert.notStrictEqual(changedProject, first);
    assert.deepEqual(changedProject, [secondChat]);
    return createElement("span", null, String(changedProject.length));
  }

  assert.equal(renderToString(createElement(Probe)), "<span>1</span>");
});
