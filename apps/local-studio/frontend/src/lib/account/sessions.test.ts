import assert from "node:assert/strict";
import test from "node:test";
import { accountSession } from "./sessions.ts";

test("sessions carry readable names and real dates from either stored format", () => {
  const row = { id: "s1", type: "browser", provider: null, current: true, device: "iPhone", browser: "Safari", device_name: null };
  assert.deepEqual(accountSession({ ...row, created_at: "2026-12-29 17:00:00", last_active_at: 1798565000, expires_at: "2027-01-28T17:00:00.000Z" }), {
    id: "s1", type: "browser", provider: "", current: true, device: "iPhone", browser: "Safari", deviceName: null,
    createdAt: Date.UTC(2026, 11, 29, 17) / 1000, lastActiveAt: 1798565000, expiresAt: Date.UTC(2027, 0, 28, 17) / 1000,
  });
  assert.equal(accountSession({ ...row, created_at: null, last_active_at: "not a date", expires_at: null }).lastActiveAt, null);
});
