import { createStudioMcpFetch } from './agentsam-rc-mcp-server.js';
import { handleAgentSamRcProduct } from './rc-product-host.js';

// Same-worker discovery, registration and token exchange share the public issuer.
// Pass only the issuer's session reader and login configuration to the product.
export function createAgentSamRcMcpFetch({ productContext, ...options }) {
  return createStudioMcpFetch({
    ...options,
    dispatch: (request, env) => handleAgentSamRcProduct(request, env, productContext),
  });
}
