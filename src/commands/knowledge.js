import { usageError } from '../../packages/agentsam-errors/src/cli.js';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import pkg from '../../package.json' with { type: 'json' };
import { CONFIG_PATH, repositoryRoot, initRepository, readConfig, defaultConfig, scopeKey, cacheNamespace } from '../knowledge/config.js';
import { openSqliteStore } from '../knowledge/stores/sqlite.js';
import { openPostgresStore } from '../knowledge/stores/postgres.js';
import { planIndex, runIndex, retrieve } from '../knowledge/engine.js';
import { createProviderRegistry } from '../../packages/agentsam-knowledge/src/providers/index.js';
import { compareObservations } from '../knowledge/evolution.js';
import { ensureProjectManifest, getProjectName, getRepositoryId, portableRepositoryIdFromGit, tryReadProjectConfig } from '../lib/project-config.js';
import { ensureProjectRules } from '../lib/project-rules.js';
import { collectRuntimeStatus, describeRepositoryInitialization, initializationSystemView } from '../sam/system-status.js';

const execute = promisify(execFile);
const split = text => text.split(',').map(s => s.trim()).filter(Boolean);
const flags = (argv, extra = {}) => parseArgs({ args: argv, allowPositionals: true, options: { cwd: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, ...extra } });
const show = value => console.log(JSON.stringify(value, null, 2));
const localPath = root => path.join(root, '.agentsam', 'knowledge', 'index.sqlite');
export async function openStore(root, config, readOnly = false, schemaApproved = false) {
  if (config.storage.driver === 'sqlite') return openSqliteStore(localPath(root), { readOnly });
  if (config.storage.driver === 'd1') return (await import('../knowledge/stores/d1.js')).openD1Store({ root, storage: config.storage }, { readOnly, schemaApproved });
  return openPostgresStore(process.env[config.storage.connection_env]);
}
export function provider(profile) {
  if (profile?.provider === 'none') throw new Error('Embedding is disabled for this profile. Configure an explicit provider with `agentsam autorag configure --provider … --semantic`.');
  const adapter = createProviderRegistry().get(profile?.provider);
  return {
    validate: input => adapter.validate(input),
    async embed(text, input, context) {
      return context?.kind === 'query'
        ? adapter.embedQuery(text, input, context)
        : (await adapter.embedDocuments([text], input, context))[0];
    },
  };
}
function resolveKnowledgeConfig(root) {
  const filename = path.join(root, CONFIG_PATH);
  if (fs.existsSync(filename)) return readConfig(root);
  const project = tryReadProjectConfig(root);
  const repositoryId = getRepositoryId(project) || portableRepositoryIdFromGit(root);
  if (!repositoryId) throw new Error(`${CONFIG_PATH} is absent and repository identity could not be derived; run agentsam init . --yes to configure this repository.`);
  return defaultConfig({ repositoryId });
}

