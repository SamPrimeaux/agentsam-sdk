/** Walk a selected MCP session until the server omits its cursor.
 * Deadline and cycle detection protect the connection without truncating inventory.
 */
export async function collectMcpToolPages(readPage, { deadline = Infinity } = {}) {
  const tools = [], names = new Set(), cursors = new Set();
  let cursor;
  do {
    if (Date.now() >= deadline) throw new Error('mcp_discovery_timeout');
    const page = await readPage(cursor);
    if (!Array.isArray(page?.tools)) throw new Error('mcp_tools_invalid');
    for (const tool of page.tools) {
      if (typeof tool?.name !== 'string' || !tool.name || names.has(tool.name)) throw new Error('mcp_tools_invalid');
      names.add(tool.name);
      tools.push(tool);
    }
    cursor = page.nextCursor;
    if (cursor === undefined) return tools;
    if (typeof cursor !== 'string' || cursors.has(cursor)) throw new Error('mcp_cursor_invalid');
    cursors.add(cursor);
  } while (true);
}
