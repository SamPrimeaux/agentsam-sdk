export { BrowserRelay } from './browser-relay.js';
import { Container, getContainer } from '@cloudflare/containers';
import { runtimeInstanceKey } from './identity.js';
import { goWorkerClassification, goWorkerGuard } from './guard.js';

/**
 * Edge adapter: route AgentSam Go runtime traffic to the native Linux container.
 * Deployment identity comes from Cloudflare's version_metadata binding
 * (version id, tag, timestamp) — no ad-hoc build vars. The deploy command
 * sets the version tag to the source identity (e.g. git:<sha>). The
 * container binary reports its own embedded package/version/built_at.
 */
export class AgentSamGoRuntime extends Container {
  defaultPort = 8080;
  sleepAfter = '10m';
  envVars = {
    AGENTSAM_TARGET: 'cloudflare',
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const version = env.CF_VERSION_METADATA || {};
    const source = String(version.tag || '');
    const instanceKey = runtimeInstanceKey(version.id || source);

    if (url.pathname === '/' || url.pathname === '/edge/health') {
      return Response.json({
        ok: true,
        service: 'agentsam-go-worker',
        edge: 'worker',
        runtime: 'go/native-container',
        source: source || null,
        version_id: version.id || null,
        version_timestamp: version.timestamp || null,
        container_instance: instanceKey,
        ...goWorkerClassification(env),
      });
    }

    const denied = goWorkerGuard(request, env);
    if (denied) return denied;

    const container = getContainer(env.GO_RUNTIME, instanceKey);
    return container.fetch(request);
  },
};
