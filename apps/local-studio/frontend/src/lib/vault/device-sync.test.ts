import assert from "node:assert/strict";
import test from "node:test";
import { canonicalProviderId, planProviderSync } from "./device-sync.ts";

const local = (
  overrides: Partial<{
    exists: boolean;
    last4: string | null;
    synced_secret_id: string | null;
    synced_last4: string | null;
  }> = {},
) => ({
  exists: false,
  last4: null,
  synced_secret_id: null,
  synced_last4: null,
  ...overrides,
});

test("provider aliases converge on canonical ids", () => {
  assert.equal(canonicalProviderId("google"), "gemini");
  assert.equal(canonicalProviderId("grok"), "xai");
  assert.equal(canonicalProviderId("openai"), "openai");
});

test("unmarked or differently marked credentials are conflicts even with equal suffixes", () => {
  assert.equal(planProviderSync(local(), {id:"a",last4:"1234"}), "pull");
  assert.equal(planProviderSync(local({exists:true,last4:"1234"}), {id:"a",last4:"1234"}), "conflict");
  assert.equal(planProviderSync(local({exists:true,last4:"1234",synced_secret_id:"b",synced_last4:"1234"}), {id:"a",last4:"1234"}), "conflict");
});
test("missing or ambiguous account rows never delete or overwrite a device credential", () => {
  assert.equal(planProviderSync(local({exists:true,last4:"1234",synced_secret_id:"a"}), null), "conflict");
  assert.equal(planProviderSync(local({exists:true,last4:"1234"}), null, {complete:false}), "conflict");
  assert.equal(planProviderSync(local(), null, {ambiguous:true}), "conflict");
  assert.equal(planProviderSync(local({exists:true,last4:"1234"}), null), "push");
});
test("only an unchanged, explicitly linked local key can follow an account rotation", () => {
  const linked = local({exists:true,last4:"1234",synced_secret_id:"a",synced_last4:"1234"});
  assert.equal(planProviderSync(linked, {id:"a",last4:"1234"}), "none");
  assert.equal(planProviderSync(linked, {id:"a",last4:"5678"}), "pull");
  assert.equal(planProviderSync({...linked,last4:"9999"}, {id:"a",last4:"5678"}), "conflict");
});
