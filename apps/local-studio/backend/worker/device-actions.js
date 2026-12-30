// One-tap controls for a computer the signed-in account enrolled. Commands are
// fixed here; callers choose an action name and never send shell text.
const MUTE = "osascript -e 'set volume output muted true'";
const QUIT_MEDIA = 'for app in Music Spotify; do pkill -x "$app" || true; done';
const SLEEP_DISPLAY = 'pmset displaysleepnow';
const COMMANDS = {
  mute: MUTE,
  unmute: "osascript -e 'set volume output muted false'",
  quit_media: QUIT_MEDIA,
  sleep_display: SLEEP_DISPLAY,
  goodnight: [MUTE, QUIT_MEDIA, SLEEP_DISPLAY].join(' && '),
};

export async function runDeviceAction(env, accountId, input, { makeRuntime, makeBinding, authorizeTarget }) {
  const connectionId = String(input?.connection_id || '').trim();
  const action = String(input?.action || '');
  if (!accountId) return { ok: false, error: 'authenticated_account_required' };
  if (!connectionId || !Object.hasOwn(COMMANDS, action)) return { ok: false, error: 'input_invalid' };
  const runtime = makeRuntime(env);
  // select() is scoped to the account, so another account's connection is not found.
  const target = await runtime.select({ accountId, lane: 'local', connectionId, operation: 'terminal.execute' });
  await authorizeTarget?.(target);
  const receipt = await makeBinding(env, runtime).execute({
    accountId,
    connectionId,
    approvalId: input.approval_id,
    principal: { account_id: accountId, sub: accountId, client_id: 'agentsam-settings-devices' },
    toolKey: 'agentsam_terminal_local',
    mcpName: 'agentsam_terminal_local',
    args: { command: `[ "$(uname)" = Darwin ] && ${COMMANDS[action]}`, timeout_ms: 15000 },
  });
  if (!receipt.ok) return { ok: false, error: receipt.error || 'device_action_failed', approval_id: receipt.approval_id };
  if (receipt.result?.timed_out || receipt.result?.exit_code !== 0) return { ok: false, error: 'device_action_failed' };
  return { ok: true, action };
}
