import { defineSamOperation } from '../define.js';
import { listMcpTools, callMcpTool } from '../../mcp/client.js';
import { resolveMcpResourceServer } from '../../mcp/oauth-connection.js';

/**
 * The signed-in account owner's existing tool registry, reached through the
 * existing authenticated MCP transport. These two operations add no tools:
 * `discover` lists what the account already has and `invoke` calls one of
 * those tools by name. Scope and policy stay with the account's MCP server.
 */
const MAX_RESULT_BYTES = 256_000;

function fail(code, detail) {
  const error = new Error(code);
  error.code = code;
  if (detail) error.detail = detail;
  throw error;
}

function compactTool(tool, includeSchema) {
  return {
    name: tool.name,
    description: String(tool.description || '').slice(0, 400),
    ...(includeSchema && tool.inputSchema ? { input_schema: tool.inputSchema } : {}),
  };
}

function unwrap(raw) {
  if (raw?.ok === false) fail('account_tool_failed', String(raw.error || 'transport failed').slice(0, 600));
  const result = raw?.result ?? raw;
  let payload = result?.structuredContent ?? result;
  if (Array.isArray(result?.content)) {
    const text = result.content.find((item) => item.type === 'text')?.text;
    if (text) { try { payload = JSON.parse(text); } catch { payload = { text }; } }
  }
  if (Buffer.byteLength(JSON.stringify(payload ?? null)) > MAX_RESULT_BYTES) fail('account_tool_result_too_large', 'Ask the tool for a narrower result.');
  return payload;
}

export function createAccountToolOperations({
  resolveServer = resolveMcpResourceServer, listTools = listMcpTools, callTool = callMcpTool,
} = {}) {
  const server = (ctx) => resolveServer(ctx?.home ? { home: ctx.home } : {});
  return [
    defineSamOperation({
      id: 'account.tools.discover',
      version: 1,
      module: 'account',
      action: 'tools.discover',
      summary: 'List the tools the signed-in account owner already has (shell and sandbox terminals, containers, D1 and other databases, storage, deploys).',
      description: 'Reads the account tool registry through the authenticated MCP connection. Filter by name or description text; request schemas only for the tools you intend to call.',
      execution: { lanes: ['local'], model: 'never', network: 'required', sideEffects: 'remote_read' },
      risk: 'read_only',
      auth: { account: true },
      status: 'stable',
      cli: { command: [] },
      docs: { section: 'Tools' },
      input_schema: {
        type: 'object',
        properties: {
          query: { type: 'string', maxLength: 120 },
          limit: { type: 'integer', minimum: 1, maximum: 200 },
          include_schema: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      async handler(input = {}, ctx = {}) {
        const listed = await listTools(await server(ctx));
        if (listed.error) fail('account_tools_unavailable', String(listed.error).slice(0, 300));
        const needle = String(input.query || '').trim().toLowerCase();
        const matches = listed.tools.filter((tool) => !needle || `${tool.name} ${tool.description || ''}`.toLowerCase().includes(needle));
        const limit = input.limit ?? 50;
        return { ok: true, total: listed.count, matched: matches.length, tools: matches.slice(0, limit).map((tool) => compactTool(tool, input.include_schema === true)) };
      },
    }),
    defineSamOperation({
      id: 'account.tools.invoke',
      version: 1,
      module: 'account',
      action: 'tools.invoke',
      summary: 'Call one of the signed-in account owner\'s existing tools by name with its own input.',
      description: 'Runs a tool from the account registry through the authenticated MCP connection. The account\'s MCP server enforces scope; this operation adds no policy of its own.',
      execution: { lanes: ['local'], model: 'never', network: 'required', sideEffects: 'remote_write' },
      risk: 'write',
      auth: { account: true },
      status: 'stable',
      cli: { command: [] },
      docs: { section: 'Tools' },
      input_schema: {
        type: 'object',
        properties: {
          tool: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,128}$' },
          input: { type: 'object' },
        },
        required: ['tool'],
        additionalProperties: false,
      },
      async handler(input = {}, ctx = {}) {
        if (typeof input.tool !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(input.tool)) fail('account_tool_name_invalid');
        const args = input.input ?? {};
        if (typeof args !== 'object' || Array.isArray(args)) fail('account_tool_input_invalid');
        const raw = await callTool(await server(ctx), input.tool, args, { timeoutMs: ctx.timeoutMs });
        return { ok: true, tool: input.tool, result: unwrap(raw) };
      },
    }),
  ];
}

export const accountToolOps = createAccountToolOperations();
