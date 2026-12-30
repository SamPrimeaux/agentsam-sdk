/** Select only credentials actually registered to the account. */
export function choosePasskeyMethod(
  keys: readonly { kind: "device" | "webauthn"; thumbprint: string | null }[],
  nativeThumbprint: string | null,
): "device" | "webauthn" | "none" | "unavailable" {
  if (!keys.length) return "none";
  if (nativeThumbprint && keys.some(key => key.kind === "device" && key.thumbprint === nativeThumbprint)) return "device";
  if (keys.some(key => key.kind === "webauthn")) return "webauthn";
  return "unavailable";
}

export function hostedSecuritySettingsUrl(config: { authority: string; service_origin: string | null }): string {
  if (config.authority !== "service" || !config.service_origin) throw new Error("No hosted identity service is configured.");
  const url = new URL(config.service_origin);
  if (url.protocol !== "https:" || url.username || url.password ||
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("The hosted identity service must use a public HTTPS address.");
  }
  return new URL("/admin/settings/general?view=security", url.origin).href;
}
