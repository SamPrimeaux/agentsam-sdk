import { defineSamOperation } from '../define.js';

/** Project the installed, account-scoped ACP client into SAM. ACP retains
 * run/spawn authority and persistence; these are not independent executors. */
export function createAcpOperations(control) {
  if (!control) return [];
  const id = { type: 'string', minLength: 1 };
  const object = { type: 'object', additionalProperties: true };
  const runInput = { type: 'object', properties: { run_id: id }, required: ['run_id'], additionalProperties: false };
  const withInput = { type: 'object', properties: { run_id: id, input: object }, required: ['run_id'], additionalProperties: false };
  const int = { type: 'integer', minimum: 0 };
  const spendInput = (properties, required) => ({ type: 'object', properties: { run_id: id, input: { type: 'object', properties, required, additionalProperties: false } }, required: ['run_id', 'input'], additionalProperties: false });
  const reserveInput = spendInput({ model_key: id, input_tokens: int, max_output_tokens: int }, ['model_key', 'input_tokens', 'max_output_tokens']);
  const recordInput = spendInput({ reservation_id: id, model_key: id, input_tokens: int, output_tokens: int, cached_input_tokens: int,
    service_tier: { type: 'string', maxLength: 32 }, cost_usd: { type: ['number', 'null'], minimum: 0 } }, ['reservation_id']);
  // Spend metadata is declared, not implied: starting/spawning runs inherits the run tree's reservation ledger;
  // the spend.* operations are the ledger itself (reserve fails closed; record/get are exact, client-reported vs reserved).
  const spendMeta = {
    'spend.reserve': { spend_control: 'reserves', provider_spend: 'never', network: 'required', sideEffects: 'remote_write' },
    'spend.record': { spend_control: 'records', provider_spend: 'never', network: 'required', sideEffects: 'remote_write' },
    'spend.get': { spend_control: 'reads', provider_spend: 'never', network: 'required', sideEffects: 'remote_read' },
  };
  const methods = [
    ['start', 'start', true, object, input => control.start(input)],
    ['get', 'getRun', false, runInput, input => control.getRun(input.run_id)],
    ['spawn', 'spawn', true, withInput, input => control.spawn(input.run_id, input.input || {})],
    ['complete', 'complete', true, withInput, input => control.complete(input.run_id, input.input || {})],
    ['cancel', 'cancel', true, runInput, input => control.cancel(input.run_id)],
    ['events', 'events', false, withInput, input => control.events(input.run_id, input.input || {})],
    ['tree', 'tree', false, runInput, input => control.tree(input.run_id)],
    ['receipt', 'receipt', false, runInput, input => control.receipt(input.run_id)],
    ['spend.reserve', 'reserveSpend', true, reserveInput, input => control.reserveSpend(input.run_id, input.input)],
    ['spend.record', 'recordSpend', true, recordInput, input => control.recordSpend(input.run_id, input.input)],
    ['spend.get', 'getSpend', false, runInput, input => control.getSpend(input.run_id)],
  ];
  return methods.filter(([, method]) => typeof control[method] === 'function').map(
    ([action, , write, input_schema, handler]) => defineSamOperation({
      id: 'agent.run.' + action, version: 1, module: 'agent', action: 'run.' + action,
      summary: 'ACP agent run ' + action.replace('spend.', 'spend ledger '), input_schema,
      auth: { account: true }, risk: write ? 'write' : 'read_only',
      execution: { lanes: ['local'], model: 'never', network: 'optional',
        sideEffects: write ? 'remote_write' : 'remote_read',
        provider_spend: write && (action === 'start' || action === 'spawn') ? 'optional' : 'never',
        spend_control: action === 'start' || action === 'spawn' ? 'inherits' : 'none',
        ...(spendMeta[action] || {}) },
      handler,
    }));
}