export async function runRepositoryInit(argv, options = {}) {
  const { values: opts, positionals } = flags(argv, { offline: { type: 'boolean' }, live: { type: 'boolean' }, 'no-discover': { type: 'boolean' }, existing: { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, include: { type: 'string' }, exclude: { type: 'string' }, scope: { type: 'string' }, target: { type: 'string' }, dimensions: { type: 'string' } });
  if (opts.help) { console.log('agentsam init [.] [--cwd PATH] [--yes] [--include src,docs] [--exclude src/generated] [--scope NAME] [--target local|production] [--dimensions 768] [--offline|--live] [--no-discover] [--json]'); return; }
  if (positionals.length > 1 || (positionals[0] && positionals[0] !== '.')) throw new Error('Use init . --cwd PATH to adopt an existing repository, or init --name NAME to scaffold.');
  if (opts.offline && opts.live) throw usageError('Choose either --offline or --live.', { command: 'init' });
  const root = repositoryRoot(opts.cwd);
  const knowledgePath = path.join(root, CONFIG_PATH);
  const existingKnowledge = fs.existsSync(knowledgePath) ? readConfig(root) : null;
  const projectManifest = ensureProjectManifest(root, {
    repositoryId: existingKnowledge?.repository_id || undefined,
    sdkVersion: pkg.version,
  });
  ensureProjectRules(root, getProjectName(projectManifest));
  const projectRepositoryId = getRepositoryId(projectManifest);
  const tty = options.tty ?? Boolean(process.stdout.isTTY);
  const write = options.write || (value => process.stdout.write(value));
  // Existing installations refresh observations. Preserve offline setup
  // semantics for fresh noninteractive adoption unless explicitly requested live.
  const offline = opts.offline === true || (!opts.live && !existingKnowledge && !tty);
  async function finish(result) {
    let system;
    try {
      system = await (options.collectRuntime || collectRuntimeStatus)({
        cwd: root, offline, discoverModels: opts['no-discover'] !== true,
      });
    } catch {
      system = { schema_version: 'agentsam-runtime-status-v1', ready: false,
        observation_error: 'system_observation_failed', offline };
    }
    const description = await describeRepositoryInitialization({
      root, projectConfig: projectManifest, knowledgeConfig: readConfig(root),
      system, collectSnapshot: options.collectSnapshot,
    });
    const { config: knowledge_config_path, storage: knowledge_storage_driver, ...legacy } = result;
    const output = { ...legacy, knowledge_config_path, knowledge_storage_driver, ...description, system: initializationSystemView(system) };
    write(JSON.stringify(output, null, 2) + '\n');
    return output;
  }
  if (existingKnowledge) {
    if (projectRepositoryId && existingKnowledge.repository_id !== projectRepositoryId) {
      throw new Error(`repository_identity_mismatch: project=${projectRepositoryId} knowledge=${existingKnowledge.repository_id}`);
    }
    return finish({
      root,
      config: CONFIG_PATH,
      storage: existingKnowledge.storage?.driver || 'sqlite',
      status: 'already_initialized',
      note: `${CONFIG_PATH} already exists; existing configuration was preserved.`,
    });
  }
  let include = opts.include, exclude = opts.exclude, target = opts.target, dimensions = opts.dimensions;
  if (!opts.yes) {
    if (!process.stdin.isTTY) throw new Error('Existing-repository setup needs a terminal or --yes with explicit options.');
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log(`Agent Sam knowledge setup\nRepository: ${root}\nAST/text indexing is local and costs no embedding tokens. Embeddings require a later --embed run.`);
      include ??= await prompt.question('1) Include files/directories, comma-separated [.]: ') || '.';
      exclude ??= await prompt.question('2) Exclude files/directories [none]: ') || '';
      target ??= await prompt.question('3) Knowledge index target (local default; existing deployment storage is preserved) [local]: ') || 'local';
      dimensions ??= await prompt.question('4) Gemini Embedding 2 dimensions [768]: ') || '768';
    } finally { prompt.close(); }
  }
  const config = initRepository(root, {
    include: split(include || '.'),
    exclude: split(exclude || ''),
    scope: opts.scope || 'default',
    target: target || 'local',
    dimensions: Number(dimensions || 768),
    repositoryId: projectRepositoryId,
  });
  return finish({ root, config: CONFIG_PATH, storage: config.storage.driver, status: 'initialized', next: config.storage.driver === 'postgres' ? ['agentsam ast symbols NAME', 'agentsam index setup-store', 'agentsam index plan', 'agentsam index run'] : ['agentsam ast symbols NAME', 'agentsam index plan', 'agentsam index run', 'agentsam search "your symbol"'], note: 'No indexing, dependency installation, or source-file changes during setup. Operational status is observed separately. Live AST is immediately available with agentsam ast symbols NAME or agentsam ast match --pattern PATTERN --lang LANGUAGE.' });
}

