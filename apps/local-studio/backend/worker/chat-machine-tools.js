// Hosted chat's machine tools. Every operation goes through the same registered
// tool binding Remote Control uses, so account policy, the terminal kill switch,
// ownership checks and the execution ledger apply unchanged.
import { serveProjectAttachment } from './work-project-context.js';
const MATERIALIZE_TOOL = 'machine_attachment_materialize';
const FILE_TOOLS = Object.freeze({
  [MATERIALIZE_TOOL]: { key: 'agentsam.rc.fs.write', mcp: 'rc.fs.write', operation: 'filesystem.write', args: ['path'] },
  machine_list_dir: { key: 'agentsam.rc.fs.list', mcp: 'rc.fs.list', operation: 'filesystem.list', args: ['path', 'depth'] },
  machine_read: { key: 'agentsam.rc.fs.read', mcp: 'rc.fs.read', operation: 'filesystem.read', args: ['path'] },
  machine_search: { key: 'agentsam.rc.fs.search', mcp: 'rc.fs.search', operation: 'filesystem.search', args: ['path', 'q', 'mode'] },
  machine_edit: { key: 'agentsam.rc.fs.edit', mcp: 'rc.fs.edit', operation: 'filesystem.patch', args: ['path', 'old_text', 'new_text'] },
  machine_write: { key: 'agentsam.rc.fs.write', mcp: 'rc.fs.write', operation: 'filesystem.write', args: ['path', 'content', 'overwrite'] },
});
const RUN_TOOL = 'machine_run';
const CLIENT_ID = 'agentsam-studio-chat';
// The chat loop accepts about 8k characters per tool result.
const PAGE_CHARS = 5500;
const clean = (value) => String(value ?? '').trim();

/** Page a file by line so large files stay readable instead of being cut mid-JSON. */
export function pageContent(content, startLine = 1) {
  const lines = String(content ?? '').split('\n');
  const start = Math.max(1, Math.trunc(Number(startLine)) || 1);
  let text = '';
  let index = start - 1;
  for (; index < lines.length; index += 1) {
    const next = (text ? '\n' : '') + lines[index];
    if (text && text.length + next.length > PAGE_CHARS) break;
    text += next;
  }
  const lineCut = text.length > PAGE_CHARS;
  return {
    content: lineCut ? text.slice(0, PAGE_CHARS) : text,
    start_line: start,
    total_lines: lines.length,
    ...(index < lines.length ? { next_line: index + 1 } : {}),
    ...(lineCut ? { line_truncated: true } : {}),
  };
}

const tail = (value, max) => {
  const text = String(value ?? '');
  return text.length > max ? '…' + text.slice(-max) : text;
};

function compactList(result, key) {
  const rows = Array.isArray(result?.[key]) ? result[key] : [];
  const kept = [];
  let size = 0;
  for (const row of rows) {
    const item = typeof row === 'string' ? row : Object.fromEntries(
      ['path', 'name', 'kind', 'line', 'text'].filter((field) => row?.[field] !== undefined)
        .map((field) => [field, typeof row[field] === 'string' ? row[field].slice(0, 300) : row[field]]),
    );
    size += JSON.stringify(item).length + 1;
    if (size > PAGE_CHARS) break;
    kept.push(item);
  }
  return { [key]: kept, total: rows.length, truncated: kept.length < rows.length || result?.truncated === true };
}

function shape(tool, result, args) {
  if (tool === RUN_TOOL) {
    return {
      exit_code: result?.exit_code ?? null,
      timed_out: Boolean(result?.timed_out),
      stdout: tail(result?.stdout, 4000),
      stderr: tail(result?.stderr, 1500),
    };
  }
  if (tool === 'machine_read') return { path: result?.path ?? args.path, ...pageContent(result?.content, args.start_line) };
  if (tool === 'machine_list_dir') return { root: result?.root ?? null, ...compactList(result, 'entries') };
  if (tool === 'machine_search') {
    const key = ['matches', 'results', 'entries'].find((name) => Array.isArray(result?.[name])) || 'matches';
    return compactList(result, key);
  }
  return { path: result?.path ?? args.path, sha256: result?.sha256 ?? null };
}

