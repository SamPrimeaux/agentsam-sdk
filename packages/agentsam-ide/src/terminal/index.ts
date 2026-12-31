/** Terminal attach contract — xterm host prefers agentsamd PTY. */

export type TerminalBackend = 'agentsamd_pty' | 'scratch_virtual';

export type TerminalBootBanner = {
  product: string;
  version: string;
  backend: TerminalBackend;
  listen?: string;
  lines: string[];
};

export function buildBootBanner(opts: {
  backend: TerminalBackend;
  version?: string;
  listen?: string;
}): TerminalBootBanner {
  const version = opts.version || '0.1.0';
  const lines =
    opts.backend === 'agentsamd_pty'
      ? [
          `AgentSam CLI v${version} · agentsamd PTY`,
          'Type help · agentsam setup (guided first-time setup, one step at a time)',
        ]
      : [
          `AgentSam CLI v${version} · Scratch (virtual)`,
          'agentsamd offline — local machine runtime unavailable',
          'Type help · agentsam setup when ready',
        ];
  return {
    product: 'AgentSam CLI',
    version,
    backend: opts.backend,
    listen: opts.listen,
    lines,
  };
}

/**
 * A terminal attaches to an authorized machine session, not to an editor project.
 * A project may supply the initial cwd, but must never grant host execution by
 * itself. The hosting service is responsible for authenticating the returned
 * WebSocket URL or native runtime capability before calling this function.
 */
export function canAttachAuthorizedTerminal(input: {
  hostedWebsocketUrl?: string | null;
  runtimeBaseUrl?: string | null;
  runtimeCapability?: string | null;
}): boolean {
  return Boolean(input.hostedWebsocketUrl?.trim()) ||
    (Boolean(input.runtimeBaseUrl?.trim()) && Boolean(input.runtimeCapability?.trim()));
}

/** Desktop uses its first-party daemon directly by default. Explicit remote,
 * container and sandbox targets use the account-authorized hosted connection
 * path, even on Desktop. Never substitute the local shell for those targets.
 */
export function usesHostedTerminalTransport(input: {
  hostedWeb: boolean;
  runtimeTransport?: 'native' | 'hosted';
  lane?: string;
  runtimeProviderId?: string;
  executionLocation?: string;
  isolationMode?: string;
}): boolean {
  if (input.hostedWeb || input.runtimeTransport === 'hosted') return true;
  const provider = input.runtimeProviderId?.trim().toLowerCase();
  return input.lane === 'remote' || input.lane === 'sandbox'
    || input.executionLocation === 'remote'
    || input.isolationMode === 'container' || input.isolationMode === 'sandbox'
    || Boolean(provider && provider !== 'agentsamd');
}

export const AGENTSAMD_DEFAULT_LISTEN = '127.0.0.1:18765';

export async function probeAgentsamd(listen = AGENTSAMD_DEFAULT_LISTEN): Promise<{
  ok: boolean;
  backend: TerminalBackend;
  body?: Record<string, unknown>;
}> {
  const url = `http://${listen.replace(/^https?:\/\//, '')}/health`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, backend: res.ok ? 'agentsamd_pty' : 'scratch_virtual', body };
  } catch {
    return { ok: false, backend: 'scratch_virtual' };
  }
}
