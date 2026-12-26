import { usageError } from '../errors/index.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildMerkleTree, saveSnapshot, readSnapshot, diffTrees, normalizePolicy } from '../../packages/agentsam-repository/src/merkle/index.js';
import { renderSummary, safeText } from '../ui/merkle/render.js';
import { runMerkleExplorer } from '../ui/merkle/explorer.js';
import { runMerklePersist } from './merkle-persist.js';

export function printMerkleHelp() {
  console.log(`
  agentsam merkle — deterministic file identity and a terminal explorer

  root [path]                 Compute the directory's Merkle root
  snapshot [path]             Save a manifest (default: <path>/.agentsam/merkle.json)
  verify <snapshot>           Check current files against a saved manifest
  diff <a> <b>                Compare two directories or snapshot files
  inspect [path]              Show every path and hash (also accepts a snapshot)
  checkpoint                  Snapshot locally; publish if your account has it on
                              (--enable | --disable | --status)
  persist <snapshot>          Publish via explicit operator-managed private storage
  explore [path]              Open the interactive tree explorer

  --out <file>                Snapshot destination
  --force                     Replace an existing snapshot file
  --persist                   Explicitly publish (requires --wrangler-config and --storage-account)
  --semantic                  Add agentsam-filemeta classification + AST metadata
  --root <path>               Verify a snapshot against a different directory
  --include <default-rule>    Include an ignored category, e.g. --include dist
  --exclude <path-or-name>    Ignore an additional name or relative subtree
  --interactive               Explore root/inspect/verify/diff interactively
  --json                      Machine-readable output; never opens the interactive explorer

  Examples:
    agentsam merkle root .
    agentsam merkle snapshot . --semantic --out .agentsam/merkle.json
    agentsam merkle verify .agentsam/merkle.json --interactive
    agentsam merkle diff ./mac-copy ./vm-copy --interactive
    agentsam merkle explore .

  Explorer: arrows or j/k to move; Enter/right to expand; left to collapse;
       c to filter changes; r to rescan; q/Esc/Ctrl+C to close.
  Exit codes: 0 success/match, 1 differences, 2 error, 130 interrupted scan.
  Includes/excludes are literal rules, not globs or .gitignore syntax.
`);
}

function parse(argv) {
  const [command, ...args] = argv;
  if (!['root', 'snapshot', 'verify', 'diff', 'inspect', 'explore', 'tui'].includes(command)) throw usageError(`Unknown Merkle command: ${command}`, { command: 'agentsam merkle', stage: 'validate' });
  const publicCommand = command === 'tui' ? 'explore' : command;
  const opts = { command: publicCommand, paths: [], include: [], exclude: [], tui: publicCommand === 'explore', json: false, force: false, semantic: false };
  let positionalOnly = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--' && !positionalOnly) { positionalOnly = true; continue; }
    if (positionalOnly || !arg.startsWith('-')) opts.paths.push(arg);
    else if (arg === '--interactive' || arg === '--tui') opts.tui = true;
    else if (['--json', '--force', '--semantic', '--persist'].includes(arg)) opts[arg.slice(2)] = true;
    else if (['--out', '--root', '--include', '--exclude', '--connection-id', '--runtime-lease-id', '--capture-kind', '--wrangler-config', '--storage-account'].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw usageError(`Missing value for ${arg}`, { command: 'agentsam merkle', stage: 'validate' });
      if (['--include', '--exclude'].includes(arg)) opts[arg.slice(2)].push(value);
      else if (arg === '--connection-id') opts.connectionId = value;
      else if (arg === '--runtime-lease-id') opts.runtimeLeaseId = value;
      else if (arg === '--capture-kind') opts.captureKind = value;
      else if (arg === '--wrangler-config') opts.wranglerConfig = value;
      else if (arg === '--storage-account') opts.storageAccount = value;
      else opts[arg.slice(2)] = value;
    } else throw usageError(`Unknown option: ${arg}`, { command: 'agentsam merkle', stage: 'validate' });
  }
  const count = command === 'diff' ? 2 : command === 'verify' ? 1 : 0;
  if (opts.paths.length > (count || 1) || (count && opts.paths.length !== count)) throw usageError(`Invalid arguments for ${command}; see agentsam merkle --help.`, { command: 'agentsam merkle', stage: 'validate' });
  if (!count && !opts.paths.length) opts.paths.push('.');
  if ((opts.out || opts.force) && command !== 'snapshot') throw usageError('--out and --force apply only to snapshot.', { command: 'agentsam merkle', stage: 'validate' });
  if (opts.persist && command !== 'snapshot') throw usageError('--persist applies only to snapshot.', { command: 'agentsam merkle', stage: 'validate' });
  if (opts.persist && (!opts.wranglerConfig || !opts.storageAccount)) throw usageError('--persist requires --wrangler-config and --storage-account', { command: 'agentsam merkle', stage: 'validate' });
  if (opts.root && command !== 'verify') throw usageError('--root applies only to verify.', { command: 'agentsam merkle', stage: 'validate' });
  if (command === 'snapshot' && opts.tui) throw usageError('Use inspect --interactive after saving a snapshot.', { command: 'agentsam merkle', stage: 'validate' });
  if (opts.semantic && !['root', 'snapshot', 'inspect'].includes(command)) throw usageError('--semantic applies only to root, snapshot, or inspect.', { command: 'agentsam merkle', stage: 'validate' });
  if (command === 'verify' && (opts.include.length || opts.exclude.length)) throw usageError('Verification uses the snapshot\'s saved ignore rules.', { command: 'agentsam merkle', stage: 'validate' });
  opts.policy = normalizePolicy(opts);
  return opts;
}

