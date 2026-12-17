import { describe, expect, it } from "vitest";
import { MEDIA_LIMITS, checkImageBudget } from "../src/limits.js";

const MiB = 1024 * 1024;

describe("media limits", () => {
  it("allows 20 images within the total budget", () => {
    expect(checkImageBudget(Array.from({ length: 20 }, () => MiB))).toEqual({ ok: true });
  });
  it("rejects more than 20 images", () => {
    expect(checkImageBudget(Array.from({ length: 21 }, () => 1000))).toEqual({ ok: false, code: "too_many_images" });
  });
  it("rejects one oversized or empty image", () => {
    expect(checkImageBudget([MEDIA_LIMITS.image.bytesEach + 1])).toEqual({ ok: false, code: "image_size_invalid" });
    expect(checkImageBudget([0])).toEqual({ ok: false, code: "image_size_invalid" });
  });
  it("rejects when the total exceeds the request budget even if each image fits", () => {
    expect(checkImageBudget(Array.from({ length: 20 }, () => 2 * MiB))).toEqual({ ok: false, code: "image_budget_exceeded" });
  });
  it("sizes base64 caps from the per-image limit", () => {
    expect(MEDIA_LIMITS.image.base64MaxChars).toBeGreaterThan(Math.ceil((MEDIA_LIMITS.image.bytesEach * 4) / 3));
    expect(MEDIA_LIMITS.image.dataUrlMaxChars).toBeGreaterThan(MEDIA_LIMITS.image.base64MaxChars);
  });
});
