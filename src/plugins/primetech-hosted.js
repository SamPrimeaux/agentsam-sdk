import { calculateAssemblyThickness } from '../../packages/agentsam-architectural-intelligence/mcp/assembly.mjs';

// Resolve only the portable hosted export with a literal specifier so Worker
// bundlers can include it without loading the Node/native optional companion.
// Node consumers without the optional peer still receive an unavailable result.
const primetechHosted = await import('@inneranimalmedia/primetech-procedures/hosted').catch(error => {
  if (error?.code === 'ERR_MODULE_NOT_FOUND' || error?.code === 'MODULE_NOT_FOUND') return null;
  throw error;
});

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