async function comparison(opts, progress) {
  const inputs = await Promise.all(opts.paths.map(async (target) => ({
    target, snapshot: (await fs.stat(target)).isDirectory() ? null : await readSnapshot(target),
  })));
  const baseline = inputs.find((input) => input.snapshot)?.snapshot;
  if (baseline && (opts.include.length || opts.exclude.length)) throw usageError('Snapshot comparisons use saved ignore rules; omit --include/--exclude.', { command: 'agentsam merkle', stage: 'validate' });
  const policy = baseline?.policy || opts.policy;
  const trees = [];
  for (const input of inputs) trees.push(input.snapshot || await buildMerkleTree(input.target, { ...progress, policy }));
  return { title: 'Merkle diff', before: trees[0], tree: trees[1], diff: diffTrees(...trees) };
}

export async function runMerkle(argv = []) {
  if (argv[0] === 'checkpoint') {
    const { runMerkleCheckpoint } = await import('./merkle-checkpoint.js');
    try { return await runMerkleCheckpoint(argv.slice(1)); }
    catch (error) { process.exitCode = 2; process.stderr.write(`Merkle checkpoint: ${safeText(error.message)}\n`); return null; }
  }
  if (argv[0] === 'persist') {
    try { return await runMerklePersist(argv.slice(1)); }
    catch (error) {
      process.exitCode = 2;
      process.stderr.write(argv.includes('--json') ? JSON.stringify({ error: error.message }) + '\n' : `Merkle persist: ${safeText(error.message)}\n`);
      return null;
    }
  }
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) { printMerkleHelp(); return; }
  let opts;
  try {
    opts = parse(argv);
    const load = async (progress = {}) => {
      const target = opts.paths[0];
      if (opts.command === 'verify') {
        const before = await readSnapshot(target);
        const tree = await buildMerkleTree(opts.root || before.rootPath, { ...progress, policy: before.policy });
        return { title: 'Merkle verification', before, tree, diff: diffTrees(before, tree) };
      }
      if (opts.command === 'diff') return comparison(opts, progress);
      if (opts.command === 'snapshot') {
        const { snapshot: tree, output } = await saveSnapshot(target, { ...progress, policy: opts.policy, out: opts.out, force: opts.force, semantic: opts.semantic });
        let persisted = null;
        if (opts.persist) {
          const persistArgs = [output];
          if (opts.wranglerConfig) persistArgs.push('--wrangler-config', opts.wranglerConfig);
          if (opts.storageAccount) persistArgs.push('--storage-account', opts.storageAccount);
          if (opts.captureKind) persistArgs.push('--capture-kind', opts.captureKind);
          else if (opts.connectionId || opts.runtimeLeaseId) persistArgs.push('--capture-kind', 'agent');
          if (opts.connectionId) persistArgs.push('--connection-id', opts.connectionId);
          if (opts.runtimeLeaseId) persistArgs.push('--runtime-lease-id', opts.runtimeLeaseId);
          persisted = await runMerklePersist(persistArgs, { quiet: true });
        }
        return { title: 'Merkle snapshot', tree, output, persisted };
      }
      const isSnapshot = ['inspect', 'explore'].includes(opts.command) && !(await fs.stat(target)).isDirectory();
      if (isSnapshot && (opts.include.length || opts.exclude.length)) throw usageError('Snapshot inspection uses saved ignore rules.', { command: 'agentsam merkle', stage: 'validate' });
      const tree = isSnapshot ? await readSnapshot(target) : await buildMerkleTree(target, { ...progress, policy: opts.policy, semantic: opts.semantic });
      return { title: isSnapshot ? 'Saved Merkle tree' : 'Merkle root', tree };
    };
    let result;
    if (opts.tui && !opts.json) result = await runMerkleExplorer(load, { title: path.resolve(opts.paths[0]) });
    else {
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once('SIGINT', stop); process.once('SIGTERM', stop);
      try { result = await load({ signal: controller.signal }); }
      finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
      if (opts.json) {
        const { rootPath, rootHash, stats, policy, policyHash, semantic } = result.tree;
        const semanticSummary = semantic ? { metadataRoot: semantic.rootHash, classifier: semantic.classifier, semanticStats: semantic.stats } : {};
        const value = result.diff ? { ...result.diff, rootPath, policy } : opts.command === 'snapshot' ? { ...result.tree, output: result.output, persisted: result.persisted }
          : opts.command === 'root' ? { rootPath, rootHash, stats, policy, policyHash, ...semanticSummary } : result.tree;
        process.stdout.write(JSON.stringify(value, null, 2) + '\n');
      } else process.stdout.write(renderSummary(result, { inspect: opts.command === 'inspect', color: process.stdout.isTTY && !Object.hasOwn(process.env, 'NO_COLOR') }));
    }
    if (result?.diff && !result.diff.equal) process.exitCode = 1;
    return result;
  } catch (error) {
    process.exitCode = error.name === 'AbortError' ? 130 : 2;
    process.stderr.write(argv.includes('--json') ? JSON.stringify({ error: error.message }) + '\n' : `Merkle: ${safeText(error.message)}\n`);
  }
}
