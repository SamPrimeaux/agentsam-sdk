import { primetechHosted } from '../lib/primetech-optional.js';
import { calculateAssemblyThickness } from '../../packages/agentsam-architectural-intelligence/mcp/assembly.mjs';

// Explicit Worker-safe host operations only. File/native media procedures need
// their own account-scoped project/asset binding; the platform-wide ExecOS
// bridge is not a substitute for that authorization.
const operations = Object.freeze({ 'arch.assembly.thickness': calculateAssemblyThickness });
export function listHostedPrimeTechProcedures() { return primetechHosted ? primetechHosted.hostedPrimeTechProcedures(operations) : []; }
export async function executeHostedPrimeTechProcedure(env, accountId, args, {inspectAsset} = {}) {
  const boundOperations = typeof inspectAsset === 'function' ? {...operations, 'media.asset.inspect':inspectAsset} : operations;
  if (!primetechHosted) return { ok: false, error: { code: 'primetech_procedures_not_installed' } };
  const execute = primetechHosted.createHostedPrimeTechExecutor({ accountId, bucket:env.ARTIFACTS, operations:boundOperations });
  return execute(args);
}
