import { resolveAccountAuthority } from '../lib/auth.js';
import { createAuthorizedAgentControlClient } from '../acp/client.js';
import { createSpendController } from './spend-control.js';
import { createLocalSession, updateSessionSpend } from '../lib/local-sessions.js';

export async function createCliSpendController(state, { authorityLoader = resolveAccountAuthority, clientFactory = createAuthorizedAgentControlClient } = {}) {
  const authority = await authorityLoader({ home: state.home, env: process.env });
  if (authority?.error) throw new Error(`spend_policy_auth_failed:${authority.error}`);
  // Independent, unauthenticated SDK use has no AgentSam account policy.
  if (!authority?.value) return null;
  const client = await clientFactory({ token: authority.value, ...(authority.session?.host_origin ? { url: authority.session.host_origin } : {}) });
  let accountId = state.expectedAccount || authority.session?.account_id || null;
  const loadPolicy = async () => {
    const result = await client.request('/v1/spend-policy', { redirect: 'error' });
    if (result?.ok !== true || !result.account_id || (accountId && result.account_id !== accountId)) throw new Error('spend_policy_account_mismatch');
    accountId = result.account_id;
    return result.policy;
  };
  let session = state.session;
  return createSpendController({
    loadPolicy,
    async reserve(units, limit, request) {
      if (state.acpRunId) {
        const receipt = await client.request(`/v1/runs/${encodeURIComponent(state.acpRunId)}/spend/reserve`, { method: 'POST', redirect: 'error', body: JSON.stringify(request) });
        if (receipt?.ok !== true || !Number.isSafeInteger(receipt.units) || receipt.units < units) throw new Error('spend_reservation_unverified');
        return { units: receipt.units, remote: true };
      }
      if (!session) session = createLocalSession({ cwd: state.cwd, project_root: state.projectRoot }, { projectRoot: state.projectRoot, home: state.home });
      updateSessionSpend(session, { delta: units, limit, reserve: true });
      return { units };
    },
    settle(reservation, actualUnits) {
      // Hosted reservations remain held for the life of the run tree. The
      // untrusted client cannot release money based on self-reported usage.
      if (reservation.remote) return;
      updateSessionSpend(session, { delta: actualUnits - reservation.units }); },
  });
}
