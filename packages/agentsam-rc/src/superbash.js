/**
 * Compile the RC projection of sam.superbash to the existing POSIX terminal
 * command contract. No process, identity, ledger, or approval is owned here.
 * The inner Bash receives source as ONE literal argv element, never as text
 * interpolated into the outer shell. The selected terminal grant still
 * authorizes arbitrary user-space execution; this is not a sandbox.
 */
const bytes = value => new TextEncoder().encode(value).byteLength;
const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const fault = code => Object.assign(new Error(code), { code });

export function compileSuperbash({ script, cwd }) {
  if (typeof script !== 'string' || !script.trim() || script.includes('\0'))
    throw fault('script_source_invalid');
  // Explicit POSIX project directory: never silently run in the daemon root.
  if (typeof cwd !== 'string' || !cwd.startsWith('/') || cwd !== cwd.trim()
      || cwd.includes('\0') || cwd.length > 4096)
    throw fault('superbash_absolute_cwd_required');
  // The regular terminal operation has a 20 KB command budget. Preserve it
  // after encoding (quotes can expand the source). No additional runner.
  if (bytes(script) > 20000) throw fault('superbash_script_too_large');
  const command =
    'exec env -i PATH="${PATH:-/usr/bin:/bin}" HOME="${HOME-}" TMPDIR="${TMPDIR:-/tmp}" ' +
    'LANG="${LANG-}" LC_ALL="${LC_ALL-}" TZ="${TZ-}" TERM="${TERM-}" ' +
    'USER="${USER-}" LOGNAME="${LOGNAME-}" bash --noprofile --norc -e -o pipefail -c ' +
    quote(script);
  if (bytes(command) > 20000) throw fault('superbash_script_too_large');
  return { command, cwd };
}

export async function hashSuperbash(script) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export const SUPERBASH_TOOL_KEY = 'agentsam.sam.superbash';
export function assertSuperbashTarget(target) {
  if (/^(win|windows)/i.test(String(target?.platform || target?.os || '')))
    throw fault('superbash_posix_runtime_required');
}
export function superbashReceipt(receipt, script_sha256) {
  const status = receipt.timed_out ? 'timed_out'
    : receipt.exit_code === 0 && !receipt.signal ? 'completed' : 'failed';
  return { ...receipt, operation: 'sam.superbash', script_sha256, status, ok: status === 'completed' };
}

/** The public shell-composition operation has no implicit target or job override. */
export function validateSuperbashInput(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)
    || Object.keys(args).some(key => !['connection_id', 'cwd', 'script', 'timeout_ms'].includes(key)))
    throw fault('superbash_input_invalid');
  if (typeof args.connection_id !== 'string' || !args.connection_id.trim() || args.connection_id !== args.connection_id.trim())
    throw fault('machine_connection_id_required');
  if (args.timeout_ms !== undefined && (!Number.isSafeInteger(args.timeout_ms) || args.timeout_ms < 1 || args.timeout_ms > 7200000))
    throw fault('superbash_timeout_invalid');
  return compileSuperbash(args);
}
