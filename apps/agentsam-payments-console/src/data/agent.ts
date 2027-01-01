import { fetchStripeSignature } from '@stripe/ui-extension-sdk/utils';
import type { ExtensionContextValue } from '@stripe/ui-extension-sdk/context';

export interface AgentStatus {
  linked: boolean;
  balance_cents?: number;
}
export interface AgentAnswer {
  answer: string;
  charged_cents: number;
  balance_cents: number;
}
export interface AgentClient {
  status(): Promise<AgentStatus>;
  link(code: string): Promise<AgentStatus>;
  unlink(): Promise<AgentStatus>;
  ask(question: string, context: unknown, requestId: string): Promise<AgentAnswer>;
}

const MESSAGES: Record<string, string> = {
  link_code_invalid: 'That code is wrong or has expired. Create a new one in AgentSam.',
  link_code_used: 'That code was already used. Create a new one in AgentSam.',
  insufficient_credits: 'Not enough credits. Add more in AgentSam under Settings, Usage.',
  not_linked: 'Connect your AgentSam account first.',
  not_configured: 'AgentSam is not set up for this app yet.',
  agent_not_configured: 'AgentSam is not set up for this app yet.',
};

/** Null when the manifest names no AgentSam backend (`AGENTSAM_API`). */
export function getAgent(context: ExtensionContextValue): AgentClient | null {
  const base = (context.environment.constants as { AGENTSAM_API?: string } | undefined)?.AGENTSAM_API;
  if (!base) return null;

  async function call<T>(action: string, data: Record<string, unknown> = {}): Promise<T> {
    // Stripe signs this payload plus the user and account, in this order.
    const payload = { action, ...data };
    const response = await fetch(`${base}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': await fetchStripeSignature(payload) },
      body: JSON.stringify({ ...payload, user_id: context.userContext.id, account_id: context.userContext.account.id }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) throw new Error(MESSAGES[body.error ?? ''] ?? 'AgentSam could not be reached. Try again.');
    return body as T;
  }

  return {
    status: () => call('status'),
    link: (code) => call('link', { code }),
    unlink: () => call('unlink'),
    ask: (question, summary, requestId) => call('ask', { question, context: summary, request_id: requestId }),
  };
}