export async function runChatMachineTool(env, accountId, input, { makeRuntime, makeBinding }) {
  const tool = clean(input?.tool);
  const args = input?.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {};
  if (!accountId) return { ok: false, error: 'authenticated_account_required' };
  if (tool !== 'machine_list' && tool !== RUN_TOOL && !Object.hasOwn(FILE_TOOLS, tool)) {
    return { ok: false, error: 'unknown_tool' };
  }
  try {
    const runtime = makeRuntime(env);
    if (tool === 'machine_list') {
      const rows = await runtime.list({ accountId });
      return {
        ok: true,
        machines: rows.slice(0, 20).map((row) => ({
          connection_id: row.id,
          name: row.name,
          lane: clean(row.execution_lane || row.lane) || null,
          platform: row.platform || null,
          health: row.health_status || null,
          is_default: Number(row.is_default) === 1,
        })),
      };
    }
    const file = FILE_TOOLS[tool];
    const requested = clean(args.connection_id) || null;
    if (tool === MATERIALIZE_TOOL && (!requested || !clean(args.path) || !clean(args.attachment_id))) {
      return { ok: false, error: 'attachment_connection_path_required' };
    }
    // select() is scoped to the account: another account's machine is never found.
    const target = await runtime.select({
      accountId,
      lane: requested ? null : 'local',
      connectionId: requested,
      operation: file?.operation || 'terminal.execute',
    });
    const connectionId = target.id;
    let toolKey;
    let mcpName;
    let toolArgs;
    let originalReceipt;
    let originalSource;
    if (file) {
      toolKey = file.key;
      mcpName = file.mcp;
      toolArgs = { connection_id: connectionId };
      for (const name of file.args) if (args[name] !== undefined && args[name] !== '') toolArgs[name] = args[name];
      if (tool === MATERIALIZE_TOOL) {
        // The caller supplies only a registry ID and destination; never a URL
        // or an inline binary payload. Account lookup and binding enforce ownership.
        const attachmentId = clean(args.attachment_id);
        const head = await serveProjectAttachment(env, accountId, attachmentId, { method: 'HEAD' });
        if (!head.ok) return { ok: false, error: 'attachment_unavailable' };
        const size = Number(head.headers.get('content-length'));
        const sha256 = head.headers.get('x-agentsam-attachment-sha256');
        const etag = head.headers.get('etag');
        if (!Number.isSafeInteger(size) || size <= 0 || !/^[a-f0-9]{64}$/.test(sha256 || '') || !etag) {
          return { ok: false, error: 'attachment_version_unavailable' };
        }
        // The approval binds the immutable descriptor, never embedded bytes.
        const descriptor = JSON.stringify({ attachment_id: attachmentId, bytes: size, sha256, etag });
        originalSource = {
          accountId, descriptor, bytes: size, sha256,
          async open() {
            // Reauthorize the account-owned original on every transport retry.
            const source = await serveProjectAttachment(env, accountId, attachmentId);
            if (!source.ok || !source.body || Number(source.headers.get('content-length')) !== size ||
                source.headers.get('x-agentsam-attachment-sha256') !== sha256 || source.headers.get('etag') !== etag) {
              await source.body?.cancel().catch(() => {});
              throw Object.assign(new Error('attachment_version_changed'), { code: 'attachment_version_changed' });
            }
            return source.body;
          },
        };
        toolArgs = { connection_id: connectionId, path: clean(args.path), content: descriptor, overwrite: false, mode: 0o600 };
        originalReceipt = { sha256, bytes: size };
      }
      if (tool === 'machine_edit') toolArgs.new_text = String(args.new_text ?? '');
      if (tool === 'machine_write') toolArgs.content = String(args.content ?? '');
      if (!toolArgs.path) toolArgs.path = '~';
    } else {
      const command = clean(args.command);
      if (!command) return { ok: false, error: 'command_required' };
      toolKey = 'agentsam_terminal_' + clean(target.execution_lane || target.lane).toLowerCase();
      mcpName = toolKey;
      toolArgs = {
        command,
        connection_id: connectionId,
        // Bounded to keep one chat request inside the hosted request window.
        timeout_ms: Math.min(Math.max(Math.trunc(Number(args.timeout_ms)) || 60000, 1000), 90000),
        ...(clean(args.cwd) ? { cwd: clean(args.cwd) } : {}),
      };
    }
    const receipt = await makeBinding(env, runtime).execute({
      accountId,
      connectionId,
      approvalId: clean(args.approval_id) || undefined,
      principal: { account_id: accountId, sub: accountId, client_id: CLIENT_ID },
      toolKey,
      mcpName,
      args: toolArgs,
      ...(originalSource ? { originalSource } : {}),
    });
    if (!receipt.ok) {
      return {
        ok: false,
        error: receipt.error || 'machine_tool_failed',
        ...(receipt.approval_id ? { approval_id: receipt.approval_id, connection_id: connectionId } : {}),
      };
    }
    if (originalReceipt) {
      const actual = receipt.result;
      if (!actual?.path || actual.sha256 !== originalReceipt.sha256 || Number(actual.bytes ?? actual.size) !== originalReceipt.bytes) {
        return { ok: false, error: 'attachment_write_integrity_unverified', connection_id: connectionId };
      }
      return { ok: true, connection_id: connectionId, path: actual.path, ...originalReceipt };
    }
    return { ok: true, connection_id: connectionId, ...shape(tool, receipt.result, args) };
  } catch (error) {
    // A command that ran and exited non-zero is output the model needs, not a
    // transport failure. The ledger still records the run as failed.
    const ran = error?.result;
    if (tool === RUN_TOOL && (ran?.exit_code > 0 || ran?.timed_out === true)) {
      return { ok: true, connection_id: error.connectionId || null, ...shape(tool, ran, args) };
    }
    return { ok: false, error: clean(error?.code || 'machine_tool_failed'), message: clean(error?.message).slice(0, 300) };
  }
}
