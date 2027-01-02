import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveManagedAppServer } from './machine-runtime.js';

// A source checkout runs what it just built; an install runs the managed,
// verified runtime. The path comes from this package, never from cwd or PATH.
export function locateAppServer({ resolveManaged = resolveManagedAppServer, exists = fs.existsSync } = {}) {
  for (const profile of ['release', 'debug']) {
    const built = fileURLToPath(new URL(`../../native/agentsam-machine/target/${profile}/agentsam-app-server`, import.meta.url));
    if (exists(built)) return built;
  }
  const managed = resolveManaged({ env: process.env });
  return managed?.available ? managed.path : null;
}

export async function runAppServer(args, options = {}) {
  const binary = locateAppServer(options);
  if (!binary) {
    console.error('agentsam app-server: the native runtime is not installed. From a source checkout run:\n'
      + '  cargo build -p agentsam-app-server --release --manifest-path native/agentsam-machine/Cargo.toml');
    return 1;
  }
  const child = spawn(binary, args, { stdio: 'inherit' });
  const forward = ['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => {
    const handler = () => child.kill(signal);
    process.on(signal, handler);
    return [signal, handler];
  });
  try {
    return await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (code, signal) => resolve(signal ? 1 : code));
    });
  } finally {
    for (const [signal, handler] of forward) process.off(signal, handler);
  }
}
