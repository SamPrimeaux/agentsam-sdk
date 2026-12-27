import assert from "node:assert/strict";
import test from "node:test";
import { mediaConnectUrl, toLibraryError, canDeleteMediaAsset, canEditMediaMetadata } from "./media-utils.ts";

test("expired Studio login is not treated as a Cloudflare OAuth grant failure", () => {
  const result = toLibraryError(401, { error: "authentication_required" });
  assert.equal(result.kind, "session");
  assert.match(result.message, /Studio session/);
  assert.equal(toLibraryError(401, {}).kind, "session");
});

test("only explicit Cloudflare OAuth errors request reconnect", () => {
  const result = toLibraryError(401, { error: "cloudflare_reconnect_required",
    connect_url: "/admin/settings/integrations" });
  assert.equal(result.kind, "reconnect");
  assert.equal(result.connectUrl, "/admin/settings/integrations");
  assert.equal(toLibraryError(409, { error: "cloudflare_account_selection_required" }).kind, "account");
  assert.equal(toLibraryError(403, { error: "cloudflare_permission_denied" }).kind, "reconnect");
  assert.equal(toLibraryError(502, { error: "cloudflare_network_error" }).kind, "generic");
});

test("reconnect callback remains within app and preserves the media destination", () => {
  const result = mediaConnectUrl(
    "https://agentsam.inneranimalmedia.com/admin/settings/integrations",
    "/media/images?source=r2",
  );
  const parsed = new URL(result, "https://agentsam.inneranimalmedia.com");
  assert.equal(parsed.pathname, "/admin/settings/integrations");
  assert.equal(parsed.searchParams.get("return_to"), "/media/images?source=r2");
  assert.ok(parsed.searchParams.get("capabilities")?.includes("cloudflare.images"));
});


test("Google Drive errors do not supply a Cloudflare authorization link", () => {
  const error = toLibraryError(403, { error: "google_drive_scope_missing" });
  assert.equal(error.kind, "reconnect");
  assert.equal(error.connectUrl, undefined);
});

test("asset menu only exposes provider-backed mutations", () => {
  for (const source of ["cf_images", "r2", "stream", "local", "drive", "intake"]) {
    const asset = { id: source + "_asset", filename: "test.png", source };
    assert.equal(canEditMediaMetadata(asset), source === "cf_images");
    assert.equal(canDeleteMediaAsset(asset), ["cf_images", "r2", "stream"].includes(source));
  }
  assert.equal(canDeleteMediaAsset({ id: "test", filename: "file.png", source: "local" }), false);
});

test("Drive application API configuration and storage outages do not trigger account reconnect", () => {
  for (const error of ["google_drive_api_disabled","google_drive_connection_status_unavailable","google_drive_permission_denied","google_drive_connection_disabled"]) {
    const state=toLibraryError(403,{error});
    assert.equal(state.kind,"generic");
    assert.equal(state.connectUrl,undefined);
  }
});
