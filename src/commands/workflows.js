/**
 * agentsam workflows — see, create, review and edit your workflows, and watch their runs.
 * Same workflows as the canvas in Local Studio (Work → Workflows).
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processError } from '../../packages/agentsam-errors/src/cli.js';
import { studioRequest } from '../remote-control/studio-client.js';

const BASE = '/api/work/workflows';

export const WORKFLOWS_HELP = `
  Agent Sam · workflows

  See them
    agentsam workflows list [--all]       Your workflows (--all adds retired ones)
    agentsam workflows review <name>      What a workflow does, step by step, and anything wrong with it
    agentsam workflows runs [name]        Recent runs and whether they worked

  Project-local workflows
    agentsam workflows local list
    agentsam workflows local review <distribution-name>
    agentsam workflows local run <distribution-name>
    agentsam workflows local verify <receipt.json>
    agentsam workflows local run ecosystem-evolution [--base FULL_SHA] [--json]
    agentsam workflows local run desktop-process-footprint [--duration 60] [--phase idle|interactive]
    agentsam workflows local verify <footprint-evidence-directory>

  Change them
    agentsam workflows create <name>      Start a new draft  (--from steps.json or --template agent-trace-evaluation|superbash-job)
    agentsam workflows edit <name>        Open it in your editor; saving updates the draft
    agentsam workflows edit <name> --rename "New name" --describe "What it is for"

  <name> can be the workflow's name, its key, or its id (wf_…).
  Only drafts can be edited. Add --json to any command for machine-readable output.
`;

const line = (write, v = '') => write(`${v}\n`);
const slug = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

export function ago(unixSeconds, now = Date.now()) {
  if (!unixSeconds) return '—';
  const s = Math.max(0, Math.floor(now / 1000 - unixSeconds));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

const STATE_WORDS = { draft: 'draft', active: 'active', disabled: 'turned off', retired: 'retired' };
const RUN_WORDS = { queued: 'waiting to start', running: 'running', waiting: 'paused, waiting', completed: 'worked', failed: 'FAILED', cancelled: 'cancelled', timed_out: 'TIMED OUT' };

/** Follow the steps from the entry point. Returns ordered steps and plain-language problems. */
export function reviewWorkflow(wf) {
  const nodes = wf.nodes || [];
  const edges = wf.edges || [];
  const byKey = new Map(nodes.map((n) => [n.nodeKey, n]));
  const problems = [];
  const order = [];
  if (!nodes.length) problems.push('It has no steps yet.');
  else if (!wf.entryNodeKey || !byKey.has(wf.entryNodeKey)) problems.push('No starting step is chosen, so it cannot run.');
  const seen = new Set();
  const queue = wf.entryNodeKey && byKey.has(wf.entryNodeKey) ? [wf.entryNodeKey] : [];
  while (queue.length) {
    const key = queue.shift();
    if (seen.has(key)) continue;
    seen.add(key);
    order.push(byKey.get(key));
    for (const e of edges.filter((x) => x.fromNodeKey === key).sort((a, b) => a.priority - b.priority)) queue.push(e.toNodeKey);
  }
  for (const n of nodes) {
    if (queue.length === 0 && wf.entryNodeKey && !seen.has(n.nodeKey)) problems.push(`Step "${n.title}" is never reached.`);
    const leaves = !edges.some((e) => e.fromNodeKey === n.nodeKey);
    if (leaves && n.kind !== 'output' && seen.has(n.nodeKey)) problems.push(`Step "${n.title}" leads nowhere and is not an output step.`);
  }
  return { steps: order, problems };
}

export function resolveWorkflow(list, query) {
  const q = String(query || '').trim();
  if (!q) return { error: 'Which workflow? Give its name, e.g. agentsam workflows review "Nightly deploy"' };
  const lower = q.toLowerCase();
  const exact = list.filter((w) => w.id === q || w.workflowKey === q);
  const matches = exact.length ? exact : list.filter((w) => String(w.displayName).toLowerCase() === lower);
  const loose = matches.length ? matches : list.filter((w) => String(w.displayName).toLowerCase().includes(lower));
  if (loose.length === 1) return { workflow: loose[0] };
  if (!loose.length) return { error: `No workflow matches "${q}". See them with: agentsam workflows list --all` };
  return { error: `More than one matches "${q}": ${loose.map((w) => `${w.displayName} (${w.id})`).join(', ')}. Use the id.` };
}

