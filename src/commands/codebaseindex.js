/**
 * agentsam codebaseindex | ingest — guided SAM primitive for indexing materials.
 * Pipeline authority: sam.codebaseindex.index.run (IAM host) · local: knowledge index run.
 */

import { usageError } from '../../packages/agentsam-errors/src/cli.js';
import { resolveD1Storage, discoverProjectStores, discoverConnectedD1Databases } from '../knowledge/store-discovery.js';
import fs from 'node:fs';
import path from 'node:path';
import {
  cancel, confirm, intro, isCancel, note, outro, select, text,
} from '@clack/prompts';
import pc from 'picocolors';
import {
  CONFIG_PATH, repositoryRoot, readConfig, defaultConfig, validateConfig,
} from '../knowledge/config.js';
import { openSqliteStore } from '../knowledge/stores/sqlite.js';
import { openPostgresStore } from '../knowledge/stores/postgres.js';
import { createPluginD1Bridge } from '../capabilities/plugin-d1-bridge.js';
import { planIndex, retrieve, runIndex } from '../knowledge/engine.js';
import { createProviderRegistry } from '../../packages/agentsam-knowledge/src/providers/index.js';
import { createBackendRegistry } from '../../packages/agentsam-knowledge/src/backends/index.js';
import { discoverProjectContext } from '../knowledge/runtime-discovery.js';
import { ensureProjectManifest, getRepositoryId, portableRepositoryIdFromGit, tryReadProjectConfig } from '../lib/project-config.js';
import { parsePastedPaths, stageMaterials } from '../indexing/ingest/materials.js';
import {
  discoverIngestModelOptions,
  parseEmbeddingChoice,
  suggestScopeWithLocalModel,
} from '../indexing/ingest/discover-models.js';
import {
  assessAiAccess,
  formatAiAccessOnboarding,
  LOCAL_STUDIO_LOGIN,
  CF_OAUTH_LOGIN_START,
} from '../models/ai-access-onboarding.js';
import { buildInventory, formatInventoryTree } from '../indexing/ingest/inventory.js';
import {
  createCodebaseindexJobGraph,
  advanceJobGraph,
  freezePlanJobGraph,
  skipJobGraphNode,
  formatJobGraphHuman,
} from '../indexing/ingest/job-graph.js';

function pick(value, label = 'Cancelled') {
  if (isCancel(value)) {
    cancel(label);
    const err = new Error('codebaseindex_cancelled');
    err.code = 'AGENTSAM_CODEBASEINDEX_CANCELLED';
    throw err;
  }
  return value;
}

