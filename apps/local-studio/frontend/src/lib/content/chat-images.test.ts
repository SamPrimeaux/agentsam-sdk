import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptsChatFile,
  CHAT_ATTACHMENT_ACCEPT,
  isChatImageFile,
  isTextChatFile,
  isVisionChatImage,
  maxChatFileBytes,
  MAX_CHAT_ATTACHMENTS_PER_MESSAGE,
  MAX_CHAT_IMAGES_PER_MESSAGE,
  MAX_CHAT_IMAGE_BYTES,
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
  ]) {
    assert.equal(acceptsChatFile(name, mime), true, name);
  }
});

test("file picker advertises the supported media, office and source-code families", () => {
  for (const type of ["image/*", ".avif", ".svg", "video/*", "audio/*", "application/pdf", ".docx", ".pptx", ".xlsx", ".ts", ".tsx", ".py", ".glb"]) {
    assert.ok(CHAT_ATTACHMENT_ACCEPT.includes(type), type);
  }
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

test("composer enforces 20 total attachments and 10 image attachments", () => {
  assert.equal(MAX_CHAT_ATTACHMENTS_PER_MESSAGE, 20);
  assert.equal(MAX_CHAT_IMAGES_PER_MESSAGE, 10);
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