export async function runKnowledge(argv) {
  const { values: opts, positionals } = flags(argv, { embed: { type: 'boolean' }, 'max-inputs': { type: 'string' }, 'max-characters': { type: 'string' }, generation: { type: 'string' }, 'approve-schema': { type: 'boolean' } });
  const command = positionals[0] || 'plan';
  if (opts.help) { console.log('agentsam index plan|run|status|history|show|setup-store [--cwd PATH] [--embed] [--max-inputs 100] [--max-characters 200000] [--generation ID] [--approve-schema] [--json]\nplan is read-only; run defaults to AST/text only; --embed sends selected chunks to the configured provider.'); return; }
  if (positionals.length > 1 || !['plan', 'run', 'status', 'history', 'show', 'setup-store'].includes(command)) throw new Error('Unknown index command; use agentsam index --help.');
  const root = repositoryRoot(opts.cwd), config = resolveKnowledgeConfig(root);
  if (opts.embed && config.lane?.backend === 'supabase_pgvector') throw new Error('node_api_remote_embedding_requires_host: run index plan/index run without --embed, then autorag remote --publish --allow-paid through an authorized host.');
  if (opts['approve-schema'] && command !== 'setup-store') throw usageError('--approve-schema is only valid with index setup-store',{command:'index'});
  if (command==='setup-store' && config.storage.driver==='d1' && !opts['approve-schema']) throw usageError('Review D1 schema setup and rerun with --approve-schema to authorize creation.',{command:'index setup-store'});
  const store = await openStore(root, config, !['run', 'setup-store'].includes(command), opts['approve-schema']===true);
  try {
    if (command === 'setup-store') {
      if (config.storage.driver !== 'd1') {
        if (!store?.setup) throw new Error('SQLite initializes on index run; setup-store is for configured remote databases.');
        await store.setup();
      } show({ ready: true, driver: config.storage.driver });
    } else if (command === 'plan') show((await planIndex({ root, config, store, embed: opts.embed })).receipt);
    else if (command === 'run') {
      // Lazy adapter creation means a fully cached --embed run needs no API key.
      let adapter;
      const embedder = { validate: (...args) => (adapter ??= provider(config.embedding)).validate(...args), embed: (...args) => (adapter ??= provider(config.embedding)).embed(...args) };
      show(await runIndex({ root, config, store, embed: opts.embed, embedder, maxInputs: Number(opts['max-inputs'] ?? 100), maxCharacters: Number(opts['max-characters'] ?? 200000) }));
    } else if (command === 'history') show((await store?.history(scopeKey(config)) || []).map(g => ({ id: g.id, created_at: g.created_at, git: g.git, ...g.receipt })));
    else {
      const generation = opts.generation ? await store?.getGeneration(scopeKey(config), opts.generation) : await store?.active(scopeKey(config));
      if (command === 'show') show(generation || null);
      else show(generation ? { id: generation.id, created_at: generation.created_at, git: generation.git, ...generation.receipt } : { indexed: false });
    }
  } finally { await store?.close(); }
}

export async function runKnowledgeSearch({
  cwd = process.cwd(),
  query = '',
  text = '',
  semantic = false,
  topK = 8,
  tokenBudget = 6000,
  generationId = null,
} = {}) {
  const q = String(query || text || '').trim();
  const root = repositoryRoot(cwd);
  const sqliteFile = localPath(root);
  const config = resolveKnowledgeConfig(root);
  if (semantic && config.lane?.backend === 'supabase_pgvector') throw new Error('node_api_semantic_search_requires_host: use autorag remote --query through an authorized host; local SQLite is not the configured semantic backend.');
  if (config.storage.driver === 'sqlite' && !fs.existsSync(sqliteFile)) {
    return {
      queryId: 'none',
      query: { text: q, top_k: topK, token_budget: tokenBudget },
      hits: [],
      diagnostics: {
        indexed: false,
        message: 'Knowledge store not initialized. Run `agentsam index run` to build repository index.',
      },
    };
  }
  const store = await openStore(root, config, true);
  try {
    return await retrieve({
      store,
      config,
      root,
      text: q,
      semantic: Boolean(semantic),
      embedder: semantic ? provider(config.embedding) : null,
      topK: Number(topK || 8),
      tokenBudget: Number(tokenBudget || 6000),
      generationId,
    });
  } finally {
    await store?.close();
  }
}

export async function runSearch(argv) {
  const { values: opts, positionals } = flags(argv, { semantic: { type: 'boolean' }, 'top-k': { type: 'string' }, 'token-budget': { type: 'string' }, generation: { type: 'string' } });
  if (opts.help) { console.log('agentsam search "query" [--cwd PATH] [--semantic] [--top-k 8] [--token-budget 6000] [--generation ID]'); return; }
  const root = repositoryRoot(opts.cwd), config = resolveKnowledgeConfig(root);
  if (opts.semantic && config.lane?.backend === 'supabase_pgvector') throw new Error('node_api_semantic_search_requires_host: use autorag remote --query through an authorized host; local SQLite is not the configured semantic backend.');
  const store = await openStore(root, config, true);
  try { show(await retrieve({ store, config, text: positionals.join(' '), semantic: opts.semantic, embedder: opts.semantic ? provider(config.embedding) : null, topK: Number(opts['top-k'] || 8), tokenBudget: Number(opts['token-budget'] || 6000), generationId: opts.generation })); }
  finally { await store?.close(); }
}

