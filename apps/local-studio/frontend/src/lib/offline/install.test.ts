import assert from "node:assert/strict";
import test from "node:test";
import { offersMacDownload } from "./install.ts";

const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140";

test("offers the Mac app to Mac browsers only", () => {
  assert.equal(offersMacDownload({ userAgent: mac, maxTouchPoints: 0, native: false }), true);
  assert.equal(offersMacDownload({ userAgent: mac, maxTouchPoints: 0, native: true }), false);
  assert.equal(offersMacDownload({ userAgent: mac, maxTouchPoints: 5, native: false }), false);
  assert.equal(offersMacDownload({ userAgent: "Mozilla/5.0 (Windows NT 10.0)", native: false }), false);
});
