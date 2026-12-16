import { WorkerEntrypoint } from 'cloudflare:workers';
import { createRuntimeClient } from '../../../../packages/runtime-protocol/src/client.js';
import * as agentsamd from '../../../../packages/runtime-protocol/src/adapters/agentsamd.js';
import { createRcRuntimeBindings } from './terminal-runtime-host.js';
import { createRcMachineToolBinding } from './terminal-tool-authorization.js';

import { runIamLocal } from './iam-local-dispatch.js';

// Private IAM service binding only. Resolve the connection and authorization
// again in the SDK. Never accept caller-provided credentials or adapter URLs.
export class IamLocalTerminal extends WorkerEntrypoint {
  async runLocal(input) {
    return runIamLocal(this.env, input, {
      makeRuntime: env => createRuntimeClient({
        ...createRcRuntimeBindings(env), adapters: { [agentsamd.ADAPTER_ID]: agentsamd },
      }),
      makeBinding: createRcMachineToolBinding,
    });
  }
}
