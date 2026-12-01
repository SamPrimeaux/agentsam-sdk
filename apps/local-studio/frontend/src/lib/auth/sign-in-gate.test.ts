import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveSignInGateState } from "./sign-in-gate.ts";

describe("resolveSignInGateState", () => {
  it("is pending while the session check is in flight, user or not", () => {
    assert.equal(
      resolveSignInGateState({ isPending: true, hasUser: false }),
      "pending",
    );
    assert.equal(
      resolveSignInGateState({ isPending: true, hasUser: true }),
      "pending",
    );
  });

  it("is signed_in once a user is present", () => {
    assert.equal(
      resolveSignInGateState({ isPending: false, hasUser: true }),
      "signed_in",
    );
  });

  it("is signed_out only after the check resolved with no user", () => {
    assert.equal(
      resolveSignInGateState({ isPending: false, hasUser: false }),
      "signed_out",
    );
  });
});


describe("Online Store authentication handoff", () => {
  it("waits for identity resolution and sends signed-out users through AgentSam sign-in", () => {
    const route = readFileSync(
      new URL("../../routes/(apps)/admin/store.tsx", import.meta.url),
      "utf8",
    );
    assert.match(route, /useCurrentUserState/);
    assert.match(route, /RedirectToSignIn/);
    assert.ok(route.indexOf("if (isPending)") < route.indexOf("if (!user)"));
    assert.ok(route.indexOf("if (!user)") < route.indexOf("<OnlineStorePage"));
  });
});
