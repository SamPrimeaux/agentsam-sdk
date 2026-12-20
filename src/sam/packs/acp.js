import { defineSamOperation } from '../define.js';

/** Project the installed, account-scoped ACP client into SAM. ACP retains
 * run/spawn authority and persistence; these are not independent executors. */
export function createAcpOperations(control) {
  if (!control) return [];
  const id = { type: 'string', minLength: 1 };
  const object = { type: 'object', additionalProperties: true };
  const runInput = { type: 'object', properties: { run_id: id }, required: ['run_id'], additionalProperties: false };
  const withInput = { type: 'object', properties: { run_id: id, input: object }, required: ['run_id'], additionalProperties: false };
  const methods = [
    ['start', 'start', true, object, input => control.start(input)],
    ['get', 'getRun', false, runInput, input => control.getRun(input.run_id)],
    ['spawn', 'spawn', true, withInput, input => control.spawn(input.run_id, input.input || {})],
    ['complete', 'complete', true, withInput, input => control.complete(input.run_id, input.input || {})],
    ['cancel', 'cancel', true, runInput, input => control.cancel(input.run_id)],
    ['events', 'events', false, withInput, input => control.events(input.run_id, input.input || {})],
    ['tree', 'tree', false, runInput, input => control.tree(input.run_id)],
    ['receipt', 'receipt', false, runInput, input => control.receipt(input.run_id)],
  ];
  return methods.filter(([, method]) => typeof control[method] === 'function').map(
    ([action, , write, input_schema, handler]) => defineSamOperation({
      id: 'agent.run.' + action, version: 1, module: 'agent', action: 'run.' + action,
      summary: 'ACP agent run ' + action, input_schema,
      auth: { account: true }, risk: write ? 'write' : 'read_only',
      execution: { lanes: ['local'], model: 'never', network: 'optional',
        sideEffects: write ? 'remote_write' : 'remote_read',
        provider_spend: write && (action === 'start' || action === 'spawn') ? 'optional' : 'never' },
      handler,
    }));
}
