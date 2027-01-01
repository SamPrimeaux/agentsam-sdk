import { createAccountLifecycle } from '@inneranimalmedia/agentsam-identity/lifecycle';
import { renderIdentityEmail } from '@inneranimalmedia/agentsam-identity/identity-email';
import { createIamCompatIdentityAdapter } from '@inneranimalmedia/agentsam-identity/adapters/iam-compat';
import { createCloudflareEmailAdapter } from '@inneranimalmedia/agentsam-communications';
import app from '../../agentsam.app.json' with { type: 'json' };

const ROUNDS = 100;
const DAY = 86400000;
const REMINDER_DAYS = [1, 7];
const NO_RETRY = { retries: { limit: 0, delay: '1 second' } };
const lifecycleFor = (env) => createAccountLifecycle({
  db: env.DB, secret: env.IDENTITY_RECOVERY_HMAC_SECRET || env.VAULT_MASTER_KEY, sendEmail: async () => {},
});

/** History holds only ids, timing and booleans; D1 remains authoritative. */
export async function runOnboarding(env, payload, step, notify, remind = sendOnboardingReminder) {
  const userId = String(payload?.userId || '');
  const startedAt = await step.do('reminder schedule v1', async () => Date.now());
  let reminderIndex = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const state = await step.do(`checkpoint v2 ${round}`, async () => {
      const current = await lifecycleFor(env).onboardingState(userId);
      return { active: current.ok === true, complete: current.complete === true, now: Date.now() };
    });
    if (!state.active) return { complete: false };
    if (state.complete) {
      // Preserve the existing completion step ID; do not resend after a replay.
      await step.do('notify', NO_RETRY, () => notify(env, userId));
      return { complete: true };
    }
    while (reminderIndex < REMINDER_DAYS.length && state.now >= startedAt + REMINDER_DAYS[reminderIndex] * DAY) {
      const day = REMINDER_DAYS[reminderIndex++];
      if (reminderIndex < REMINDER_DAYS.length && state.now >= startedAt + REMINDER_DAYS[reminderIndex] * DAY) continue;
      if (state.now >= startedAt + 30 * DAY) break;
      // Re-read consent and required steps inside the sending step. No retry on an ambiguous send.
      await step.do(`setup reminder day ${day}`, NO_RETRY, () => remind(env, userId));
    }
    if (state.now >= startedAt + 30 * DAY) return { complete: false };
    const nextAt = startedAt + (REMINDER_DAYS[reminderIndex] || 30) * DAY;
    const seconds = Math.max(1, Math.ceil((nextAt - state.now) / 1000));
    try {
      await step.waitForEvent(`checkpoint progress v2 ${round}`, { type: 'progress', timeout: `${seconds} seconds` });
    } catch { /* Deadline and consent are checked again from the clock and D1. */ }
  }
  return { complete: false };
}

async function sendSetupMessage(env, userId, reminder) {
  const state = await lifecycleFor(env).onboardingState(userId);
  if (!state.ok || (reminder ? state.complete || !state.remindersOptIn : !state.complete)) return { sent: false };
  const user = await env.DB.prepare("SELECT email, display_name FROM auth_users WHERE id = ? AND status = 'active'").bind(userId).first();
  const origin = app.hosts.find(host => host.role === 'production')?.origin;
  if (!origin || !user?.email || typeof env.EMAIL?.send !== 'function') return { sent: false };
  // Never select an arbitrary company's sender. Use the canonical deployment host.
  const company = await createIamCompatIdentityAdapter(env.DB).getCompanyByHost(new URL(origin).hostname);
  if (!company?.supportEmail) return { sent: false, reason: 'sender_not_configured' };
  const kind = reminder ? (state.next === 'verify_email' ? 'email_verification_reminder' : 'onboarding_reminder') : 'onboarding_completed';
  const message = renderIdentityEmail({
    kind, brand: company.name, from: company.supportEmail, to: user.email, name: user.display_name,
    trustedOrigin: origin, actionUrl: new URL('/auth/onboarding', origin).href,
  });
  const email = createCloudflareEmailAdapter({ sendEmail: ({ message: out }) => env.EMAIL.send(out) });
  try {
    const receipt = await email.send({ message, meta: { purpose: 'identity' } });
    return receipt?.ok === true ? { sent: true, messageId: receipt.id } : { sent: false, reason: 'delivery_unconfirmed' };
  } catch {
    return { sent: false, reason: 'delivery_unconfirmed' };
  }
}

export const sendOnboardingCompleted = (env, userId) => sendSetupMessage(env, userId, false);
export const sendOnboardingReminder = (env, userId) => sendSetupMessage(env, userId, true);

/** Start the user's instance if needed, then wake it. */
export async function signalOnboarding(env, userId) {
  if (!env?.ONBOARDING_WORKFLOW) return;
  const id = `onboarding-${userId}`.slice(0, 100);
  try { await env.ONBOARDING_WORKFLOW.create({ id, params: { userId } }); } catch { /* already exists */ }
  const instance = await env.ONBOARDING_WORKFLOW.get(id);
  await instance.sendEvent({ type: 'progress', payload: {} });
}
