/**
 * Host-owned HTTP LSP transport.
 *
 * The IDE package owns Monaco/file surfaces and the provider-neutral
 * LspTransport interface only. Endpoint selection and the machine pairing
 * capability are app/runtime authority, so they live in Local Studio here
 * and are handed to the IDE as an opaque transport.
 */
import type { LspMessage, LspTransport } from '@inneranimalmedia/agentsam-ide/lsp';

export class HttpLspTransport implements LspTransport {
  constructor(private readonly endpoint: string, private readonly capability: string) {
    if (!endpoint || !capability) throw new Error('lsp_workspace_capability_required');
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      throw new Error('lsp_insecure_host_denied');
    }
  }
  private async call(action: string, data: Record<string, unknown>) {
    const u = new URL(`${this.endpoint.replace(/\/$/, '')}/v1/lsp/${action}`);
    if (action === 'poll') for (const [key, value] of Object.entries(data)) u.searchParams.set(key, String(value));
    const resp = await fetch(u.toString(), {
      method: action === 'poll' ? 'GET' : 'POST',
      headers: { 'x-agentsam-workspace-capability': this.capability, ...(action === 'poll' ? {} : { 'Content-Type': 'application/json' }) },
      ...(action === 'poll' ? {} : { body: JSON.stringify(data) }),
    });
    if (!resp.ok) throw new Error(`lsp_host_http_${resp.status}`);
    const result = await resp.json() as Record<string, unknown>;
    if (!result.ok) throw new Error(String(result.error || 'lsp_host_request_failed'));
    return result;
  }
  async start(language: string) { const r = await this.call('start', { language }); return { session_id: String(r.session_id) }; }
  async send(sessionId: string, message: LspMessage) { await this.call('send', { session_id: sessionId, message }); }
  async poll(sessionId: string, after: number) {
    const r = await this.call('poll', { session_id: sessionId, after });
    return { cursor: Number(r.cursor), running: Boolean(r.running), error: r.error ? String(r.error) : null, messages: r.messages as Array<{ seq: number; message: LspMessage }> };
  }
  async stop(sessionId: string) { await this.call('stop', { session_id: sessionId }); }
}
