import { resolveAccountAuthority } from '../lib/auth.js';
import { createAuthorizedAgentControlClient } from '../acp/client.js';
import { createSpendController } from './spend-control.js';
import { saveLocalSession } from '../lib/local-sessions.js';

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
  const loadModel = async (record) => {
    const result = await client.request(`/v1/spend-policy?model_key=${encodeURIComponent(record.model_key || record.provider_model_id)}`, { redirect: 'error' });
    return result?.ok === true ? result.model || null : null;
  };
  const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'timed_out']);
  // Only a newly-started standalone exec owns its root's completion. Interactive
  // and explicitly resumed sessions keep their existing spend root; hosted ACP
  // execution is finalized by its queue owner, never by the CLI.
  if (state.standaloneExec && !state.acpRunId) {
    state.finishStandaloneSpendRoot = async (status, errorCode) => {
      const id = state.hostedSpendRunId;
      if (!id) return null;
      const run = await client.getRun(id);
      if (!run || run.id !== id || (accountId && run.accountId !== accountId)) {
        throw new Error('spend_root_completion_unverified:' + id);
      }
      if (TERMINAL.has(run.status) || run.status === 'awaiting_approval' || run.status === 'waiting_child') return run;
      if (run.status !== 'running') throw new Error('spend_root_completion_unverified:' + id);
      const done = await client.complete(id, { status, ...(errorCode ? { error_code: errorCode } : {}) });
      if (!done || done.id !== id || !TERMINAL.has(done.status) || (accountId && done.accountId !== accountId)) {
        throw new Error('spend_root_completion_unverified:' + id);
      }
      return done;
    };
  }

  // One hosted client-driven run is this interactive session's spend root, so a
  // cap means the same thing on any machine, and any ACP child agents spawned
  // under it share the same ledger. A caller already running under an ACP run
  // uses that run. If the hosted session cannot be established the call fails:
  // spend never silently degrades to a per-machine ledger.
  // Controllers are rebuilt every turn, so the root lives on the shell state (and
  // on the saved session, so a resumed session keeps the same cap).
  async function sessionRoot() {
    if (state.acpRunId) return state.acpRunId;
    if (state.hostedSpendRunId) return state.hostedSpendRunId;
    const known = state.session?.hosted_spend_run_id;
    if (known) {
      const run = await client.getRun(known).catch(() => null);
      if (run && !TERMINAL.has(run.status)) return (state.hostedSpendRunId = known);
    }
    let started;
    try {
      started = await client.start({ client_driven: true, source_client: 'agentsam-cli', surface: 'cli', mode: 'agent', objective: state.standaloneExec ? 'Standalone AgentSam CLI execution' : 'Interactive AgentSam CLI session' });
    } catch (error) {
      throw new Error(`spend_hosted_session_unavailable:${error?.code || error?.message || 'unknown'}`);
    }
    if (!started?.run_id) throw new Error('spend_hosted_session_unavailable:no_run_id');
    state.hostedSpendRunId = started.run_id;
    if (state.session) state.session = saveLocalSession({ ...state.session, hosted_spend_run_id: started.run_id }, { projectRoot: state.projectRoot, home: state.home });
    return started.run_id;
  }
  return createSpendController({
    loadPolicy,
    loadModel,
    async reserve(units, limit, request) {
      const runId = await sessionRoot();
      const receipt = await client.reserveSpend(runId, request);
      // The server prices and enforces the reservation, so its figure stands even when
      // this client's reference price differs.
      if (receipt?.ok !== true || !Number.isSafeInteger(receipt.units) || receipt.units < 0) throw new Error('spend_reservation_unverified');
      return { units: receipt.units, remote: true, run_id: runId, reservation_id: receipt.reservation_id, ledger: receipt.ledger };
    },
    async record(reservation, observed) {
      if (!reservation?.reservation_id) return null;
      return client.recordSpend(reservation.run_id, { ...observed, reservation_id: reservation.reservation_id });
    },
    // Hosted reservations stay held for the life of the run tree: the untrusted
    // client cannot release money based on self-reported usage.
    settle() {},
  });
}
