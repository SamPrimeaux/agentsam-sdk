import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { runLocalDistribution } from './distribution.js';

export const LOCAL_DIAGNOSTIC_WORKFLOW_KEY = 'desktop-process-footprint';
const KEY = LOCAL_DIAGNOSTIC_WORKFLOW_KEY;
const FLOW = '.agentsam/workflows/' + KEY + '.json';
const SCRIPT = 'scripts/performance/desktop_process_footprint.py';

export async function runLocalWorkflow(argv, { root = process.cwd(), write = console.log } = {}) {
  const [verb = 'list', key, ...rest] = argv;
  if (key === 'ecosystem-evolution' && ['run','review','help'].includes(verb)) {
    const { runEvolutionWorkflow } = await import('./evolution.js');
    return runEvolutionWorkflow(argv, {root,write});
  }
  // Keep distribution CI's exact allowlist, detached checkout, and receipt
  // verifier separate from live-host diagnostics.
  if (verb === 'help' || argv.includes('--help')) {
    if (key !== KEY) {
      const code = await runLocalDistribution(argv, { root, write });
      write('Ecosystem observation: local review|run ecosystem-evolution [--base FULL_SHA] [--json]');
      write('Live macOS diagnostic: local review|run desktop-process-footprint [--duration SECONDS] [--interval SECONDS] [--phase idle|interactive] [--app PATH]');
      write('Verify diagnostic evidence: local verify <evidence-directory>');
      return code;
    }
  }
  let repo;
  try {
    repo = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return runLocalDistribution(argv, { root, write });
  }
  const flowPath = path.join(repo, FLOW);
  if (verb === 'list') {
    const code = await runLocalDistribution(argv, { root, write });
    if (code === 0 && fs.existsSync(flowPath)) {
      write(KEY + ' · Installed desktop process footprint (macOS, live diagnostic) · 4 steps');
    }
    if (code === 0 && fs.existsSync(path.join(repo,'.agentsam/workflows/ecosystem-evolution.json'))) {
      write('ecosystem-evolution · Ecosystem evolution and delivery reconciliation · 5 steps');
    }
    return code;
  }
  const isDiagnostic = ['run', 'review'].includes(verb) && key === KEY;
  const verifyDirectory = verb === 'verify' && key && fs.existsSync(path.resolve(root, key, 'evidence.json'));
  if (!isDiagnostic && !verifyDirectory) return runLocalDistribution(argv, { root, write });
  if (!fs.existsSync(flowPath)) { write('Desktop footprint: workflow not found in this checkout'); return 2; }
  if (verb === 'review' && !rest.length) {
    write(fs.readFileSync(flowPath, 'utf8').trim());
    return 0;
  }
  if (verb === 'run' && process.platform !== 'darwin') { write('Desktop footprint: macOS required'); return 2; }
  const args = [path.join(repo, SCRIPT), verb, ...(verifyDirectory ? [path.resolve(root, key), ...rest] : rest)];
  return new Promise(resolve => {
    const child = spawn(process.platform === 'darwin' ? '/usr/bin/python3' : 'python3', ['-B', ...args], {
      cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], env: {
        PATH: process.env.PATH || '/usr/bin:/bin', HOME: process.env.HOME || '',
        LANG: 'C', LC_ALL: 'C',
      },
    });
    const interrupt = () => child.kill('SIGINT');
    process.once('SIGINT', interrupt);
    const cleanup = () => process.removeListener('SIGINT', interrupt);
    child.stdout.on('data', data => write(data.toString().trimEnd()));
    child.stderr.on('data', data => write(data.toString().trimEnd()));
    child.once('error', error => { cleanup(); write('Desktop footprint: ' + error.message); resolve(2); });
    child.once('close', code => { cleanup(); resolve(code ?? 1); });
  });
}