function splitList(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function localSqlitePath(root) {
  return path.join(root, '.agentsam', 'knowledge', 'index.sqlite');
}

async function openStore(root, config, readOnly = false) {
  if (config.storage.driver === 'sqlite') {
    return openSqliteStore(localSqlitePath(root), { readOnly });
  }
  if (config.storage.driver === 'd1') {
    const { openD1Store } = await import('../knowledge/stores/d1.js');
    return openD1Store({ root, storage: config.storage }, { readOnly, bridge: createPluginD1Bridge() });
  }
  return openPostgresStore(process.env[config.storage.connection_env]);
}

function writeKnowledgeConfig(root, config) {
  const validated = validateConfig(config);
  const target = path.join(root, CONFIG_PATH);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
  return validated;
}

function resolveVectorLane(root, vectors, input = {}) {
  if (vectors !== 'vectorize') return null;
  const explicitBinding = String(input.vectorBinding || input.binding || '').trim();
  const explicitIndex = String(input.vectorIndex || input.index || '').trim();
  if (explicitBinding || explicitIndex) {
    if (!explicitBinding || !explicitIndex) throw new Error('Vectorize requires both vectorBinding and vectorIndex when either is supplied.');
    return { backend: 'cloudflare_vectorize', binding: explicitBinding, index: explicitIndex };
  }
  const context = discoverProjectContext(root);
  const resources = context.resources.vectorize.filter(row => row.configured);
  if (resources.length === 1) return { backend: 'cloudflare_vectorize', binding: resources[0].binding, index: resources[0].index };
  if (!resources.length) throw new Error('No Cloudflare Vectorize binding is declared by this project. Configure Wrangler or pass vectorBinding/vectorIndex explicitly.');
  throw new Error('Multiple Cloudflare Vectorize bindings are declared. Select vectorBinding/vectorIndex explicitly.');
}

export function loadOrBuildConfig(root, preferences = {}) {
  const project = tryReadProjectConfig(root) || ensureProjectManifest(root, {});
  const repositoryId = getRepositoryId(project) || portableRepositoryIdFromGit(root) || preferences.repositoryId;
  const filename = path.join(root, CONFIG_PATH);
  const base = fs.existsSync(filename)
    ? readConfig(root)
    : defaultConfig({
      include: preferences.include,
      exclude: preferences.exclude,
      scope: preferences.scopeName || 'default',
      target: ['postgres', 'd1'].includes(preferences.storage) ? 'production' : 'local',
      dimensions: preferences.embedding.dimensions || 768,
      repositoryId,
    });

  const scopeName = preferences.scopeName || base.scope?.name || 'default';
  const embedding = preferences.embedding
    ? preferences.embedding.provider === 'none'
      ? { provider: 'none', model: 'none', revision: '1', dimensions: 0, parameters: {} }
      : { ...base.embedding, ...preferences.embedding }
    : base.embedding;
  const storage = preferences.storage === 'postgres' && preferences.connectionEnv
    ? { driver: 'postgres', connection_env: preferences.connectionEnv }
    : preferences.storage === 'd1' && preferences.d1
      ? { driver: 'd1', ...preferences.d1 }
      : preferences.storage === 'sqlite'
        ? { driver: 'sqlite' }
        : base.storage || { driver: 'sqlite' };
  const lane = preferences.vectorLane ? {
    id: `${scopeName}-cloudflare-vectorize`,
    backend: 'cloudflare_vectorize',
    resource: null,
    binding: preferences.vectorLane.binding,
    index: preferences.vectorLane.index,
    metric: 'cosine',
  } : preferences.vectors === 'pgvector' ? {
    id: `${scopeName}-ingest`, backend: 'postgres_pgvector', resource: null,
    binding: null, index: null, metric: 'cosine',
  } : ['sqlite_exact', 'none'].includes(preferences.vectors) ? {
    id: `${scopeName}-ingest`, backend: 'local_exact', resource: null,
    binding: null, index: null, metric: 'cosine',
  } : base.lane || {
    id: `${scopeName}-ingest`, backend: 'local_exact', resource: null,
    binding: null, index: null, metric: 'cosine',
  };

  return writeKnowledgeConfig(root, {
    ...base,
    repository_id: base.repository_id || repositoryId,
    scope: {
      name: scopeName,
      include: preferences.include !== undefined ? preferences.include : (base.scope?.include || []),
      exclude: preferences.exclude !== undefined ? preferences.exclude : (base.scope?.exclude || []),
    },
    embedding,
    storage,
    lane,
  });
}

function providerAdapter(profile) {
  if (profile?.provider === 'none') {
    return {
      validate: () => {},
      embed: async () => {
        throw new Error('embedding_disabled');
      },
    };
  }
  const adapter = createProviderRegistry().get(profile.provider);
  return {
    validate: (input) => adapter.validate(input),
    async embed(text, input, context) {
      return context?.kind === 'query'
        ? adapter.embedQuery(text, input, context)
        : (await adapter.embedDocuments([text], input, context))[0];
    },
  };
}

/**
 * Non-interactive / SAM handler entry.
 * @param {object} input
 * @param {object} [ctx]
 */
export async function runCodebaseindexIngest(input = {}, ctx = {}) {
  const root = path.resolve(input.root || input.cwd || ctx.cwd || process.cwd());
  const existingConfigPath = path.join(root, CONFIG_PATH);
  const existingConfig = fs.existsSync(existingConfigPath) ? readConfig(root) : null;
  const selectedStorage=input.storage || existingConfig?.storage?.driver;
  if (!['sqlite','postgres','d1'].includes(selectedStorage)) throw usageError('knowledge_storage_selection_required: choose --storage sqlite|postgres|d1 or run the interactive wizard',{command:'codebaseindex'});
  const materials = Array.isArray(input.materials)
    ? input.materials
    : parsePastedPaths(input.paste || input.paths || '');
  let include = Array.isArray(input.include)
    ? [...input.include]
    : [...(existingConfig?.scope?.include || ['.'])];
  // Exclude is user-authored — never invent a product denylist.
  let exclude = Array.isArray(input.exclude)
    ? [...input.exclude]
    : [...(existingConfig?.scope?.exclude || [])];
  /** @type {object|null} */
  let staged = null;
  let jobGraph = createCodebaseindexJobGraph({
    status: 'planned',
    current: 'material.stage',
  });

  if (materials.length) {
    staged = stageMaterials({ root, materials });
    include = [...new Set([...include.filter((x) => x !== '.'), ...staged.include])];
    if (!include.length) include = staged.include.length ? staged.include : ['.'];
    jobGraph = advanceJobGraph(jobGraph, 'material.stage');
  }

  const inventory = input.inventory || buildInventory({ root, materials: staged });
  jobGraph = advanceJobGraph({ ...jobGraph, current: 'inventory.classify' }, 'inventory.classify');

  const embedding = input.embedding && typeof input.embedding === 'object'
    ? input.embedding
    : input.embeddingChoice !== undefined
      ? parseEmbeddingChoice(input.embeddingChoice)
      : (existingConfig?.embedding || parseEmbeddingChoice('none'));

  const storage=selectedStorage;
  const d1 = storage === 'd1'
    ? (input.d1Binding
      ? await resolveD1Storage(root, input.d1Binding)
      : existingConfig?.storage?.driver === 'd1'
        ? existingConfig.storage
        : await resolveD1Storage(root))
    : null;
  const existingVectorBackend = existingConfig?.lane?.backend;
  const vectors = input.vectors || (
    existingVectorBackend === 'cloudflare_vectorize' && embedding.provider !== 'none' ? 'vectorize'
      : existingVectorBackend === 'postgres_pgvector' && embedding.provider !== 'none' ? 'pgvector'
        : embedding.provider === 'none' ? 'none'
          : storage === 'postgres' ? 'pgvector' : 'sqlite_exact'
  );

  const vectorLane = input.vectorLane || (
    vectors === 'vectorize' && existingVectorBackend === 'cloudflare_vectorize'
      ? { binding: existingConfig.lane.binding, index: existingConfig.lane.index }
      : resolveVectorLane(root, vectors, input)
  );
  const config = loadOrBuildConfig(root, {
    include,
    exclude,
    embedding,
    storage,
    d1,
    vectorLane,
    scopeName: input.scope || existingConfig?.scope?.name || 'ingest',
    connectionEnv: input.connectionEnv || existingConfig?.storage?.connection_env,
    vectors,
  });
  jobGraph = advanceJobGraph(jobGraph, 'scope.resolve');
  jobGraph = advanceJobGraph(jobGraph, 'profile.resolve');
  jobGraph = advanceJobGraph(jobGraph, 'lane.resolve');

  const embed = Boolean(input.embed) && embedding.provider !== 'none';
  if (vectors === 'vectorize' && !embed && !input.planOnly) {
    throw new Error('Cloudflare Vectorize execution requires an embedding provider and embed=true. Use planOnly to inspect the lane without writing vectors.');
  }
  const store = await openStore(root, config, Boolean(input.planOnly));
  try {
    if (input.planOnly) {
      const plan = await planIndex({ root, config, store, embed });
      jobGraph = advanceJobGraph(jobGraph, 'plan.dry_run');
      jobGraph = freezePlanJobGraph(jobGraph, { skipEmbedding: !embed });
      return {
        pipeline: 'sam.codebaseindex.index.run',
        operation: 'codebaseindex.ingest',
        mode: 'plan',
        root: '.',
        config_path: CONFIG_PATH,
        staged,
        inventory: { ...inventory, root: '.' },
        storage_lanes: { metadata: storage, vectors },
        job_graph: jobGraph,
        plan: plan.receipt,
        embedding: config.embedding,
        storage: config.storage,
        include: config.scope.include,
        exclude: config.scope.exclude,
      };
    }

    let adapter;
    const embedder = {
      validate: (...args) => (adapter ??= providerAdapter(config.embedding)).validate(...args),
      embed: (...args) => (adapter ??= providerAdapter(config.embedding)).embed(...args),
    };
    const vectorBackend = config.lane?.backend === 'cloudflare_vectorize'
      ? createBackendRegistry().get('cloudflare_vectorize')
      : null;
    const vectorContext = {
      ...(ctx.cloudflare || {}),
      ...(input.vectorContext || {}),
      env: input.env || ctx.env || process.env,
      ownerId: input.ownerId || ctx.ownerId || ctx.owner_id || '',
      accountId: input.accountId || ctx.accountId || '',
      workerBinding: input.workerBinding || ctx.workerBinding,
      apiClient: input.apiClient || ctx.apiClient,
    };
    const result = await runIndex({
      root,
      config,
      store,
      embed,
      embedder,
      vectorBackend,
      vectorContext,
      maxInputs: Number(input.maxInputs ?? 200),
      maxCharacters: Number(input.maxCharacters ?? 400000),
    });
    jobGraph = advanceJobGraph(jobGraph, 'plan.dry_run');
    jobGraph = advanceJobGraph(jobGraph, 'ast.parse');
    jobGraph = advanceJobGraph(jobGraph, 'chunks.build');

    if (embed) {
      jobGraph = advanceJobGraph(jobGraph, 'embedding.generate');
    } else {
      jobGraph = skipJobGraphNode(
        jobGraph,
        'embedding.generate',
        'embedding_disabled',
      );
    }

    jobGraph = advanceJobGraph(jobGraph, 'storage.write');
    jobGraph = advanceJobGraph(jobGraph, 'generation.verify');

    const smokeQuery =
      String(input.smokeQuery || config.scope.include?.[0] || 'source').trim()
      || 'source';

    const smoke = await retrieve({
      store,
      config,
      text: smokeQuery,
      semantic: false,
      topK: 1,
      tokenBudget: 512,
      generationId: result.generation_id,
    });

    jobGraph = advanceJobGraph(jobGraph, 'search.smoke');

    return {
      pipeline: 'sam.codebaseindex.index.run',
      operation: 'codebaseindex.ingest',
      mode: 'run',
      root: '.',
      config_path: CONFIG_PATH,
      staged,
      inventory: { ...inventory, root: '.' },
      storage_lanes: { metadata: storage, vectors },
      job_graph: jobGraph,
      index: result,
      search_smoke: {
        query: smokeQuery,
        generation_id: smoke.diagnostics?.generation_id || result.generation_id,
        sources_included: smoke.receipt?.sources_included ?? smoke.hits?.length ?? 0,
      },
      embedding: config.embedding,
      storage: config.storage,
      include: config.scope.include,
      exclude: config.scope.exclude,
      assets: staged?.assets || [],
    };
  } finally {
    await store?.close();
  }
}

function helpText() {
  return [
    'Agent Sam · codebaseindex (ingest)',
    '',
    '  Guided SAM primitive for indexing a repo and/or dropped materials.',
    '  CLI: agentsam codebaseindex',
    '  Operation: codebaseindex.ingest',
    '  Pipeline id (receipts/telemetry — NOT a shell command): sam.codebaseindex.index.run',
    '',
    '  After a dry-run plan, rerun and choose "Run ingest now" — do not type the pipeline id.',
    '',
    '  Embedding models are discovered from your configured provider credentials',
    '  (OpenAI, Gemini, Cloudflare Workers AI for Vectorize). Ollama is optional.',
    '  Include/exclude paths are prompted — AgentSam does not invent a denylist.',
    '',
    '  agentsam codebaseindex              interactive wizard (clack)',
    '  agentsam ingest                     alias',
    '  agentsam codebaseindex --paths …    materials',
    '  agentsam codebaseindex --include src --exclude node_modules,.git --storage sqlite',
    '  --storage sqlite|postgres|d1 (required for a new noninteractive project)',
    '  --d1-binding DATABASE (select a connected D1 resource)',
    '  agentsam codebaseindex --plan       plan only',
    '  agentsam codebaseindex --embed      enable embedding pass after you pick a model',
    '',
    '  tip: use skill agentsam-codebaseindex',
    '',
  ].join('\n');
}

function parseArgv(argv = []) {
  const out = {
    help: false,
    json: false,
    plan: false,
    embed: false,
    yes: false,
    interactive: null,
    paths: [],
    include: '',
    exclude: '',
    storage: '',
    embedding: '',
    cwd: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--plan') out.plan = true;
    else if (arg === '--embed') out.embed = true;
    else if (arg === '--yes' || arg === '-y') out.yes = true;
    else if (arg === '--interactive' || arg === '-i') out.interactive = true;
    else if (arg === '--no-interactive') out.interactive = false;
    else if (arg === '--cwd') out.cwd = argv[++i] || '';
    else if (arg === '--paths' || arg === '--materials') out.paths.push(...splitList(argv[++i] || ''));
    else if (arg === '--include') out.include = argv[++i] || '';
    else if (arg === '--exclude') out.exclude = argv[++i] || '';
    else if (arg === '--storage') out.storage = argv[++i] || '';
    else if (arg === '--d1-binding') out.d1Binding = argv[++i] || '';
    else if (arg === '--embedding') out.embedding = argv[++i] || '';
    else if (!arg.startsWith('-')) out.paths.push(arg);
    else throw new Error(`Unknown codebaseindex option: ${arg}`);
  }
  return out;
}

async function runWizard(root, opts) {
  intro('AgentSam · codebaseindex (inventory-first)');
  const existingConfigPath = path.join(root, CONFIG_PATH);
  const existingConfig = fs.existsSync(existingConfigPath) ? readConfig(root) : null;

  // ① Providers (informational — discovery only) + onboarding if empty
  const discovered = await discoverIngestModelOptions();
  const access = assessAiAccess(discovered);
  const providerLines = [
    discovered.ollama?.online
      ? `ollama online · ${(discovered.ollama.models || []).map((m) => m.name).join(', ')}`
      : 'ollama offline (optional local embed/assist)',
    ...(discovered.inventory?.providers || [])
      .filter((p) => p.configured)
      .map((p) => `${p.id} credential configured`),
  ];
  if (!access.ready) {
    note(
      formatAiAccessOnboarding(access, { wantCloudAi: true }),
      '① Connection · AI access needed for model options',
    );
    const setup = pick(await select({
      message: 'How do you want to unlock AI models?',
      initialValue: 'continue_ast',
      options: [
        {
          value: 'continue_ast',
          label: 'Continue with AST/text only ($0 · no models)',
          hint: 'embeddings stay none',
        },
        {
          value: 'providers',
          label: 'I will add a provider API key',
          hint: 'run: agentsam providers  (then rerun codebaseindex)',
        },
        {
          value: 'ollama',
          label: 'I will install Ollama locally',
          hint: 'https://ollama.com/download',
        },
        {
          value: 'studio_cf',
          label: 'Sign in / approve Cloudflare for Local Studio',
          hint: 'identity + Workers AI / MCP',
        },
      ],
    }));
    if (setup === 'providers') {
      note('Run: agentsam providers\nThen: agentsam codebaseindex', 'Next');
      outro('Paused — configure a provider key, then rerun.');
      return { mode: 'needs_ai_access', reason: 'provider_key', pipeline: 'sam.codebaseindex.index.run' };
    }
    if (setup === 'ollama') {
      note(
        [
          '1. Install: https://ollama.com/download',
          '2. ollama pull mxbai-embed-large',
          '3. ollama pull qwen2.5-coder',
          '4. agentsam ollama status',
          '5. agentsam codebaseindex',
        ].join('\n'),
        'Ollama setup',
      );
      outro('Paused — install local models, then rerun.');
      return { mode: 'needs_ai_access', reason: 'ollama', pipeline: 'sam.codebaseindex.index.run' };
    }
    if (setup === 'studio_cf') {
      note(
        [
          `Login portal:  ${LOCAL_STUDIO_LOGIN}`,
          `CF sign-in:    ${CF_OAUTH_LOGIN_START}`,
          '',
          'After Cloudflare approves, return here and rerun:',
          '  agentsam codebaseindex',
          '',
          'Dashboard OAuth client must include redirect:',
          '  https://agentsam.inneranimalmedia.com/api/oauth/cloudflare/callback',
          '(in addition to /api/connections/cloudflare/callback)',
        ].join('\n'),
        'Local Studio · Cloudflare OAuth',
      );
      outro('Paused — complete OAuth approval, then rerun.');
      return { mode: 'needs_ai_access', reason: 'cloudflare_oauth', pipeline: 'sam.codebaseindex.index.run' };
    }
    note(providerLines.join('\n') || 'Continuing without remote/local models.', '① Connection');
  } else {
    note(providerLines.join('\n') || 'No remote credentials — AST/text-only remains valid.', '① Connection');
  }

  // ② Materials
  note(
    [
      'Paste or drag-drop archives, site builds, HTML, images, GLB, or folders.',
      'Leave blank to inventory the repository only.',
    ].join('\n'),
    '② Materials',
  );
  const paste = pick(await text({
    message: 'Paths to ingest (paste/drop; blank = repo inventory)',
    placeholder: '/path/to/build.tar.gz  ./dist  screenshot.png',
  }), 'Ingest cancelled');
  const materials = [...new Set([...(opts.paths || []), ...parsePastedPaths(paste)])];

  let staged = null;
  if (materials.length) {
    staged = stageMaterials({ root, materials });
  }

  // ③ Inventory / file map BEFORE scope
  const inventory = buildInventory({ root, materials: staged });
  note(formatInventoryTree(inventory), '③ Inventory / file map');
  const continueAfterInventory = pick(await confirm({
    message: 'Continue to include/exclude using this inventory?',
    initialValue: true,
  }));
  if (!continueAfterInventory) {
    cancel('Stopped after inventory');
    return { mode: 'inventory_only', inventory, staged, pipeline: 'sam.codebaseindex.index.run' };
  }

  // Default scope from categorized inventory (not "include everything")
  let include = opts.include
    ? splitList(opts.include)
    : existingConfig?.scope?.include?.length
      ? [...existingConfig.scope.include]
      : [...new Set([
        ...(inventory.suggested.include || []),
        ...(inventory.suggested.include_files || []),
      ])];
  let exclude = opts.exclude
    ? splitList(opts.exclude)
    : [...(existingConfig?.scope?.exclude || inventory.suggested.exclude || [])];

  if (discovered.assistModels.length) {
    const assistChoice = pick(await select({
      message: '④ Scope — how to set include/exclude?',
      initialValue: 'from_inventory',
      options: [
        { value: 'from_inventory', label: 'Start from inventory categories', hint: 'source+docs in · usually-exclude out · you still edit' },
        { value: 'manual', label: 'Enter include/exclude myself', hint: 'blank exclude = exclude nothing' },
        { value: 'assist', label: 'Suggest with local Ollama (optional)', hint: 'advisory only — inventory still owns categories' },
      ],
    }));
    if (assistChoice === 'manual') {
      include = [];
      exclude = [];
    } else if (assistChoice === 'assist') {
      const modelPick = pick(await select({
        message: 'Local chat model for scope suggestions',
        options: discovered.assistModels.map((row) => ({
          value: row.model,
          label: row.label,
          hint: row.hint,
        })),
      }));
      try {
        const suggestion = await suggestScopeWithLocalModel({
          root,
          model: modelPick,
          topLevel: inventory.top_level,
          categories: inventory.categories,
        });
        note(
          [
            suggestion.rationale || 'Local model suggestion (advisory)',
            `include: ${(suggestion.include || []).join(', ') || '(none)'}`,
            `exclude: ${(suggestion.exclude || []).join(', ') || '(none)'}`,
          ].join('\n'),
          `Suggested by ${modelPick}`,
        );
        if (pick(await confirm({ message: 'Use as starting include/exclude?', initialValue: true }))) {
          include = suggestion.include;
          exclude = suggestion.exclude;
        }
      } catch (error) {
        note(error?.message || String(error), 'Local assist unavailable');
      }
    }
  }

  include = splitList(pick(await text({
    message: 'Include paths (comma-separated)',
    initialValue: include.join(',') || (materials.length ? '' : '.'),
    placeholder: 'src,packages,apps,docs',
  })));
  if (!include.length && !materials.length) include = ['.'];

  exclude = splitList(pick(await text({
    message: 'Exclude paths (blank = exclude nothing)',
    initialValue: exclude.join(','),
    placeholder: 'node_modules,.git,dist — only if you want them out',
  })));

  // ⑤ Embedding profile (discovered)
  note(
    discovered.options.length > 1
      ? `Discovered embed options from credentials (OpenAI/Gemini/Workers AI) + optional Ollama (${discovered.options.length - 1}).`
      : 'No embed providers discovered — AST/text-only is available. Configure CF/OpenAI/Gemini to unlock Vectorize-ready models.',
    '⑤ Embedding profile',
  );
  const savedEmbedding = existingConfig?.embedding;
  const savedEmbeddingChoice = savedEmbedding && savedEmbedding.provider !== 'none'
    ? `${savedEmbedding.provider}|${savedEmbedding.model}|${savedEmbedding.dimensions}`
    : 'none';
  const embeddingValues = new Set(discovered.options.map((row) => row.value));
  const embeddingChoice = pick(await select({
    message: 'Embedding model',
    initialValue: embeddingValues.has(savedEmbeddingChoice) ? savedEmbeddingChoice : 'none',
    options: discovered.options.map((row) => ({
      value: row.value,
      label: row.label,
      hint: row.hint,
    })),
  }));
  const runEmbed = embeddingChoice !== 'none' && pick(await confirm({
    message: embeddingChoice.startsWith('ollama|')
      ? 'Run local embedding pass?'
      : 'Run embedding pass (may cost provider tokens)?',
    initialValue: Boolean(savedEmbedding && savedEmbedding.provider !== 'none'),
  }));

  // ⑥ Metadata storage and vector retrieval are independent choices.
  const storeCandidates = (await discoverProjectStores(root).catch(() => ({ candidates: [] }))).candidates;
  const d1Bindings = storeCandidates.filter((c) => c.driver === 'd1' && c.role === 'application' && c.name);
  const connectedD1 = await discoverConnectedD1Databases({ bridge: createPluginD1Bridge() });
  const d1Choices = [...new Map([
    ...d1Bindings.map((row) => ({ name: row.name, selector: row.name, hint: row.binding || row.source })),
    ...connectedD1.databases.map((row) => ({ name: row.name, selector: row.name, hint: row.database_id })),
  ].map((row) => [row.name, row])).values()];
  const vectorResources = (discoverProjectContext(root).resources?.vectorize || []).filter((row) => row.configured);
  const storageOptions = [
    ...(d1Choices.length || existingConfig?.storage?.driver === 'd1'
      ? [{ value: 'd1', label: 'Cloudflare D1', hint: d1Choices.map((c) => c.name).join(', ') || existingConfig?.storage?.database || 'saved D1 selection' }]
      : []),
    { value: 'sqlite', label: 'Local SQLite', hint: 'local project index metadata' },
    { value: 'postgres', label: 'Postgres', hint: 'connection string supplied by environment variable' },
  ];
  const storage = pick(await select({
    message: '⑥ Index metadata storage',
    initialValue: storageOptions.some((row) => row.value === existingConfig?.storage?.driver)
      ? existingConfig.storage.driver
      : (d1Bindings.length ? 'd1' : 'sqlite'),
    options: storageOptions,
  }));
  let d1Binding = '';
  if (storage === 'd1' && d1Choices.length > 1) {
    const savedDatabase = existingConfig?.storage?.database || '';
    d1Binding = pick(await select({
      message: 'Which connected D1 database?',
      initialValue: d1Choices.some((row) => row.selector === savedDatabase) ? savedDatabase : d1Choices[0].selector,
      options: d1Choices.map((row) => ({ value: row.selector, label: row.name, hint: row.hint })),
    }));
  }
  let connectionEnv = '';
  if (storage === 'postgres') {
    connectionEnv = String(pick(await text({
      message: 'Environment variable holding your Postgres connection string',
      initialValue: existingConfig?.storage?.driver === 'postgres' ? existingConfig.storage.connection_env : '',
      placeholder: 'MY_DATABASE_URL',
      validate: (v) => (/^[A-Z_][A-Z0-9_]*$/.test(String(v || '')) ? undefined : 'Use an UPPER_SNAKE_CASE variable name'),
    }))).trim();
    note('The connection string stays in the environment; only its variable name is saved.', 'Postgres');
  }

  const vectorOptions = !runEmbed ? [
    { value: 'none', label: 'No vector embeddings', hint: 'AST and text indexing only' },
  ] : [
    { value: 'none', label: 'No vector embeddings', hint: 'AST and text indexing only' },
    { value: 'sqlite_exact', label: 'Local exact vectors', hint: 'embedding vectors stored with the local index' },
    ...(vectorResources.length || existingConfig?.lane?.backend === 'cloudflare_vectorize'
      ? [{ value: 'vectorize', label: 'Cloudflare Vectorize', hint: vectorResources.map((row) => `${row.binding} → ${row.index}`).join(', ') || 'saved Vectorize binding' }]
      : []),
    ...(storage === 'postgres' ? [{ value: 'pgvector', label: 'Postgres pgvector', hint: 'vectors in the selected Postgres database' }] : []),
  ];
  const savedVectorChoice = existingConfig?.lane?.backend === 'cloudflare_vectorize'
    ? 'vectorize'
    : existingConfig?.lane?.backend === 'postgres_pgvector'
      ? 'pgvector'
      : (savedEmbedding && savedEmbedding.provider !== 'none' ? 'sqlite_exact' : 'none');
  const vectors = pick(await select({
    message: '⑦ Vector retrieval backend',
    initialValue: vectorOptions.some((row) => row.value === savedVectorChoice) ? savedVectorChoice : 'none',
    options: vectorOptions,
  }));
  let vectorLane = null;
  if (vectors === 'vectorize') {
    const savedBinding = existingConfig?.lane?.backend === 'cloudflare_vectorize' ? existingConfig.lane.binding : '';
    const savedIndex = existingConfig?.lane?.backend === 'cloudflare_vectorize' ? existingConfig.lane.index : '';
    if (vectorResources.length > 1 && !vectorResources.some((row) => row.binding === savedBinding && row.index === savedIndex)) {
      const chosen = pick(await select({
        message: 'Which Vectorize index?',
        initialValue: vectorResources[0].binding,
        options: vectorResources.map((row) => ({ value: row.binding, label: row.index, hint: row.binding })),
      }));
      const selected = vectorResources.find((row) => row.binding === chosen);
      vectorLane = { binding: selected.binding, index: selected.index };
    } else if (savedBinding && savedIndex) {
      vectorLane = { binding: savedBinding, index: savedIndex };
    }
    note('Vectorize is the retrieval backend; D1/Postgres/SQLite remains the independent metadata store.', 'Vector storage');
  }

  // ⑦ Dry-run vs execute
  const planOnly = pick(await select({
    message: '⑦ Execution',
    initialValue: opts.plan ? 'plan' : 'run',
    options: [
      { value: 'plan', label: 'Dry-run / plan (writes config + plan receipt, no generation activate)', hint: 'recommended first' },
      { value: 'run', label: 'Execute ingest now', hint: 'writes knowledge store' },
    ],
  })) === 'plan';

  const summary = [
    `root: ${root}`,
    `materials: ${materials.length || 'none'}`,
    `inventory files: ${inventory.counts.files}`,
    `include: ${include.join(', ') || '(from materials)'}`,
    `exclude: ${exclude.join(', ') || '(none)'}`,
    `embedding: ${embeddingChoice}`,
    `metadata storage: ${storage}`,
    `vector backend: ${vectors}`,
    `mode: ${planOnly ? 'plan' : 'run'}`,
  ].join('\n');
  note(summary, 'Confirm');
  if (!pick(await confirm({ message: 'Proceed with codebaseindex.ingest?', initialValue: true }))) {
    cancel('Ingest aborted');
    return null;
  }

  const result = await runCodebaseindexIngest({
    root,
    materials,
    include: include.length ? include : undefined,
    exclude,
    storage,
    d1Binding,
    connectionEnv,
    vectors: runEmbed ? vectors : 'none',
    vectorLane,
    embeddingChoice,
    embed: runEmbed && vectors !== 'none',
    planOnly,
    inventory,
  });

  if (result?.job_graph) {
    note(
      formatJobGraphHuman(result.job_graph, { planOnly }),
      'Job graph',
    );
  }

  if (planOnly) {
    outro([
      'Plan complete',
      '',
      'No index was written because you selected Dry-run / plan.',
      '',
      'Pipeline ID (not a shell command)',
      `  ${result.pipeline}`,
      '',
      'Next',
      '  agentsam codebaseindex',
      '    → choose "Run ingest now"',
      '',
      'Script/API',
      '  sam.invoke("codebaseindex.ingest", { ..., planOnly: false })',
      '',
      'tip: use skill agentsam-codebaseindex',
    ].join('\n'));
  } else {
    outro(`Ingest complete · pipeline id ${result.pipeline} (not a shell command)`);
  }
  return result;
}

/**
 * CLI entry: agentsam codebaseindex | ingest
 */
export async function runCodebaseindex(argv = []) {
  const opts = parseArgv(argv);
  if (opts.help) {
    process.stdout.write(helpText());
    return { ok: true, help: true };
  }

  const root = repositoryRoot(opts.cwd || process.cwd());
  ensureProjectManifest(root, {});
  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const wantInteractive = opts.interactive === true || (opts.interactive !== false && tty && !opts.yes && !opts.paths.length && !opts.include);

  let result;
  if (wantInteractive) {
    result = await runWizard(root, opts);
  } else {
    result = await runCodebaseindexIngest({
      root,
      materials: opts.paths,
      include: opts.include ? splitList(opts.include) : undefined,
      exclude: opts.exclude ? splitList(opts.exclude) : undefined,
      storage: opts.storage || undefined,
      d1Binding: opts.d1Binding || undefined,
      embeddingChoice: opts.embedding || undefined,
      embed: opts.embed,
      planOnly: opts.plan,
    });
  }

  if (!result) return null;
  if (opts.json || !tty) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (!wantInteractive) {
    process.stdout.write(`${pc.green('✓')} codebaseindex.ingest ${result.mode}\n`);
    process.stdout.write(`  pipeline  ${result.pipeline}\n`);
    process.stdout.write(`  include   ${(result.include || []).join(', ')}\n`);
    process.stdout.write(`  storage   ${result.storage?.driver}\n`);
    process.stdout.write(`  embedding ${result.embedding?.provider}/${result.embedding?.model}\n`);
    if (result.staged?.assets?.length) {
      process.stdout.write(`  assets    ${result.staged.assets.length} staged\n`);
    }
    process.stdout.write(`  tip: use skill agentsam-codebaseindex\n`);
  }
  return result;
}