function openInEditor(text, env) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-wf-')), 'workflow.json');
  fs.writeFileSync(file, text, { mode: 0o600 });
  const editor = env.VISUAL || env.EDITOR || 'nano';
  const [cmd, ...args] = editor.split(/\s+/);
  const result = spawnSync(cmd, [...args, file], { stdio: 'inherit' });
  if (result.error) throw processError(`Could not open your editor ("${editor}"). Set EDITOR, or use: agentsam workflows edit <name> --file changed.json`);
  const out = fs.readFileSync(file, 'utf8');
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  return out;
}

function flags(args) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const [k, inline] = a.slice(2).split('=');
    out[k] = ['all', 'json'].includes(k) ? true : (inline ?? args[++i]);
  }
  return out;
}

function printRuns(write, runs) {
  if (!runs.length) { line(write, '  No runs yet.'); return; }
  for (const r of runs) {
    const detail = r.status === 'failed' && r.error?.message ? ` — ${r.error.message}` : '';
    line(write, `  ${ago(r.createdAt).padEnd(10)} ${String(r.workflowName || r.workflowId).slice(0, 32).padEnd(32)} ${RUN_WORDS[r.status] || r.status}${detail}`);
  }
}

export async function runWorkflows(argv = [], options = {}) {
  const write = options.write || ((v) => process.stdout.write(v));
  const env = options.env || process.env;
  if (argv[0] === 'local') {
    const { runLocalWorkflow } = await import('../workflows/local.js');
    return runLocalWorkflow(argv.slice(1), { root: options.cwd || process.cwd(), write: v => write(v + '\n') });
  }
  const f = flags(argv);
  const sub = f._[0] || 'list';
  const request = options.request || ((p, o) => studioRequest(p, { env, home: options.home, fetchImpl: options.fetch, ...o }));
  if (argv.includes('--help') || argv.includes('-h') || sub === 'help') { write(WORKFLOWS_HELP); return 0; }

  try {
    if (sub === 'list') {
      const every = await request(`${BASE}?lifecycle=all`);
      const rank = { active: 0, draft: 1, disabled: 2, retired: 3 };
      const list = every.filter((w) => f.all || w.lifecycle !== 'retired').sort((x, y) => (rank[x.lifecycle] ?? 4) - (rank[y.lifecycle] ?? 4));
      const hidden = every.length - list.length;
      const hiddenNote = `${hidden} retired not shown. See everything: agentsam workflows list --all`;
      if (f.json) { write(`${JSON.stringify(list, null, 2)}\n`); return 0; }
      if (!list.length) { line(write, hidden ? `  Nothing active or in draft. ${hiddenNote}` : '  You have no workflows yet. Start one: agentsam workflows create "My workflow"'); return 0; }
      line(write, '');
      for (const w of list) line(write, `  ${String(w.displayName).slice(0, 34).padEnd(34)} ${(STATE_WORDS[w.lifecycle] || w.lifecycle).padEnd(10)} ${String(w.nodes.length).padStart(2)} steps   changed ${ago(w.updatedAt)}  ${w.id}`);
      const counts = list.reduce((all, w) => ({ ...all, [w.lifecycle]: (all[w.lifecycle] || 0) + 1 }), {});
      line(write, `\n  ${Object.entries(counts).map(([state, n]) => `${n} ${STATE_WORDS[state] || state}`).join(' · ')}`);
      if (hidden) line(write, `  ${hiddenNote}`);
      line(write, '  Look closer: agentsam workflows review "<name>"');
      return 0;
    }

    if (sub === 'runs') {
      let workflowId = '';
      if (f._[1]) {
        const { workflow, error } = resolveWorkflow(await request(`${BASE}?lifecycle=all`), f._.slice(1).join(' '));
        if (error) { line(write, `  ${error}`); return 1; }
        workflowId = workflow.id;
      }
      const runs = await request(`${BASE}/runs?limit=${Number(f.limit) || 20}${workflowId ? `&workflow_id=${workflowId}` : ''}`);
      if (f.json) { write(`${JSON.stringify(runs, null, 2)}\n`); return 0; }
      line(write, ''); printRuns(write, runs); return 0;
    }

    if (sub === 'review') {
      const { workflow, error } = resolveWorkflow(await request(`${BASE}?lifecycle=all`), f._.slice(1).join(' '));
      if (error) { line(write, `  ${error}`); return 1; }
      const review = reviewWorkflow(workflow);
      const runs = await request(`${BASE}/runs?limit=5&workflow_id=${workflow.id}`);
      if (f.json) { write(`${JSON.stringify({ workflow, ...review, runs }, null, 2)}\n`); return 0; }
      line(write, `\n  ${workflow.displayName}  ·  ${STATE_WORDS[workflow.lifecycle] || workflow.lifecycle}  ·  revision ${workflow.revision}`);
      if (workflow.description) line(write, `  ${workflow.description}`);
      line(write, '\n  Steps, in the order they run');
      review.steps.forEach((n, i) => line(write, `    ${i + 1}. ${n.title}  (${n.kind}${n.capabilityKey ? `: ${n.capabilityKey}` : ''})${n.description ? ` — ${n.description}` : ''}`));
      if (!review.steps.length) line(write, '    (none)');
      line(write, review.problems.length ? '\n  Needs attention' : '\n  ✓ Nothing wrong found.');
      for (const p of review.problems) line(write, `    • ${p}`);
      line(write, '\n  Recent runs'); printRuns(write, runs);
      if (workflow.lifecycle === 'draft') line(write, `\n  Change it: agentsam workflows edit "${workflow.displayName}"`);
      return 0;
    }

    if (sub === 'create') {
      const name = f._.slice(1).join(' ').trim();
      if (!name) { line(write, '  Give it a name: agentsam workflows create "Nightly deploy"'); return 1; }
      let start = {};
      if (f.template && f.from) { line(write, '  Choose either --template or --from.'); return 1; }
      if (f.template) {
        if (!['agent-trace-evaluation', 'superbash-job'].includes(f.template)) { line(write, '  Unknown template. Available: agent-trace-evaluation, superbash-job'); return 1; }
        start = JSON.parse(fs.readFileSync(new URL('../../templates/workflows/' + f.template + '.json', import.meta.url), 'utf8'));
        const existing = await request(BASE + '?lifecycle=all');
        if (existing.some(w => w.workflowKey === slug(name))) {
          line(write, '  A workflow with this key already exists. Review that workflow or use another name.');
          return 1;
        }
      }
      if (f.from) {
        try { start = JSON.parse(fs.readFileSync(path.resolve(f.from), 'utf8')); } catch (e) { line(write, `  Could not read ${f.from}: ${e.message}`); return 1; }
      }
      const graph = {
        nodes: [], edges: [], ...start,
        id: `wf_${randomBytes(8).toString('hex')}`, revision: 0, workflowKey: slug(name), displayName: name,
        description: f.describe ?? start.description ?? null,
      };
      const saved = await request(BASE, { method: 'PUT', body: graph });
      if (f.json) { write(`${JSON.stringify(saved, null, 2)}\n`); return 0; }
      line(write, `  ✓ Created draft "${name}" (${graph.id}).`);
      line(write, `  Add steps: agentsam workflows edit "${name}"   or build it on the canvas in Local Studio.`);
      return 0;
    }

    if (sub === 'edit') {
      const list = await request(`${BASE}?lifecycle=all`);
      const { workflow, error } = resolveWorkflow(list, f._.slice(1).join(' '));
      if (error) { line(write, `  ${error}`); return 1; }
      if (workflow.lifecycle !== 'draft') { line(write, `  "${workflow.displayName}" is ${STATE_WORDS[workflow.lifecycle] || workflow.lifecycle}, and only drafts can be edited.`); return 1; }
      const { accountId, scopeType, lifecycle, ui, ...editable } = workflow;
      let next;
      if (f.rename !== undefined || f.describe !== undefined) {
        next = { ...editable, ...(f.rename !== undefined ? { displayName: f.rename } : {}), ...(f.describe !== undefined ? { description: f.describe } : {}) };
      } else {
        const text = f.file ? fs.readFileSync(path.resolve(f.file), 'utf8') : (options.editor || openInEditor)(`${JSON.stringify(editable, null, 2)}\n`, env);
        try { next = JSON.parse(text); } catch (e) { line(write, `  That is not valid JSON, so nothing was saved: ${e.message}`); return 1; }
      }
      if (JSON.stringify(next) === JSON.stringify(editable)) { line(write, '  No changes.'); return 0; }
      next.id = workflow.id; next.revision = workflow.revision; next.ui = ui;
      const saved = await request(BASE, { method: 'PUT', body: next });
      if (f.json) { write(`${JSON.stringify(saved, null, 2)}\n`); return 0; }
      line(write, `  ✓ Saved "${next.displayName}".`);
      const problems = reviewWorkflow(next).problems;
      for (const p of problems) line(write, `  • ${p}`);
      return 0;
    }

    line(write, `  I don't know "${sub}".`); write(WORKFLOWS_HELP);
    return 1;
  } catch (error) {
    line(write, `  ✕ ${error.message}`);
    return error.status === 409 ? 1 : 2;
  }
}
