/**
 * Identity of the AgentSam Remote Control integration, read from the app manifest
 * (integrations.mcp). This is the only place the plugin key and source client are resolved;
 * a fork or white-label install changes the manifest, not the code.
 */
import appManifest from '../../agentsam.app.json' with { type: 'json' };

const mcp = appManifest.integrations?.mcp || {};
const need = (value, name) => {
  const v = String(value ?? '').trim();
  if (!v) throw new Error(`app_manifest_integrations_mcp_${name}_required`);
  return v;
};

/** Registry plugin that owns the RC tools (agentsam_plugins.plugin_key). */
export const RC_PLUGIN_KEY = need(mcp.plugin_key, 'plugin_key');
/** Source client recorded on RC executions; the runtime host keys its RC target rules on it. */
export const RC_SOURCE_CLIENT = need(mcp.source_client, 'source_client');
