import { createHash } from 'node:crypto';
import { createSamOS } from '../sam/os.js';
import { RC_TOOLS } from '../mcp/server/rc/manifest.js';
export { projectSourceWorkflows } from '../workflows/catalog.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const sorted = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const operationSources = Object.freeze({
  'kernel-registration': 'src/sam/packs/core.js',
  'sdk-capability-manifest': 'protocol/capabilities/manifest.json',
  'generated-operation-contract': 'src/sam/operation-packs/generated-v2/catalog.js',
  'runtime-protocol': 'packages/runtime-protocol/src/operations.js',
});
export const TOOL_AUTHORITIES = Object.freeze([...Object.values(operationSources), 'src/mcp/server/rc/manifest.js']);
export const WORKFLOW_AUTHORITIES = Object.freeze(['.agentsam/workflows/*.json']);

function fingerprint(row) {
  return { ...row, descriptor_sha256: sha(JSON.stringify(row)) };
}

/** Use the same canonical operation projection as SAM discovery, with no host
 * adapter, runtime, account credentials or execution. A kernel registration
 * is source evidence, never a deployed binding or a permission decision. */
export function projectSourceTools() {
  const rows = new Map();
  const add = row => {
    if (rows.has(row.id)) throw Error('universal_tool_identity_collision:' + row.id);
    rows.set(row.id, fingerprint(row));
  };
  for (const op of createSamOS().catalog()) {
    const sources = op.sources.map(source => {
      if (!Object.hasOwn(operationSources, source)) throw Error('universal_unknown_operation_authority:' + source);
      return operationSources[source];
    }).sort();
    add({
      id: op.id, kind: 'sam_operation', source: sources[0], sources,
      description: op.summary || op.id, handler_module: op.module || null,
      handler_action: op.action || null, capabilities: op.contract?.capabilities || [],
      risk: op.risk || 'unknown', model: op.model || null,
      status: op.status || 'unknown', side_effects: op.side_effects || 'unknown',
      lanes: op.lanes || [], implementation_owner: op.implementation_owner || null,
      contract: op.contract || null, source_handler_registered: op.handler_bound === true,
      binding_kind: op.binding_kind, activation: false,
      state: op.handler_bound ? 'source_handler_registered' : 'source_declared_only',
      authorization_state: 'not_evaluated', database_key: null,
    });
  }
  // A public MCP name is not always the D1 tool key. The explicit-machine aliases
  // resolve a lane before dispatch; they have no separate D1 registrations.
  for (const tool of RC_TOOLS) {
    const alias = ['rc.terminal.run', 'sam.superbash'].includes(tool.name);
    const databaseKey = alias ? null : tool.name.startsWith('agentsam_') ? tool.name : 'agentsam.' + tool.name;
    add({
      id: databaseKey || 'mcp:agentsam-rc:' + tool.name, kind: 'mcp_tool',
      source: 'src/mcp/server/rc/manifest.js',
      sources: ['src/mcp/server/rc/manifest.js', 'src/mcp/server/rc/tools.js'],
      mcp_name: tool.name, product: 'agentsam-rc', description: tool.description,
      title: tool.title, required_scopes: tool.required_scopes || [],
      annotations: tool.annotations || {}, handler_module: 'agentsam-rc',
      handler_action: tool.name, risk: tool.annotations?.readOnlyHint === true ? 'read_only' : 'write',
      database_key: databaseKey, compatibility_wrapper: alias, state: 'source_mcp_declared',
      authorization_state: 'not_evaluated', activation: false,
    });
  }
  return [...rows.values()].sort(sorted);
}
