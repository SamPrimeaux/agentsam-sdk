export type NativeIdentityProvider = "google" | "github" | "cloudflare" | "inneranimalmedia" | "openai";
export type ProviderReadiness = "configured" | "unavailable" | "unknown";
export type NativeProviderAvailability = Record<NativeIdentityProvider, ProviderReadiness>;

export function unknownNativeProviderAvailability(): NativeProviderAvailability {
  return { google: "unknown", github: "unknown", cloudflare: "unknown", inneranimalmedia: "unknown", openai: "unknown" };
}

/** Readiness is credential configuration, not provider health or a successful login.
 * Google Desktop uses its own public client id, not Google's web or CLI lane.
 * Older hosts and malformed/failed metadata stay unknown, rather than false.
 */
export function nativeProviderAvailability(config: unknown): NativeProviderAvailability {
  const availability = unknownNativeProviderAvailability();
  if (!config || typeof config !== "object") return availability;
  const value = config as Record<string, unknown>;
  if (value.ok !== true || value.schema !== "agentsam.public-config.v1" || value.app_id !== "local-studio") return availability;
  if (value.google_agent_desktop_client_id === null || (typeof value.google_agent_desktop_client_id === "string" && !value.google_agent_desktop_client_id.trim())) {
    availability.google = "unavailable";
  } else if (typeof value.google_agent_desktop_client_id === "string" && value.google_agent_desktop_client_id.trim()) {
    availability.google = "configured";
  }
  if (Array.isArray(value.native_oauth_providers)) {
    for (const provider of ["github", "cloudflare", "inneranimalmedia", "openai"] as const) {
      const rows = value.native_oauth_providers.filter((row) => row && typeof row === "object" && row.id === provider);
      if (rows.length === 1 && typeof rows[0].available === "boolean") {
        availability[provider] = rows[0].available ? "configured" : "unavailable";
      }
    }
  }
  return availability;
}
