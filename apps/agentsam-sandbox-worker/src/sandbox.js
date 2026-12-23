/**
 * One Durable Object per account sandbox. The object owns the container
 * lifecycle: it starts the image on first exec/terminal, keeps tmux
 * sessions alive across socket detaches, and stops the container after an
 * inactivity window. `@cloudflare/sandbox` (1.x) provides the Files API
 * over the running container; exec/PTY use the Container API directly,
 * which is the 1.x contract (the 0.x getSandbox() API is gone).
 */
import { DurableObject } from 'cloudflare:workers';
import { Files } from '@cloudflare/sandbox';
import { workspacePath } from './handler.js';
import { clampTerminalSize, parseTerminalClientFrame, sanitizeTerminalSession } from './terminal.js';

const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_OUTPUT_BYTES = 1_000_000;

export class AgentSamSandbox extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
    }
  }

  get container() {
    const container = this.ctx.container;
    if (!container) {
      throw Object.assign(new Error('sandbox_container_not_configured'), {
        code: 'sandbox_container_not_configured', status: 503,
      });
    }
    return container;
  }

  async ensureRunning() {
    const container = this.container;
    if (!container.running) {
      container.start({
        image: container.images.sandbox,
        // Dev sandboxes need package registries and git remotes; no account
        // credential ever enters the container, and the deployer can turn
        // egress off with SANDBOX_ENABLE_INTERNET=false.
        enableInternet: String(this.env.SANDBOX_ENABLE_INTERNET || 'true').toLowerCase() !== 'false',
      });
      await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
    }
    return container;
  }

  /** Capability probe only — health never starts (or bills) a container. */
  async health() {
    const container = this.ctx.container;
    return {
      exec: Boolean(container),
      pty: Boolean(container),
      files: Boolean(container),
      container_configured: Boolean(container),
      container_running: Boolean(container?.running),
      image: 'sandbox',
    };
  }

  async exec({ argv, cwd = '/workspace', env = {}, timeoutMs = 60_000 }) {
    const container = await this.ensureRunning();
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const process = await container.exec(argv, {
        cwd,
        env: { TERM: 'xterm-256color', HOME: '/root', ...env },
        signal: abort.signal,
      });
      const { exitCode, stdout, stderr } = await process.output();
      const decode = (bytes) => new TextDecoder().decode(
        (bytes || new Uint8Array()).slice(0, MAX_OUTPUT_BYTES),
      );
      return {
        exitCode,
        stdout: decode(stdout),
        stderr: decode(stderr),
        truncated: (stdout?.length || 0) > MAX_OUTPUT_BYTES || (stderr?.length || 0) > MAX_OUTPUT_BYTES,
      };
    } catch (error) {
      if (abort.signal.aborted) {
        return { exitCode: 124, stdout: '', stderr: `sandbox exec timed out after ${timeoutMs}ms`, timedOut: true };
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async writeFile(path, content) {
    const container = await this.ensureRunning();
    await new Files(container).writeFile(path, content);
  }

  async readFile(path) {
    const container = await this.ensureRunning();
    const response = await new Files(container).readFile(path);
    const text = await response.text();
    return text.slice(0, MAX_OUTPUT_BYTES);
  }

  /** WebSocket PTY attached to a durable tmux session in the container. */
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/terminal') return new Response('Not found', { status: 404 });
    if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const session = sanitizeTerminalSession(url.searchParams.get('session'));
    const { cols, rows } = clampTerminalSize(url.searchParams.get('cols'), url.searchParams.get('rows'));
    const cwd = workspacePath(url.searchParams.get('cwd') || '/workspace') || '/workspace';
    const container = await this.ensureRunning();

    const abort = new AbortController();
    const tmux = await container.exec(
      ['tmux', 'new-session', '-A', '-s', session, '-c', cwd],
      { pty: { cols, rows }, env: { TERM: 'xterm-256color', HOME: '/root' }, cwd, signal: abort.signal },
    );

    const [client, server] = Object.values(new WebSocketPair());
    server.binaryType = 'arraybuffer';
    server.accept();
    server.send(JSON.stringify({
      type: 'session_attached', session_id: session, cwd, shell: '/bin/bash',
    }));

    const stdin = tmux.stdin.getWriter();
    let exited = false;
    const markExited = () => { exited = true; };
    tmux.exitCode.then(markExited, markExited);

    server.addEventListener('message', (event) => {
      try {
        const frame = parseTerminalClientFrame(event.data);
        if (frame.kind === 'resize') tmux.resize(frame.cols, frame.rows);
        else stdin.write(frame.bytes).catch(() => {});
      } catch { /* a bad frame must not kill the terminal */ }
    });
    server.addEventListener('close', () => {
      // Detach: stop this tmux client; the session and shell keep running.
      if (!exited) abort.abort();
    });

    const forward = async () => {
      for await (const chunk of tmux.stdout) server.send(chunk);
      server.send(JSON.stringify({ type: 'exit', exit_code: await tmux.exitCode }));
      server.close(1000, 'Terminal closed');
    };
    void forward().catch(() => {
      try { server.close(1011, 'Terminal output failed'); } catch { /* already closed */ }
    });

    return new Response(null, { status: 101, webSocket: client });
  }
}
