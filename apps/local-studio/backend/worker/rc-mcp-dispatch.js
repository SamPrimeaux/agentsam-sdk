/**
 * Keep internal same-worker MCP fetches on the same canonical product boundary
 * as public HTTP requests. Product-owned paths must not fall through to legacy
 * adapters that persist dynamic clients in a different registry.
 */
export function createAgentSamRcMcpDispatch({ productHandler, legacyDispatch, productContext = {} } = {}) {
  if (typeof productHandler !== 'function') throw new Error('rc_product_handler_required');
  if (typeof legacyDispatch !== 'function') throw new Error('rc_legacy_dispatch_required');
  return async (request, env, context = {}) => {
    const response = await productHandler(request, env, { ...context, ...productContext });
    if (response !== null && response !== undefined) return response;
    return legacyDispatch(request, env, context);
  };
}
