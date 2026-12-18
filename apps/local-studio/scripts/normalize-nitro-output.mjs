/**
 * Nitro's pinned Vite/Rolldown adapter can emit both codeSplitting and the legacy
 * inlineDynamicImports:false option. Rolldown treats the latter as redundant and
 * warns. Remove it only in that exact redundant case; leave inlineDynamicImports
 * true and Rollup-only configurations intact. Do not change the chunking policy.
 * @param {{ output?: unknown }} config
 */
export function normalizeNitroOutput(config) {
  const outputs = Array.isArray(config.output) ? config.output : [config.output];
  for (const output of outputs) {
    if (output && typeof output === 'object' && output.codeSplitting !== undefined
      && output.inlineDynamicImports === false) {
      delete output.inlineDynamicImports;
    }
  }
}
