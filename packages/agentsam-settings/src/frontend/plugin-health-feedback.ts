import type { SettingsHost } from "../contracts/index";

type CheckResult = Awaited<ReturnType<NonNullable<SettingsHost["checkPluginHealth"]>>> & {
  discoveryVerified?: boolean;
  executionVerified?: boolean;
};
export type PluginHealthFeedback = { message: string; tone: "neutral" | "success" | "warning" | "error" };

/** Present only evidence the health endpoint actually returned. Successful
 * discovery is not proof that executable operations function. */
export function pluginHealthFeedback(result: CheckResult): PluginHealthFeedback {
  const discovered = result.toolCount == null ? "tool count unavailable" : String(result.toolCount) + " tools";
  if (result.status === "healthy") return { message: "Healthy · " + discovered, tone: "success" };
  if (result.status === "degraded" && result.expectedToolCount != null) {
    const missing = result.missingTools?.length ? " Missing tools: " + result.missingTools.join(", ") + "." : "";
    const scopes = result.missingScopes?.length ? " Missing scopes: " + result.missingScopes.join(", ") + "." : "";
    const issue = !missing && !scopes && result.errorCode ? " · " + result.errorCode : "";
    return { message: "Partial · " + (result.toolCount ?? "unknown") + "/" + result.expectedToolCount + " tools." + missing + scopes + issue, tone: "warning" };
  }
  if (result.discoveryVerified === true && result.executionVerified !== true && result.status === "unknown") {
    return { message: "Connection verified · " + (result.toolCount == null ? "tool count unavailable" : discovered + " discovered") + ". Execution not yet verified.", tone: "neutral" };
  }
  const issue = result.errorCode ? " · " + result.errorCode : "";
  if (result.status === "unknown") return { message: "Connection not verified" + issue + ". Retry the connection check.", tone: "warning" };
  return { message: "Check failed: " + result.status + issue + ". Review the connection and retry.", tone: "error" };
}
