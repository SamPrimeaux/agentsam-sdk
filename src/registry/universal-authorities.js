import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createSamOS } from '../sam/os.js';
import { RC_TOOLS } from '../mcp/server/rc/manifest.js';
import { validateDistributionWorkflow } from '../workflows/distribution.js';
import { LOCAL_DIAGNOSTIC_WORKFLOW_KEY } from '../workflows/local.js';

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
const keyPattern = /^[a-z][a-z0-9._-]*$/;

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

function validateGraph(flow) {
  if (!keyPattern.test(flow?.workflow_key || '') || flow.runtime !== 'local' ||
      !Number.isInteger(flow.revision) || flow.revision < 1 ||
      typeof flow.display_name !== 'string' || !flow.display_name.trim() ||
      !Array.isArray(flow.steps) || !flow.steps.length) throw Error('invalid_local_workflow_definition');
  const ids = new Set();
  for (const step of flow.steps) {
    if (!keyPattern.test(step.id || '') || !keyPattern.test(step.operation || '') ||
        ids.has(step.id) || (step.depends_on !== undefined && !Array.isArray(step.depends_on)) ||
        (step.depends_on || []).some(dep => !ids.has(dep))) throw Error('invalid_local_workflow_step:' + step.id);
    ids.add(step.id);
  }
  return flow;
}

/** Only authored definitions under the canonical local workflow directory.
 * Do not import D1 account workflows, logs, credentials or arbitrary scripts. */
export function projectSourceWorkflows(root) {
  const dir = path.join(root, '.agentsam', 'workflows');
  if (!fs.existsSync(dir)) throw Error('local_workflow_authority_missing');
  const rows = new Map();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : 1)) {
    if (!entry.name.endsWith('.json')) continue;
    if (!entry.isFile()) throw Error('local_workflow_source_not_regular:' + entry.name);
    const source = '.agentsam/workflows/' + entry.name;
    const bytes = fs.readFileSync(path.join(dir, entry.name));
    const flow = validateGraph(JSON.parse(bytes));
    if (entry.name !== flow.workflow_key + '.json') throw Error('local_workflow_filename_mismatch:' + entry.name);
    if (flow.schema === 'agentsam.distribution.workflow.v1') validateDistributionWorkflow(flow);
    else if (flow.schema !== 'agentsam.local.diagnostic.workflow.v1' || flow.platform !== 'darwin' || flow.workflow_key !== LOCAL_DIAGNOSTIC_WORKFLOW_KEY) {
      throw Error('unknown_local_workflow_schema:' + flow.schema);
    }
    if (rows.has(flow.workflow_key)) throw Error('duplicate_local_workflow:' + flow.workflow_key);
    const steps = flow.steps.map(step => ({
      id: step.id, operation: step.operation, depends_on: step.depends_on || [],
      ...(step.timeout_seconds === undefined ? {} : { timeout_seconds: step.timeout_seconds }),
    }));
    rows.set(flow.workflow_key, {
      id: flow.workflow_key, workflow_key: flow.workflow_key, revision: flow.revision,
      schema: flow.schema, display_name: flow.display_name, runtime: flow.runtime,
      platform: flow.platform || (flow.workflow_key === 'distribution-desktop' ? 'darwin' : 'portable'),
      source, source_sha256: sha(bytes), steps, step_count: steps.length,
      scope_type: 'workspace_source', state: 'local_definition', is_active: false,
      entrypoint: ['agentsam', 'workflows', 'local', 'run', flow.workflow_key],
      authorization_state: 'not_evaluated',
    });
  }
  return [...rows.values()].sort(sorted);
}
