// Authenticated remote MCP transport adapter. The remote installation owns
// OAuth issuer, authorization, credential lifecycle, runtime and execution.
import { readFile, stat } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { RC_TOOLS } from './manifest.js';

const allowed = new Set(RC_TOOLS.map(tool => tool.name));
export function validateResource(resource) {
  const url = new URL(resource);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) || url.username || url.password || url.hash || url.search) {
    throw new Error('Remote MCP resource must be an explicit HTTPS URL (HTTP loopback is for local development only).');
  }
  return url;
}

export async function readTokenFile(file) {
  const info = await stat(file);
  if (!info.isFile() || info.size > 32768 || (process.platform !== 'win32' && (info.mode & 0o077))) {
    throw new Error('Token file must be a regular, private file (chmod 600 on POSIX).');
  }
  const token = (await readFile(file, 'utf8')).trim();
  if (!token || /[\s\x00-\x1f\x7f]/.test(token)) throw new Error('Invalid remote OAuth bearer token.');
  return token;
}

export async function serveRemote({ resource, token, version } = {}) {
  const url = validateResource(resource);
  if (typeof token !== 'string' || !token || /[\s\x00-\x1f\x7f]/.test(token)) throw new Error('Remote MCP requires an externally authorized OAuth access token.');
  const client = new Client({ name: 'agentsam-rc', version }, { capabilities: {} });
  // Do not follow a redirect with the user's token to an unexpected origin.
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: 'Bearer ' + token } },
    fetch: (target, options) => {
      const destination = new URL(typeof target === 'string' || target instanceof URL ? target : target.url);
      if (destination.origin !== url.origin) throw new Error('Remote MCP requests cannot cross the selected resource origin.');
      return fetch(target, { ...options, redirect: 'error' });
    },
  });
  try {
    await client.connect(transport);
  } catch {
    await client.close().catch(() => {});
    throw new Error('Remote MCP connection failed. Check the endpoint, network and authorized access token; reauthorize with the existing issuer if needed.');
  }

  const server = new Server({ name: 'agentsam-remote-control', version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async request => {
    const result = await client.listTools({ cursor: request.params?.cursor });
    // Even during staged hosted upgrades, this plugin never offers runtime
    // administration or unrelated tools from the remote installation.
    return { ...result, tools: result.tools.filter(tool => allowed.has(tool.name)) };
  });
  server.setRequestHandler(CallToolRequestSchema, async request => {
    if (!allowed.has(request.params.name)) {
      return { isError: true, content: [{ type: 'text', text: 'Tool is not part of the AgentSam RC contract.' }] };
    }
    // The remote host enforces grants, policy, route selection and receipts.
    // Never retry a tool automatically: after a transport error its outcome
    // may be unknown, particularly for writes.
    return client.callTool({ name: request.params.name, arguments: request.params.arguments }, undefined, { timeout: 7260000 });
  });
  server.onclose = () => { void client.close(); };
  const shutdown = () => { void client.close().finally(() => process.exit(0)); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  await server.connect(new StdioServerTransport());
  return server;
}
