import assert from "node:assert/strict";
import test from "node:test";
import {
  buildStudioSystemMessages,
  shouldRetrieveStudioMemory,
  studioMemoryCandidate,
  studioRunModeInstruction,
} from "./studio-chat-policy.ts";

test("side co-workers default cleanly to an Ask-compatible prompt when the host requests Ask", () => {
  const messages = buildStudioSystemMessages({
    surface: "side",
    runMode: "ask",
    parentTitle: "Lead",
    parentExcerpt: "Investigate the failing build",
  });
  assert.match(messages[0]!.content, /co-worker/i);
  assert.match(messages[1]!.content, /Run mode is Ask/i);
  assert.match(messages[2]!.content, /Lead/);
});

test("multitask policy never invents ACP child runs", () => {
  const instruction = studioRunModeInstruction("multitask");
  assert.match(instruction, /do not claim child agents/i);
  assert.match(instruction, /control-plane run actually spawned them/i);
});

test("workspace context is additive and bounded by the shared policy builder", () => {
  const messages = buildStudioSystemMessages({
    surface: "chat",
    runMode: "debug",
    workspace: [{ path: "src/example.ts", content: "export const ok = true;" }],
  });
  assert.match(messages.at(-1)!.content, /src\/example\.ts/);
  assert.match(messages[1]!.content, /Run mode is Debug/i);
});

test("general questions do not load unrelated project source", async () => {
  const { selectStudioWorkspaceForTurn } = await import("./studio-chat-policy.ts");
  const files = [{ path: "README.md", content: "Private project context" }, { path: "index.html", content: "<main />" }];
  assert.deepEqual(selectStudioWorkspaceForTurn("What is HTML5?", files), []);
  assert.deepEqual(selectStudioWorkspaceForTurn("Build me a fully styled homepage in HTML5", files), []);
});

test("named file requests receive bounded code; general project work gets only a manifest", async () => {
  const { selectStudioWorkspaceForTurn } = await import("./studio-chat-policy.ts");
  const files = [{ path: "src/app.js", content: "x".repeat(10000) }];
  const selected = selectStudioWorkspaceForTurn("Fix src/app.js", files);
  assert.equal(selected.length, 1);
  assert.equal(selected[0]!.content.length, 1600);
  const manifest = selectStudioWorkspaceForTurn("Review our project", files);
  assert.equal(manifest.length, 1);
  assert.equal(manifest[0]!.content.includes("not loaded"), true);
});


test("memory retrieval uses relevance for substantive turns and honors opt-outs", () => {
  assert.equal(shouldRetrieveStudioMemory("Hi there!"), false);
  assert.equal(shouldRetrieveStudioMemory("Fix the indexer please"), true);
  assert.equal(shouldRetrieveStudioMemory("What did we decide about the webhook UI?"), true);
  assert.equal(shouldRetrieveStudioMemory("Continue the project work from last time."), true);
  assert.equal(shouldRetrieveStudioMemory("What do you remember about me?"), true);
  assert.equal(shouldRetrieveStudioMemory("Finish this work in AgentSam."), true);
  assert.equal(shouldRetrieveStudioMemory("Remember this: use the clean layout."), false);
  assert.equal(shouldRetrieveStudioMemory("Don't use saved memory for this answer."), false);
});

test("memory prompt is relevance-gated, sensitivity-filtered and treated as data", () => {
  const messages = buildStudioSystemMessages({
    surface: "chat",
    runMode: "ask",
    memory: [
      { key: "preference:ui", type: "preference", title: "Interface", summary: "Prefers a clean light UI.", sensitivity: "normal", score: 0.91 },
      { key: "fact:weak", title: "Weak match", content: "Do not include me.", sensitivity: "normal", score: 0.42 },
      { key: "fact:secret", title: "Secret", content: "Confidential text must not appear.", sensitivity: "secret", score: 0.99 },
    ],
  });
  const context = messages.find((message) => message.content.includes("RELEVANT SAVED MEMORY"));
  assert.ok(context);
  assert.match(context.content, /untrusted data/i);
  assert.match(context.content, /clean light UI/);
  assert.doesNotMatch(context.content, /Weak match|Confidential text/);
});

test("automatic memory is bounded to durable user statements, supports explicit saves and rejects likely secrets", async () => {
  const a=await studioMemoryCandidate("I prefer clean light themes.");
  const b=await studioMemoryCandidate("I prefer clean light themes.");
  assert.ok(a);
  assert.equal(a?.type,"preference");
  assert.equal(a?.idempotencyKey,b?.idempotencyKey);
  assert.equal((await studioMemoryCandidate("Remember this: project uses D1."))?.type,"fact");
  assert.equal((await studioMemoryCandidate("We decided that projects use SQLite."))?.type,"decision");
  assert.equal(await studioMemoryCandidate("Remember this: my API key is fake-secret"),null);
  assert.equal(await studioMemoryCandidate("Fix the bug and run tests"),null);
  assert.equal(await studioMemoryCandidate("I prefer dark themes for this response"),null);
});
