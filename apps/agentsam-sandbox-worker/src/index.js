/**
 * AgentSam sandbox Worker: per-account Cloudflare Sandbox (Durable Object
 * + Container) behind a signed account assertion. Local Studio binds this
 * Worker as SANDBOX and is the only intended caller; the workers.dev route
 * stays off so the assertion is the only way in.
 */
import { createSandboxHandler } from './handler.js';

export { AgentSamSandbox } from './sandbox.js';

const handle = createSandboxHandler({
  secret: (env) => env.AGENTSAM_SANDBOX_BRIDGE_SECRET,
  getStub: (env, sandboxId) => env.SANDBOX.getByName(sandboxId),
});

export default {
  fetch(request, env) {
    return handle(request, env);
  },
};
