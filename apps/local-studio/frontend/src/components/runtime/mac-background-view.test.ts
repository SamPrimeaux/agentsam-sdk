import test from "node:test";
import assert from "node:assert/strict";
import { applePlatformRows, helperServiceView, permissionStateLabel } from "./mac-background-view.ts";

test("permission states use plain words and never claim more than the OS said", () => {
  assert.equal(permissionStateLabel("granted"), "Allowed");
  assert.equal(permissionStateLabel("not_granted"), "Needs your attention");
  assert.equal(permissionStateLabel("unknown"), "Check in System Settings");
  assert.equal(permissionStateLabel("unsupported"), "macOS only");
});

test("each helper service state offers exactly the action that fits it", () => {
  const base = { available: true, signingIdentity: "developer_id" as const };
  assert.equal(helperServiceView({ ...base, serviceStatus: "not_registered" }).action, "register");
  assert.equal(helperServiceView({ ...base, serviceStatus: "enabled" }).action, "unregister");
  assert.equal(helperServiceView({ ...base, serviceStatus: "requires_approval" }).action, "open_login_items");
  assert.equal(helperServiceView({ ...base, serviceStatus: "unavailable" }).action, null);
});

test("a missing LaunchAgent plist is named as the cause, with no developer paths", () => {
  const view = helperServiceView({ available: true, serviceStatus: "not_found", launchAgentStaged: false });
  assert.match(view.summary, /missing the helper's background-service file/);
  assert.doesNotMatch(view.summary, /Contents|\.plist|\//);
  assert.equal(view.action, null);
});

test("an unreachable helper reports why, in words", () => {
  assert.match(helperServiceView({ available: false, reason: "rc_helper_not_bundled" }).summary, /does not include/);
  assert.match(helperServiceView({ available: false, reason: "rc_helper_odd_failure" }).summary, /odd failure/);
  assert.match(helperServiceView(null).summary, /Checking/);
});

test("ad-hoc signing is called out once, in plain words", () => {
  const view = helperServiceView({ available: true, signingIdentity: "ad_hoc", serviceStatus: "enabled" });
  assert.match(view.note ?? "", /approve it again/);
  assert.equal(helperServiceView({ available: true, signingIdentity: "developer_id", serviceStatus: "enabled" }).note, null);
});

test("platform diagnostics keep helper permission and hardware readiness distinct", () => {
  assert.deepEqual(applePlatformRows({ available: true }), []);
  assert.deepEqual(applePlatformRows({ available: true, platformStatus: { metal: "available" } }), []);
  const rows = applePlatformRows({ available: true, platformStatus: {
    permissionScope: "rc_helper_process", screenCapturePreflight: "not_granted",
    metal: "available", widgetExtension: "not_verified",
  }});
  assert.equal(rows.find(row => row.id === "screenCapturePreflight")?.label, "Not allowed for helper");
  assert.equal(rows.find(row => row.id === "metal")?.label, "Available");
  assert.equal(rows.find(row => row.id === "widgetExtension")?.label, "Not verified");
  assert.equal(rows.find(row => row.id === "accessibilityPreflight")?.label, "Not verified");
  assert.doesNotMatch(helperServiceView({ available: true, serviceStatus: "enabled" }).summary, /Running/);
});
