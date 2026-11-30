import test from "node:test";
import assert from "node:assert/strict";
import type { Project } from "@inneranimalmedia/agentsam-local-shared";
import {
  isAuthorizedHostProject,
  isLegacyTutorialProject,
  pickRestoredProjectId,
  projectNeedsConnection,
  LEGACY_STARTER_PROJECT_ID,
} from "./workspace-restore.ts";

function project(partial: Partial<Project> & Pick<Project, "id" | "name">): Project {
  return {
    description: "",
    createdAt: 1,
    updatedAt: 1,
    files: [],
    dirs: [],
    git: { initialized: false, branch: "main", remotes: [], commits: [], staged: [], snapshots: {} },
    deploy: {
      githubOwner: "",
      githubRepo: "",
      githubBranch: "main",
      cloudflareAccountId: "",
      cloudflareProject: "",
    },
    cwd: "/",
    kind: "scratch",
    workspaceRoot: null,
    runtimeBaseUrl: null,
    workspaceId: null,
    runtimeCapability: null,
    ...partial,
  };
}

test("legacy starter and sample tutorial records are recognized only for cleanup", () => {
  const starter = project({
    id: LEGACY_STARTER_PROJECT_ID,
    name: "Studio",
    description: "InnerAnimalMedia workspace · Scratch",
    files: [{ id: "1", path: "README.md", language: "markdown", content: "#", updatedAt: 1, kind: "code", origin: "seed" }],
  });
  const sample = project({
    id: "sample-project",
    name: "Sample tutorial",
    description: "Sample tutorial · opt-in starter files",
    files: [{ id: "2", path: "README.md", language: "markdown", content: "#", updatedAt: 1, kind: "code", origin: "seed" }],
  });
  assert.equal(isLegacyTutorialProject(starter), true);
  assert.equal(isLegacyTutorialProject(sample), true);
  assert.equal(isAuthorizedHostProject(starter), false);
  assert.equal(projectNeedsConnection(starter), true);
  assert.equal(pickRestoredProjectId([sample], sample.id), "");
});

test("filesystem with an authorized root is the real workspace", () => {
  const host = project({
    id: "fs-1",
    name: "agentsam-sdk",
    kind: "filesystem",
    workspaceRoot: "/tmp/agentsam-sdk",
    runtimeBaseUrl: "http://127.0.0.1:3099",
    runtimeCapability: "cap",
  });
  assert.equal(isLegacyTutorialProject(host), false);
  assert.equal(isAuthorizedHostProject(host), true);
  assert.equal(projectNeedsConnection(host), false);
});

test("restore keeps the last real project but never restores a retired tutorial", () => {
  const sample = project({
    id: "sample-project",
    name: "Sample tutorial",
    description: "Sample tutorial · opt-in starter files",
  });
  const host = project({
    id: "fs-1",
    name: "sdk",
    kind: "filesystem",
    workspaceRoot: "/tmp/sdk",
    runtimeBaseUrl: "http://127.0.0.1:3099",
  });
  assert.equal(pickRestoredProjectId([sample, host], "fs-1"), "fs-1");
  assert.equal(pickRestoredProjectId([sample, host], sample.id), "fs-1");
  assert.equal(pickRestoredProjectId([sample], sample.id), "");
  assert.equal(pickRestoredProjectId([], null), "");
});

test("scratch project records cannot mount as file workspaces", () => {
  const scratch = project({
    id: "empty",
    name: "Untitled",
    description: "Project · no filesystem attached",
    files: [{ id: "1", path: "notes.md", language: "markdown", content: "notes", updatedAt: 1, kind: "code", origin: "editor" }],
  });
  assert.equal(isLegacyTutorialProject(scratch), false);
  assert.equal(projectNeedsConnection(scratch), true);
});
