import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const git = (...args) => {
  const r = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8', timeout: 3000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  return { ok: r.status === 0, text: r.stdout || '', code: r.status };
};
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const envelope = JSON.parse(raw);
const head = git('rev-parse', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const status = git('status', '--porcelain=v1', '-z', '--untracked-files=normal');
if (![head, branch, status].every(x => x.ok)) throw new Error('source_checkpoint_unavailable');
const dirty = status.text.length > 0;
const evidence = { source_sha: head.text.trim(), branch: branch.text.trim(), dirty,
  verification_scope: 'git-source-checkpoint-only', full_ci_verified: false };
let output = { metadata: evidence };
if (envelope.hook === 'session_start') {
  output.additional_context = 'Source checkpoint: ' + evidence.branch + ' @ ' + evidence.source_sha + (dirty ? ' (dirty)' : ' (clean)') + '. CI has not been verified; do not publish or deploy from a dirty checkout.';
} else if (envelope.hook === 'agent_stop') {
  const unstaged = git('diff', '--check');
  const staged = git('diff', '--cached', '--check');
  evidence.diff_check = unstaged.ok && staged.ok ? 'passed' : 'failed_or_unavailable';
  if (evidence.diff_check !== 'passed') output.user_notification = 'Git diff check failed or was unavailable. Run git diff --check and git diff --cached --check; this is not a CI pass.';
} else if (envelope.hook === 'session_end') {
  output.session_summary = 'Source checkpoint: ' + evidence.source_sha + ' · ' + (dirty ? 'dirty' : 'clean') + ' · full CI not verified by this hook.';
} else {
  throw new Error('unsupported_source_checkpoint_event');
}
console.log(JSON.stringify(output));
