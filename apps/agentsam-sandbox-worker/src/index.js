/**
 * AgentSam sandbox Worker: per-account Cloudflare Sandbox (Durable Object
 * + Container). Local Studio binds this Worker as SANDBOX and is the only
 * intended caller; the workers.dev route stays off, so the private
 * service binding is the only way in and no shared secret is needed.
 */
import { createSandboxHandler } from './handler.js';

export { AgentSamSandbox } from './sandbox.js';

const handle = createSandboxHandler({
  getStub: (env, sandboxId) => env.SANDBOX.getByName(sandboxId),
});

export default {
  fetch(request, env) {
    return handle(request, env);
  },
};
