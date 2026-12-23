import { MEDIA_LIMITS } from "@inneranimalmedia/agentsam-assets-core";
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  acceptsChatFile,
  isChatImageFile,
  isTextChatFile,
  isVisionChatImage,
  maxChatFileBytes,
  MAX_CHAT_ATTACHMENTS_PER_MESSAGE,
  MAX_CHAT_IMAGES_PER_MESSAGE,
  MAX_CHAT_IMAGE_BYTES,
  stageProjectContextFiles,
  removeProjectContextFiles,
  readChatAttachment,
  resolveChatFileContext,
} from "./chat-images.ts";

test("composer accepts source code, office documents, slides, media and unknown project files", () => {
  for (const [name, mime] of [
    ["component.tsx", "text/typescript"],
    ["script.py", "text/x-python"],
    ["notebook.ipynb", "application/json"],
    ["deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["brief.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["table.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["walkthrough.mp4", "video/mp4"],
    ["voice.m4a", "audio/mp4"],
    ["model.glb", "model/gltf-binary"],
    ["unknown.project", "application/octet-stream"],
    ["building.rvt", ""],
    ["drawing.dwg", "application/octet-stream"],
    ["model.ifc", ""],
    ["Dockerfile", ""],
    ["README", ""],
    [".customrc", ""],
  ]) {
    assert.equal(acceptsChatFile(name, mime), true, name);
  }
});

test("general file pickers do not restrict selectable extensions or MIME types", () => {
  const composer = readFileSync(new URL("../../components/workbench/composer.tsx", import.meta.url), "utf8");
  const mini = readFileSync(new URL("../../../agentsam/AnnotationHelper.tsx", import.meta.url), "utf8");
  const generalPicker = composer.match(/<input\s+ref=\{fileRef\}[\s\S]*?\/>/)?.[0];
  const miniPicker = mini.match(/<input\s+type="file"\s+ref=\{fileInput\}[\s\S]*?\/>/)?.[0];
  assert.ok(generalPicker);
  assert.ok(miniPicker);
  assert.doesNotMatch(generalPicker, /\baccept\s*=/);
  assert.doesNotMatch(miniPicker, /\baccept\s*=/);
  assert.match(composer, /ref=\{cameraRef\}[^>]*accept="image\/\*"/);
  assert.match(composer, /ref=\{photosRef\}[^>]*accept="image\/\*"/);
  assert.match(composer, /onDrop=\{\(event\) => \{[\s\S]*?void onFiles\(files\)/);
});

test("source and configuration formats are passed as readable text context", () => {
  for (const name of [
    "component.tsx", "script.py", "service.rs", "schema.graphql", "notebook.ipynb",
    "styles.scss", "component.vue", "workflow.yaml", "change.diff", ".env", ".env.production", ".gitignore", ".dockerignore", "Dockerfile", "Makefile",
  ]) {
    assert.equal(isTextChatFile(name, ""), true, name);
  }
  assert.equal(isTextChatFile("deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"), false);
});

test("composer limits come from the shared media limits and allow 20 images", () => {
  assert.equal(MAX_CHAT_IMAGES_PER_MESSAGE, MEDIA_LIMITS.image.perMessage);
  assert.equal(MAX_CHAT_ATTACHMENTS_PER_MESSAGE, MEDIA_LIMITS.attachmentsPerMessage);
  assert.equal(MAX_CHAT_IMAGES_PER_MESSAGE, 20);
  assert.ok(MAX_CHAT_ATTACHMENTS_PER_MESSAGE >= MAX_CHAT_IMAGES_PER_MESSAGE);
});

test("PNG, JPEG and WebP are direct vision inputs; AVIF and SVG are normalized for vision", () => {
  assert.equal(isVisionChatImage({ name: "screen.png", type: "image/png", size: 1 }), true);
  assert.equal(isVisionChatImage({ name: "photo.jpg", type: "image/jpeg", size: MAX_CHAT_IMAGE_BYTES }), true);
  assert.equal(isVisionChatImage({ name: "hero.avif", type: "image/avif", size: 1 }), true);
  assert.equal(isVisionChatImage({ name: "mark.svg", type: "image/svg+xml", size: 1 }), true);
  assert.equal(isVisionChatImage({ name: "hero.avif", type: "application/octet-stream", size: 1 }), true);
  assert.equal(isVisionChatImage({ name: "mark.svg", type: "", size: 1 }), true);
  assert.equal(isVisionChatImage({ name: "animation.gif", type: "image/gif", size: 1 }), false);
  assert.equal(isVisionChatImage({ name: "large.svg", type: "image/svg+xml", size: MAX_CHAT_IMAGE_BYTES + 1 }), false);
  assert.equal(isChatImageFile({ name: "photo.heic", type: "" }), true);
});

test("video and audio receive larger but bounded file sizes than documents", () => {
  assert.equal(maxChatFileBytes({ name: "clip.mp4", type: "video/mp4" }), 50 * 1024 * 1024);
  assert.equal(maxChatFileBytes({ name: "voice.m4a", type: "audio/mp4" }), 25 * 1024 * 1024);
  assert.equal(maxChatFileBytes({ name: "deck.pptx", type: "application/zip" }), 20 * 1024 * 1024);
});


test("project context files are uploaded and detached through the account-scoped remote API", async () => {
  const originalFetch = globalThis.fetch;
  const remoteFile = {
    id: "ast_remote_brief",
    accountId: "acct_remote",
    name: "brief.md",
    mimeType: "text/markdown",
    size: 5,
    kind: "file",
    source: { type: "remote", attachmentId: "ast_remote_brief" },
    lifetime: "project",
  };
  let capturedUrl = "";
  let capturedMethod = "";
  let capturedAccount = "";
  let capturedForm = new FormData();
  try {
    globalThis.fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedMethod = String(init?.method || "");
      capturedAccount = (init?.headers as Record<string, string>)["x-agentsam-account"];
      capturedForm = init?.body as FormData;
      return new Response(JSON.stringify({ ok: true, files: [remoteFile] }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    };
    const selected = new File(["hello"], "brief.md", { type: "text/markdown" });
    const uploaded = await stageProjectContextFiles("proj_remote", [selected], "acct_remote");
    assert.deepEqual(uploaded, [remoteFile]);
    assert.equal(capturedUrl, "/api/work/projects/proj_remote/context-files");
    assert.equal(capturedMethod, "POST");
    assert.equal(capturedAccount, "acct_remote");
    assert.equal((capturedForm.get("files") as File).name, "brief.md");

    globalThis.fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedMethod = String(init?.method || "");
      capturedAccount = (init?.headers as Record<string, string>)["x-agentsam-account"];
      return new Response(JSON.stringify({ ok: true, detached: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    await removeProjectContextFiles("proj_remote", uploaded, "acct_remote");
    assert.equal(capturedUrl, "/api/work/projects/proj_remote/context-files/ast_remote_brief");
    assert.equal(capturedMethod, "DELETE");
    assert.equal(capturedAccount, "acct_remote");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("remote project attachments are read from the authenticated D1/R2 file endpoint", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedAccount = "";
  try {
    globalThis.fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedAccount = (init?.headers as Record<string, string>)["x-agentsam-account"];
      return new Response(new Blob(["remote"], { type: "text/markdown" }), { status: 200 });
    };
    const blob = await readChatAttachment({
      id: "ast_remote_brief",
      name: "brief.md",
      mimeType: "text/markdown",
      size: 6,
      kind: "file",
      source: { type: "remote", attachmentId: "ast_remote_brief", accountId: "acct_remote" },
      lifetime: "conversation",
    }, "");
    assert.equal(await blob.text(), "remote");
    assert.equal(capturedUrl, "/api/work/attachments/ast_remote_brief/file");
    assert.equal(capturedAccount, "acct_remote");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("non-vision Workers AI context converts remote image attachments through AGENTSAM_WAI Markdown Conversion", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedAccount = "";
  let capturedIds: string[] = [];
  try {
    globalThis.fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedAccount = new Headers(init?.headers).get("x-agentsam-account") || "";
      capturedIds = JSON.parse(String(init?.body || "{}")).attachment_ids || [];
      return new Response(JSON.stringify({ ok: true, results: [{
        format: "markdown", name: "diagram.png", tokens: 34,
        data: "A technical diagram showing a three-stage pipeline.",
      }] }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const image = {
      id: "ast_diagram",
      name: "diagram.png",
      mimeType: "image/png",
      size: 1024,
      kind: "image" as const,
      source: { type: "remote" as const, attachmentId: "ast_diagram", accountId: "acct_image" },
      lifetime: "conversation" as const,
    };
    const context = await resolveChatFileContext([image], "", { convertImages: true });
    assert.match(context, /Attached image description: diagram.png/);
    assert.match(context, /three-stage pipeline/);
    assert.equal(capturedUrl, "/api/work/markdown/convert");
    assert.equal(capturedAccount, "acct_image");
    assert.deepEqual(capturedIds, ["ast_diagram"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
