import { createStudioMcpFetch, handleAgentSamRcMcpServer } from './agentsam-rc-mcp-server.js';
import { handleAgentSamRcProduct } from './rc-product-host.js';

// Same-worker OAuth uses the canonical public RC issuer first. Unowned Local
// Studio MCP routes retain their existing adapter; product failures never fall
// through to a second authorization store.
export function createAgentSamRcMcpFetch({
  productContext,
  legacyDispatch = handleAgentSamRcMcpServer,
  ...options
}) {
  return createStudioMcpFetch({
    ...options,
    dispatch: async (request, env, context = {}) => {
      const response = await handleAgentSamRcProduct(
        request,
        env,
        { ...context, ...(productContext || {}) },
      );
      if (response !== null && response !== undefined) return response;
      return legacyDispatch(request, env, context);
    },
  });
}
