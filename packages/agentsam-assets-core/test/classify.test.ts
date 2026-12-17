import { describe, expect, it } from "vitest";
import { MEDIA_LIMITS } from "../src/limits.js";
import { classifyMedia, isArchiveFile, isTextFile } from "../src/classify.js";

describe("classifyMedia", () => {
  it.each([
    ["shot.png", "image/png", "image", "send-image"],
    ["logo.svg", "", "image", "send-image"],
    ["anim.gif", "image/gif", "image", "stage-file"],
    ["walkthrough.mp4", "video/mp4", "video", "sample-frames"],
    ["call.m4a", "audio/mp4", "audio", "transcribe"],
    ["bundle.zip", "application/zip", "archive", "open-archive"],
    ["notes.md", "", "text", "read-text"],
    ["Dockerfile", "", "text", "read-text"],
    ["spec.pdf", "application/pdf", "document", "convert-document"],
    ["plan.xlsx", "", "document", "convert-document"],
    ["house.glb", "", "model3d", "stage-file"],
    ["mystery.bin", "application/octet-stream", "other", "stage-file"],
  ])("%s -> %s/%s", (name, mime, kind, action) => {
    expect(classifyMedia({ name, mime })).toMatchObject({ kind, action });
  });

  it("takes limits from MEDIA_LIMITS", () => {
    expect(classifyMedia({ name: "a.mp4" }).maxBytes).toBe(MEDIA_LIMITS.video.bytesEach);
    expect(classifyMedia({ name: "a.mp3" }).maxBytes).toBe(MEDIA_LIMITS.audio.bytesEach);
    expect(classifyMedia({ name: "a.png" }).maxBytes).toBe(MEDIA_LIMITS.image.bytesEach);
    expect(classifyMedia({ name: "a.pdf" }).maxBytes).toBe(MEDIA_LIMITS.file.bytesEach);
  });
  it("keeps svg readable as text while sending it as an image", () => {
    expect(isTextFile("logo.svg")).toBe(true);
    expect(classifyMedia({ name: "logo.svg" }).kind).toBe("image");
  });
  it("detects zip by name or mime", () => {
    expect(isArchiveFile("x.ZIP")).toBe(true);
    expect(isArchiveFile("x", "application/x-zip-compressed")).toBe(true);
    expect(isArchiveFile("x.tar")).toBe(false);
  });
});