function compactNumber(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2).replace(/\.0+$/, '')}m`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return String(n);
}

export function renderRepositoryObservation(observation) {
  const data = observation?.data || {};
  const git = data.git || {};
  const summary = data.summary || {};
  const top = Array.isArray(data.top_level) ? data.top_level.slice(0, 5) : [];
  const pressure = Array.isArray(data.pressure_points) ? data.pressure_points.slice(0, 6) : [];
  const dirty = git.dirty ? `dirty · ${git.changed_paths || 0} changed` : 'clean';
  const head = git.head_sha ? String(git.head_sha).slice(0, 10) : 'unknown';

  const lines = [
    '',
    '  Agent Sam · repository',
    '',
    `  repo       ${data.repo_name || path.basename(data.repo_root || '') || 'unknown'}`,
    `  root       ${data.repo_root || 'unknown'}`,
    `  git        ${git.branch || 'unknown'} @ ${head} · ${dirty}`,
    `  scale      ${compactNumber(summary.file_count)} files · ${compactNumber(summary.source_file_count)} source · ${compactNumber(summary.total_lines)} lines`,
  ];

  if (top.length) {
    lines.push('', '  Primary areas');
    for (const row of top) {
      lines.push(`    ${String(row.path || '.').padEnd(28)} ${compactNumber(row.files)} files · ${compactNumber(row.lines)} lines`);
    }
  }

  if (pressure.length) {
    lines.push('', '  Change pressure');
    for (const row of pressure) {
      lines.push(`    ${String(row.path || '.').padEnd(28)} pressure ${Number(row.pressure_score || 0).toFixed(1)} · stability ${Number(row.stability_score || 0).toFixed(1)}`);
    }
    lines.push('    relative activity heuristics — not quality grades');
  }

  lines.push(
    '',
    '  More',
    '    agentsam repo --json              full deterministic receipt',
    '    agentsam repo history             saved observations',
    '    agentsam repo compare             compare latest saved observations',
    '    agentsam inspect                  bounded architecture / authority view',
    '    agentsam machine inspect          native deterministic perception',
    '',
  );
  return lines.join('\n');
}

export async function runRepository(argv) {
  const { values: opts, positionals } = flags(argv, { save: { type: 'boolean' }, 'churn-days': { type: 'string' } });
  const command = positionals[0] || 'snapshot';
  if (opts.help) { console.log('agentsam repo [snapshot] [--cwd PATH] [--churn-days 30] [--save] [--json]\nagentsam repo history|compare [--cwd PATH]\nDefault output is a human summary; --json emits the full deterministic receipt.'); return; }
  if (command === 'context') throw new Error('Repository context is `agentsam context`. Use `agentsam repo snapshot|history|compare` for repository intelligence.');
  if (positionals.length > 1 || !['snapshot', 'history', 'compare'].includes(command)) throw new Error('Use agentsam repo snapshot|history|compare.');
  const root = repositoryRoot(opts.cwd);
  let store;
  try {
    if (command !== 'snapshot' || opts.save) store = await openStore(root, readConfig(root), command !== 'snapshot');
    if (command !== 'snapshot') {
      const observations = await store?.observations(cacheNamespace(readConfig(root))) || [];
      show(command === 'history' ? observations : compareObservations(observations.at(-2), observations.at(-1))); return;
    }
    const days = Number(opts['churn-days'] || 30);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('churn-days must be 1..3650.');
    const pythonRoot = fileURLToPath(new URL('../../python', import.meta.url));
    const result = await execute(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-m', 'agentsam_sdk.repository.intelligence', '--repo-root', root, '--churn-days', String(days), '--json'], {
      env: { ...process.env, PYTHONPATH: [pythonRoot, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) }, maxBuffer: 64 * 1024 * 1024,
    });
    const observation = { id: randomUUID(), created_at: new Date().toISOString(), kind: 'repository-intelligence', data: JSON.parse(result.stdout) };
    if (store) await store.observe(cacheNamespace(readConfig(root)), observation);
    if (opts.json) show(observation);
    else console.log(renderRepositoryObservation(observation));
  } finally { await store?.close(); }
}
