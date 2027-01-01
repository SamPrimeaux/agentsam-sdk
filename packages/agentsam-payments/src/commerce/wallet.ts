import Link, { getDuplicateSpendRequest, type SpendRequest, type SourcesPage, type TransactionsPage, type BalancesPage } from '@stripe/link-sdk';
import { CommerceError, LINK_SCOPES, type LinkGrant, type FinancialAction } from './oauth.js';

/** Provider-neutral agent purchase proposal, never an instruction to move money. */
export interface SpendProposal {
  idempotencyKey: string;
  amount: number;
  currency: string;
  merchantName: string;
  merchantUrl: string;
  description: string;
  networkId?: string;
}
export interface SpendReceipt {
  id: string;
  status: string;
  amount: number | null;
  currency: string | null;
  approvalUrl: string | null;
  actionUrl: string | null;
  expiresAt: string | null;
}
export interface AgentWalletProvider {
  readonly id: string;
  proposeSpend(proposal: SpendProposal): Promise<SpendReceipt>;
  getSpend(id: string): Promise<SpendReceipt>;
  cancelSpend(id: string): Promise<SpendReceipt>;
}
function httpsUrl(value: unknown) {
  if (typeof value !== 'string') return null;
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch { return null; }
}
function providerApprovalUrl(value: unknown) {
  const safe = httpsUrl(value);
  if (!safe) return null;
  const host = new URL(safe).hostname;
  return host === 'link.com' || host.endsWith('.link.com') || host === 'stripe.com' || host.endsWith('.stripe.com') ? safe : null;
}
function receipt(row: SpendRequest): SpendReceipt {
  return { id: row.id, status: row.status, amount: row.amount ?? null, currency: row.currency ?? null,
    approvalUrl: providerApprovalUrl(row.approval_url ?? (row as SpendRequest & { approval_link?: string }).approval_link),
    actionUrl: providerApprovalUrl(row.status_details?.requires_action?.next_action?.action_url ?? row.status_details?.failed?.next_action?.action_url),
    expiresAt: row.expires_at ?? null };
}
function requireScope(grant: LinkGrant, scope: string, action?: FinancialAction) {
  if (!grant.scopes.includes(scope) || (action && !grant.financialActions.includes(action))) throw new CommerceError('link_consent_required', 403);
}
function validId(id: string) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new CommerceError('link_resource_id_invalid');
  return id;
}
function limited(value: unknown, max: number) {
  return typeof value === 'string' && !!value.trim() && value.length <= max;
}
export function validateProposal(p: SpendProposal) {
  if (!p || !limited(p.idempotencyKey, 128) || !/^[A-Za-z0-9_-]+$/.test(p.idempotencyKey) ||
      !Number.isSafeInteger(p.amount) || p.amount <= 0 || !/^(usd|cad)$/.test(p.currency) ||
      !limited(p.merchantName, 200) || !limited(p.description, 1000) || p.description.trim().length < 100 || !httpsUrl(p.merchantUrl) ||
      (p.networkId !== undefined && !limited(p.networkId, 200))) throw new CommerceError('link_spend_invalid');
}
type WalletResources = {
  spendRequests: { create(params: object): Promise<SpendRequest>; retrieve(id: string): Promise<SpendRequest | null>; cancel(id: string): Promise<SpendRequest>; requestApproval(id: string): Promise<{id: string; approval_url: string}> };
  sources: { list(params: object): Promise<SourcesPage> };
  balances: { list(params: object): Promise<BalancesPage> };
  transactions: { list(params: object): Promise<TransactionsPage> };
};
export function createLinkSdk(accessToken: string, fetchImpl = fetch) {
  // Restrict provider traffic to Link's documented HTTPS API; never follow a redirect with a customer token.
  return new Link({ accessToken, fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== 'https://api.link.com') throw new CommerceError('link_provider_origin_invalid', 502);
    return fetchImpl(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
  } });
}
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (error) {
    if (error instanceof CommerceError) throw error;
    const e = error as { status?: number; code?: string };
    if (e.status === 202 || e.code === 'external_data_retrieval_pending') throw new CommerceError('link_data_pending', 202);
    if (e.status === 401) throw new CommerceError('link_reconnect_required', 401);
    if (e.status === 403) throw new CommerceError('link_consent_required', 403);
    if (e.status === 404) throw new CommerceError('link_resource_not_found', 404);
    if (e.status === 429) throw new CommerceError('link_rate_limited', 429);
    throw new CommerceError('link_provider_unavailable', 502);
  }
}
export interface FinancialPageQuery { limit?: number; cursor?: string; sources?: string[]; }
export interface TransactionQuery extends FinancialPageQuery { origin: 'link' | 'external_connection'; startDate: string; endDate: string; }
function page(q: FinancialPageQuery) {
  const limit = q.limit ?? 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new CommerceError('link_page_invalid');
  return { limit, ...(q.cursor === undefined ? {} : { starting_after: validId(q.cursor) }) };
}
function selectedSources(q: FinancialPageQuery) {
  if (!Array.isArray(q.sources) || !q.sources.length || q.sources.length > 25) throw new CommerceError('link_source_selection_required');
  return [...new Set(q.sources.map(validId))];
}
function date(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) throw new CommerceError('link_date_invalid');
  return value;
}
export function createLinkWallet(grant: LinkGrant, options: { mode: 'test' | 'live'; sdk?: WalletResources; fetchImpl?: typeof fetch }) {
  const sdk: WalletResources = options.sdk ?? createLinkSdk(grant.access_token, options.fetchImpl);
  return {
    id: 'stripe-link' as const,
    async proposeSpend(proposal: SpendProposal): Promise<SpendReceipt> {
      requireScope(grant, LINK_SCOPES.spend);
      validateProposal(proposal);
      // No delegated autoapproval or custom approval evidence from an agent. Link owns customer approval.
      const params = {
        idempotency_key: proposal.idempotencyKey, amount: proposal.amount, currency: proposal.currency,
        merchant_name: proposal.merchantName, merchant_url: proposal.merchantUrl, context: proposal.description,
        credential_type: proposal.networkId ? 'shared_payment_token' as const : 'card' as const,
        ...(proposal.networkId ? { network_id: proposal.networkId } : {}),
        request_approval: true, test: options.mode !== 'live',
      };
      return guarded(async () => {
        try {
          const created = await sdk.spendRequests.create(params);
          if (created.status === 'created') {
            const approval = await sdk.spendRequests.requestApproval(created.id);
            return { ...receipt(created), status: 'pending_approval', approvalUrl: providerApprovalUrl(approval.approval_url) };
          }
          return receipt(created);
        }
        catch (error) {
          const duplicate = getDuplicateSpendRequest(error);
          if (duplicate && duplicate.amount === proposal.amount && duplicate.currency === proposal.currency &&
              duplicate.merchant_url === proposal.merchantUrl && duplicate.context === proposal.description &&
              duplicate.merchant_name === proposal.merchantName && (duplicate.network_id ?? undefined) === proposal.networkId) {
            if (duplicate.status === 'created') {
              const approval = await sdk.spendRequests.requestApproval(duplicate.id);
              return { ...receipt(duplicate), status: 'pending_approval', approvalUrl: providerApprovalUrl(approval.approval_url) };
            }
            return receipt(duplicate);
          }
          if (duplicate) throw new CommerceError('link_idempotency_conflict', 409);
          throw error;
        }
      });
    },
    async getSpend(id: string): Promise<SpendReceipt> {
      requireScope(grant, LINK_SCOPES.spend);
      const row = await guarded(() => sdk.spendRequests.retrieve(validId(id)));
      if (!row) throw new CommerceError('link_resource_not_found', 404);
      return receipt(row);
    },
    async cancelSpend(id: string): Promise<SpendReceipt> {
      requireScope(grant, LINK_SCOPES.spend);
      return guarded(async () => receipt(await sdk.spendRequests.cancel(validId(id))));
    },
    async listSources(q: FinancialPageQuery = {}) {
      requireScope(grant, LINK_SCOPES.sources, 'read_source_details');
      const result: SourcesPage = await guarded(() => sdk.sources.list(page(q)));
      return { items: result.data.map(s => ({ id: s.id ?? null, name: s.name ?? null, type: s.type ?? null,
        last4: typeof s.bank_account?.last4 === 'string' ? s.bank_account.last4 : typeof s.card?.last4 === 'string' ? s.card.last4 : null,
        grantedActions: s.granted_actions ?? [] })), hasMore: result.has_more === true };
    },
    async listBalances(q: FinancialPageQuery) {
      requireScope(grant, LINK_SCOPES.balances, 'read_balances');
      const result: BalancesPage = await guarded(() => sdk.balances.list({ ...page(q), sources: selectedSources(q) }));
      return { items: result.data.map(b => ({ sourceId: b.source_id, type: b.type, current: b.current, currency: b.currency, asOf: b.as_of,
        available: b.cash?.available ?? null, used: b.credit?.used ?? null })), hasMore: result.has_more === true };
    },
    async listTransactions(q: TransactionQuery) {
      if (q.origin !== 'link' && q.origin !== 'external_connection') throw new CommerceError('link_transaction_origin_required');
      requireScope(grant, LINK_SCOPES.transactions, q.origin === 'link' ? 'read_link_transactions' : 'read_external_transactions');
      const startDate = date(q.startDate), endDate = date(q.endDate);
      if (startDate > endDate) throw new CommerceError('link_date_invalid');
      const result: TransactionsPage = await guarded(() => sdk.transactions.list({ ...page(q), start_date: startDate, end_date: endDate,
        origin: q.origin, ...(q.origin === 'external_connection' ? { sources: selectedSources(q) } : {}) }));
      return { items: result.data.map(t => ({ id: t.id, sourceId: t.source_id, amount: t.amount, currency: t.currency,
        date: t.created_date, description: t.description, origin: t.origin, category: t.category, status: t.status })), hasMore: result.has_more === true };
    },
  } satisfies AgentWalletProvider & Record<string, unknown>;
}
