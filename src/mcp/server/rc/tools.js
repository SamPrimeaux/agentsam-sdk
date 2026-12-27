// Host integration: SDK owns account authorization, policy and runtime timing.
import { registerAuthorizedTool } from '../tools/index.js';
import { boundedTimeoutMs } from '../../../../packages/runtime-protocol/src/timeouts.js';
import { createRcToolRegistrar as createOwnedRegistrar } from '../../../../packages/agentsam-rc/src/tools.js';

export const createRcToolRegistrar = (options) => createOwnedRegistrar({
  ...options, localMode: false, registerAuthorizedTool, boundedTimeoutMs,
});
