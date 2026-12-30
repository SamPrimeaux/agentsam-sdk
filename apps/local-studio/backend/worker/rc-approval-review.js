// A bounded, request-local wait. No polling job, new grant, or payload store.
export async function waitForApprovalDecision({ read, maxWaitMs = 0, intervalMs = 1000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const deadline = Date.now() + Math.max(0, Math.min(15_000, maxWaitMs));
  let current = await read();
  while (current?.status === 'pending' && Date.now() < deadline) {
    await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())));
    current = await read();
  }
  return current;
}

// Terminal commands can contain secrets. Persist only exact, known inspection
// commands. This is presentation only: it NEVER classifies authorization/risk.
const SAFE_INSPECTION = /^(?:pwd|git status(?: -sb| --short| --porcelain)?|git rev-parse (?:--show-toplevel|HEAD|origin\/main)|git worktree list(?: --porcelain)?|git branch -vv)$/;
export function reviewableTerminalCommand(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 1000) return null;
  const parts = text.split(';').map(part => part.trim());
  return parts.every(part => SAFE_INSPECTION.test(part)) ? text : null;
}
