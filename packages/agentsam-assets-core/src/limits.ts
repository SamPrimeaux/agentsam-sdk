/**
 * Media intake limits: the one source every composer, route and SDK adapter reads.
 * Provider request caps are tighter than per-file caps, so images also carry a
 * total budget. Change a number here and every surface follows; the SDK parity
 * test fails if a copy elsewhere drifts.
 */
const MiB = 1024 * 1024;

export const MEDIA_LIMITS = Object.freeze({
  attachmentsPerMessage: 40,
  image: Object.freeze({
    perMessage: 20,
    bytesEach: 5 * MiB,
    bytesTotal: 24 * MiB,
    /** Base64 length of one maximum-size image (without the data: prefix). */
    base64MaxChars: Math.ceil((5 * MiB * 4) / 3) + 8,
    /** Same, including the data:<mime>;base64, prefix. */
    dataUrlMaxChars: Math.ceil((5 * MiB * 4) / 3) + 8 + 64,
  }),
  file: Object.freeze({ bytesEach: 20 * MiB }),
  video: Object.freeze({ bytesEach: 50 * MiB }),
  audio: Object.freeze({ bytesEach: 25 * MiB }),
});

export type ImageBudgetResult =
  | { ok: true }
  | { ok: false; code: "too_many_images" | "image_size_invalid" | "image_budget_exceeded" };

/** Validate decoded image byte sizes against the per-message count, per-image and total budgets. */
export function checkImageBudget(sizes: readonly number[]): ImageBudgetResult {
  const { perMessage, bytesEach, bytesTotal } = MEDIA_LIMITS.image;
  if (sizes.length > perMessage) return { ok: false, code: "too_many_images" };
  let total = 0;
  for (const size of sizes) {
    if (!Number.isFinite(size) || size < 1 || size > bytesEach) return { ok: false, code: "image_size_invalid" };
    total += size;
  }
  return total > bytesTotal ? { ok: false, code: "image_budget_exceeded" } : { ok: true };
}
