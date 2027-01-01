import { createAccountLifecycle } from '@inneranimalmedia/agentsam-identity/lifecycle';
import { renderIdentityEmail } from '@inneranimalmedia/agentsam-identity/identity-email';
import { createCloudflareEmailAdapter } from '@inneranimalmedia/agentsam-communications';

const ROUNDS = 12;

/** History holds only ids and booleans; state is re-read from D1 after every wake. */
export async function runOnboarding(env, payload, step, notify) {
  const userId = String(payload?.userId || '');
  for (let round = 0; round < ROUNDS; round += 1) {
    const complete = await step.do(`check ${round}`, async () => {
      const lifecycle = createAccountLifecycle({ db: env.DB, secret: env.IDENTITY_RECOVERY_HMAC_SECRET || env.VAULT_MASTER_KEY, sendEmail: async () => {} });
      return (await lifecycle.onboardingState(userId)).complete === true;
    });
    if (complete) {
      // No retries: a send that may have succeeded must not be repeated.
      await step.do('notify', { retries: { limit: 0, delay: '1 second' } }, () => notify(env, userId));
      return { complete: true };
    }
    try {
      await step.waitForEvent(`progress ${round}`, { type: 'progress', timeout: '30 days' });
    } catch { /* timed out: check again */ }
  }
  return { complete: false };
}

export async function sendOnboardingCompleted(env, userId) {
  const user = await env.DB.prepare('SELECT email, display_name FROM auth_users WHERE id = ?').bind(userId).first();
  const company = await env.DB.prepare("SELECT name, support_email FROM company WHERE support_email IS NOT NULL LIMIT 1").first();
  if (!user?.email || !company?.support_email) return { sent: false };
  const message = renderIdentityEmail({
    kind: 'onboarding_completed', brand: company.name, from: company.support_email, to: user.email, name: user.display_name,
  });
  const email = createCloudflareEmailAdapter({ sendEmail: ({ message: out }) => env.EMAIL.send(out) });
  await email.send({ message, meta: { purpose: 'identity' } });
  return { sent: true };
}

/** Start the user's instance if needed, then wake it. */
export async function signalOnboarding(env, userId) {
  if (!env?.ONBOARDING_WORKFLOW) return;
  const id = `onboarding-${userId}`.slice(0, 100);
  try { await env.ONBOARDING_WORKFLOW.create({ id, params: { userId } }); } catch { /* already exists */ }
  const instance = await env.ONBOARDING_WORKFLOW.get(id);
  await instance.sendEvent({ type: 'progress', payload: {} });
}
