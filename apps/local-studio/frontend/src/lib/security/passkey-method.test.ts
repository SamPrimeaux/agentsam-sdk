import test from "node:test";
import assert from "node:assert/strict";
import { choosePasskeyMethod, hostedSecuritySettingsUrl } from "./passkey-method.ts";

const native = { kind: "device" as const, thumbprint: "this-mac" };
const web = { kind: "webauthn" as const, thumbprint: null };

test("a registered native key wins, but another Mac cannot block a saved passkey", () => {
  assert.equal(choosePasskeyMethod([native, web], "this-mac"), "device");
  assert.equal(choosePasskeyMethod([native, web], "another-mac"), "webauthn");
  assert.equal(choosePasskeyMethod([web], null), "webauthn");
});
test("missing credentials fail closed rather than treating an unknown native key as registered", () => {
  assert.equal(choosePasskeyMethod([native], "wrong-key"), "unavailable");
  assert.equal(choosePasskeyMethod([native], null), "unavailable");
  assert.equal(choosePasskeyMethod([], null), "none");
});
test("the browser recovery route follows the configured HTTPS identity service", () => {
  assert.equal(hostedSecuritySettingsUrl({ authority: "service", service_origin: "https://studio.example" }), "https://studio.example/admin/settings/general?view=security");
  for (const service_origin of [null, "http://studio.example", "https://localhost", "https://user:password@studio.example"]) {
    assert.throws(() => hostedSecuritySettingsUrl({ authority: "service", service_origin }));
  }
  assert.throws(() => hostedSecuritySettingsUrl({ authority: "standalone", service_origin: "https://studio.example" }));
});
