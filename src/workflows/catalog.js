/** Canonical project-local workflow projection; dependency-free admission check. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { validateDistributionWorkflow } from './distribution.js';
import { LOCAL_DIAGNOSTIC_WORKFLOW_KEY } from './local.js';
import { EVOLUTION_KEY, validateEvolutionWorkflow } from './evolution.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const sorted = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const keyPattern = /^[a-z][a-z0-9._-]*$/;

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
    else if (flow.workflow_key === EVOLUTION_KEY) validateEvolutionWorkflow(flow);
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
