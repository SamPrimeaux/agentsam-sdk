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
