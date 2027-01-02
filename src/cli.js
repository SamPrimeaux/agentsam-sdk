#!/usr/bin/env node

import pkg from '../package.json' with { type: 'json' };
import path from 'node:path';
const buildLocalScaffoldMeta = lazyCommand('./lib/local-scaffold.js', 'buildLocalScaffoldMeta');
const writeScaffoldFiles = lazyCommand('./lib/write-files.js', 'writeScaffoldFiles');
const initializeGitRepository = lazyCommand('./lib/init-git.js', 'initializeGitRepository');
const initializeLocalSqlite = lazyCommand('./local/sqlite.js', 'initializeLocalSqlite');
const printContextSummary = lazyCommand('./lib/detect-context.js', 'printContextSummary');
const runOllama = lazyCommand('./commands/ollama.js', 'runOllama');
const runModels = lazyCommand('./commands/models.js', 'runModels');
const runApp = lazyCommand('./commands/app.js', 'runApp');
const runProviders = lazyCommand('./commands/providers.js', 'runProviders');
const runEnv = lazyCommand('./commands/env.js', 'runEnv');
const runTunnel = lazyCommand('./commands/tunnel.js', 'runTunnel');
const runContainer = lazyCommand('./commands/container.js', 'runContainer');
const runDeploy = lazyCommand('./commands/deploy.js', 'runDeploy');
const runConnections = lazyCommand('./commands/connections.js', 'runConnections');
const runIdentityPreview = lazyCommand('./commands/identity-preview.js', 'runIdentityPreview');
const runIdentityInit = lazyCommand('./commands/identity-init.js', 'runIdentityInit');
const runContext = lazyCommand('./commands/context.js', 'runContext');
const runDb = lazyCommand('./commands/db.js', 'runDb');
const runStatus = lazyCommand('./commands/status.js', 'runStatus');
const runInteractive = lazyCommand('./commands/interactive.js', 'runInteractive');
const runShell = lazyCommand('./commands/shell.js', 'runShell');
import { isDirectoryArg, runDesktopOpen } from './cli/desktop-launch.js';
const runGoap = lazyCommand('./commands/goap.js', 'runGoap');
const runGoals = lazyCommand('./commands/goals.js', 'runGoals');
const runBrand = lazyCommand('./commands/brand.js', 'runBrand');
const runPlan = lazyCommand('./commands/plan.js', 'runPlan');
const runDockerize = lazyCommand('./commands/dockerize.js', 'runDockerize');
const runMini = lazyCommand('./commands/mini.js', 'runMini');
const runMerkle = lazyCommand('./commands/merkle.js', 'runMerkle');
const runDeployReceipt = lazyCommand('./commands/deploy-receipt.js', 'runDeployReceipt');
const runSecurity = lazyCommand('./commands/security.js', 'runSecurity');
const runPackage = lazyCommand('./commands/package.js', 'runPackage');
const runMerch = lazyCommand('./commands/merch.js', 'runMerch');
const runReceipts = lazyCommand('./commands/receipts.js', 'runReceipts');
const runRecon = lazyCommand('./commands/recon.js', 'runRecon');
const runCad = lazyCommand('./commands/cad.js', 'runCad');
const runMachine = lazyCommand('./commands/machine.js', 'runMachine');
const runEngine = lazyCommand('./commands/engine.js', 'runEngine');
const runSkills = lazyCommand('./commands/skills.js', 'runSkills');
const runSkill = lazyCommand('./commands/skill.js', 'runSkill');
const runEval = lazyCommand('./commands/eval.js', 'runEval');
const runMcp = lazyCommand('./commands/mcp.js', 'runMcp');
const runAgent = lazyCommand('./commands/agent.js', 'runAgent');
const runAcp = lazyCommand('./commands/acp.js', 'runAcp');
const runA2a = lazyCommand('./commands/a2a.js', 'runA2a');
const runSession = lazyCommand('./commands/resume.js', 'runSession');
const runCloudflare = lazyCommand('./commands/cloudflare.js', 'runCloudflare');
const runGo = lazyCommand('./commands/go.js', 'runGo');
const runRust = lazyCommand('./commands/rust.js', 'runRust');
const runWhoami = lazyCommand('./commands/whoami.js', 'runWhoami');
const runTerminal = lazyCommand('./commands/terminal.js', 'runTerminal');
const runApiKey = lazyCommand('./commands/api-key.js', 'runApiKey');
const runRc = lazyCommand('./commands/rc.js', 'runRc');
const runRemote = lazyCommand('./commands/remote.js', 'runRemote');
const runResume = lazyCommand('./commands/resume.js', 'runResume');
const runLogin = lazyCommand('./commands/account-auth.js', 'runLogin');
const runLogout = lazyCommand('./commands/account-auth.js', 'runLogout');
const runPlugins = lazyCommand('./commands/plugins.js', 'runPlugins');
const runCredentials = lazyCommand('./commands/credentials.js', 'runCredentials');
const runCheatSheet = lazyCommand('./commands/cheat-sheet.js', 'runCheatSheet');
const runCatalog = lazyCommand('./commands/catalog.js', 'runCatalog');
const runAuth = lazyCommand('./commands/auth.js', 'runAuth');
const runDoctor = lazyCommand('./commands/doctor.js', 'runDoctor');
const runHooks = lazyCommand('./commands/hooks.js', 'runHooks');
const runImessage = lazyCommand('./commands/imessage.js', 'runImessage');
const runSettings = lazyCommand('./commands/settings.js', 'runSettings');
const runCompute = lazyCommand('./commands/compute.js', 'runCompute');
const runGoogleCloud = lazyCommand('./commands/google-cloud.js', 'runGoogleCloud');
const runBilling = lazyCommand('./commands/billing.js', 'runBilling');
const runUpdate = lazyCommand('./commands/update.js', 'runUpdate');
const runSetup = lazyCommand('./commands/setup.js', 'runSetup');
const runRuntime = lazyCommand('./commands/runtime.js', 'runRuntime');
const runWorkflows = lazyCommand('./commands/workflows.js', 'runWorkflows');
const runRun = lazyCommand('./commands/run.js', 'runRun');
const applyPresetSelection = lazyCommand('./commands/product.js', 'applyPresetSelection');
const runAdd = lazyCommand('./commands/product.js', 'runAdd');
const runCapabilities = lazyCommand('./commands/product.js', 'runCapabilities');
const runDev = lazyCommand('./commands/product.js', 'runDev');
const runInspect = lazyCommand('./commands/product.js', 'runInspect');
const runAppServer = lazyCommand('./commands/app-server.js', 'runAppServer');
import { listPresets, resolvePreset } from './presets/index.js';
const getInstallableProductChoice = lazyCommand('./lib/init-options.js', 'getInstallableProductChoice');
const guidanceForRunTarget = lazyCommand('./lib/init-options.js', 'guidanceForRunTarget');
const listInitProjectTypeOptions = lazyCommand('./lib/init-options.js', 'listInitProjectTypeOptions');
const parseProjectTypeChoice = lazyCommand('./lib/init-options.js', 'parseProjectTypeChoice');
const RUN_TARGET_OPTIONS_LAZY = () => import('./lib/init-options.js').then((m) => m.RUN_TARGET_OPTIONS);
const resolveAccountAuth = lazyCommand('./lib/account-session.js', 'resolveAccountAuth');
import fs from 'node:fs';
const repositoryRoot = lazyCommand('./knowledge/config.js', 'repositoryRoot');
import { renderCommandHelp, renderHelpOverview, runHelp } from './ui/cli/help.js';
const hydrateSecureCredentials = lazyCommand('./security/local-vault.js', 'hydrateSecureCredentials');
import { getCliCommand, printAssistTip, suggestCliCommands } from './cli/command-catalog.js';
import { renderCliError } from '../packages/agentsam-errors/src/cli.js';
import { applyGlobalFlags, parseGlobalFlags, forwardCommandArgs } from './cli/global-flags.js';

const VERSION = pkg.version;

/** Lazy command loading: `agentsam --version` must never initialize iMessage,
 * CAD, Docker, billing, etc. A broken optional command fails only itself,
 * with the canonical error renderer — never the whole CLI at import time. */
function lazyCommand(specifier, exportName) {
  let cached = null;
  return async (...args) => {
    if (!cached) {
      try { cached = (await import(specifier))[exportName]; }
      catch (error) {
        const wrapped = new Error(`command module failed to load (${specifier}): ${error?.message || error}`);
        wrapped.cause = error; wrapped.code = 'AGENTSAM_COMMAND_LOAD_FAILED';
        throw wrapped;
      }
      if (typeof cached !== 'function') throw new Error(`command export missing: ${specifier} ${exportName}`);
    }
    return cached(...args);
  };
}

// Node's fetch throws a bare "fetch failed"; the real reason (ECONNREFUSED, ENOTFOUND, TLS) lives on error.cause.
function causeDetail(error) {
  const cause = error?.cause;
  if (!cause) return '';
  const code = cause.code ? String(cause.code) : '';
  const message = cause.message && cause.message !== error.message ? String(cause.message) : '';
  const detail = [code, message].filter(Boolean).join(' ');
  return detail ? ' (' + detail + ')' : '';
}

let pendingReauth = null;
function reportCliError(error) {
  if (error?.reauth) pendingReauth = error;
  if (error?.reported) return;
  const json = optionArgs.includes('--json');
  const rendered = renderCliError(error, { json }) + (json ? '' : causeDetail(error));
  console.error('\n' + rendered.split('\n').map(line => '  ' + line).join('\n') + '\n');
}


function printHelp() {
  console.log(renderHelpOverview(VERSION));
}


function parseInitArgs(argv) {
  const opts = {
    projectName: '',
    lane: 'fullstack',
    runTarget: 'local',
    yes: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--yes' || arg === '-y') opts.yes = true;
    else if (arg === '--name') opts.projectName = argv[++i] || '';
    else if (arg === '--lane') opts.lane = argv[++i] || 'fullstack';
    else if (arg === '--run-target' || arg === '--target') opts.runTarget = argv[++i] || 'local';
  }
  return opts;
}

function parseDeployArgs(argv) {
  const opts = { target: '', accountId: '', dryRun: false, plan: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') opts.target = argv[++i] || '';
    else if (arg === '--account-id') opts.accountId = argv[++i] || '';
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--plan') opts.plan = true;
  }
  return opts;
}

function parseCreateArgs(argv) {
  const opts = { projectName: '', preset: 'fullstack', runTarget: 'local', help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--preset') opts.preset = argv[++i] || 'fullstack';
    else if (arg === '--run-target' || arg === '--target') opts.runTarget = argv[++i] || 'local';
    else if (arg === '--yes' || arg === '-y') continue;
    else if (arg.startsWith('-')) throw new Error(`unknown create option: ${arg}`);
    else if (!opts.projectName) opts.projectName = arg;
    else throw new Error(`unexpected create argument: ${arg}`);
  }
  return opts;
}

async function runLocalInit(config) {
  const { projectName, lane, runTarget, prompt } = config;

  const meta = await buildLocalScaffoldMeta(
    { projectName, lane, runTarget },
    VERSION,
  );

  console.log(`
  ┌──────────────────────────────────────┐
  │  Agent Sam — local-first scaffold   │
  ├──────────────────────────────────────┤
  │  Name:     ${meta.projectName.padEnd(25)}│
  │  Lane:     ${meta.laneKey.padEnd(25)}│
  │  Run:      ${meta.runTarget.padEnd(25)}│
  └──────────────────────────────────────┘
  `);

  const dir = await writeScaffoldFiles(meta.projectName, meta.files);
  const git = await initializeGitRepository(dir);
  const db = await initializeLocalSqlite({
    dbPath: path.join(dir, '.agentsam', 'data', 'agentsam.sqlite'),
    schemaPath: path.join(dir, 'db', 'schema.sql'),
  });

  console.log(`
  ✓ Project      ${dir}
  ${git.ok ? '✓' : '⚠'} Git          ${git.ok ? 'initialized' : 'git not found; initialize it when available'}
  ✓ Environment  ${path.join(dir, '.env')}
  ✓ SQLite       ${db.dbPath} (${db.tables.length} tables)
  ✓ Local API    Node · http://127.0.0.1:8787
  ✓ Agent Sam     interactive CLI ready
  ✓ Run target   ${meta.runTarget}

  Next:`);
  console.log(`    cd ${meta.projectName}`);
  for (const step of meta.next_steps) {
    console.log(`    ${step}`);
  }

  if (meta.runTarget === 'local') {
    console.log(`
  Local is ready on this host. Cloudflare OAuth, GCP OAuth, and Docker are available when you want them:
    agentsam connections setup · agentsam google-cloud doctor · agentsam dockerize
  `);
  } else {
    console.log(`
  Guided path for ${meta.runTarget}:`);
    for (const step of await guidanceForRunTarget(meta.runTarget, { projectName: meta.projectName })) {
      console.log(`    ${step}`);
    }
    console.log('');
  }
  return { dir, meta };
}

async function initInteractive(partial = {}) {
  const { cancel, intro, isCancel, outro, select, text } = await import('@clack/prompts');
  const pick = (value) => {
    if (!isCancel(value)) return value;
    cancel('Agent Sam init cancelled.');
    const error = new Error('init_cancelled');
    error.code = 'AGENTSAM_INIT_CANCELLED';
    throw error;
  };

  intro('Create an Agent Sam project');

  const projectName = partial.projectName || pick(await text({
    message: 'Project name',
    placeholder: 'my-agent',
    validate(value) {
      if (!String(value || '').trim()) return 'Project name is required';
    },
  }));

  const typeOptions = await listInitProjectTypeOptions();
  const typeChoice = partial.projectType || pick(await select({
    message: 'What do you want to build?',
    initialValue: typeOptions[0]?.value || 'preset:fullstack',
    options: typeOptions.map((row) => ({
      value: row.value,
      label: row.label,
      hint: row.hint,
    })),
  }));
  const parsed = await parseProjectTypeChoice(typeChoice) || { kind: 'preset', id: 'fullstack' };

  if (parsed.kind === 'scaffold') {
    const { runScaffold } = await import('./lib/scaffold/index.js');
    await runScaffold(parsed.id);
    outro(`Scaffold ${parsed.id} ready`);
    return;
  }

  if (parsed.kind === 'product') {
    const product = await getInstallableProductChoice(parsed.id);
    if (!product?.action) throw new Error(`installable product action unavailable: ${parsed.id}`);
    if (product.action.kind === 'app') {
      const targetDir = path.resolve(process.cwd(), projectName);
      await runApp(['scaffold', product.action.id, targetDir]);
      outro(`Product ${parsed.id} scaffolded at ${projectName}`);
      return;
    }
    if (product.action.kind === 'scaffold') {
      const { runScaffold } = await import('./lib/scaffold/index.js');
      await runScaffold(product.action.id);
      outro(`Product ${parsed.id} scaffold ready`);
      return;
    }
    if (product.action.kind === 'rust-template') {
      await runRust(['new', projectName, '--template', product.action.template || 'shared-core']);
      outro(`Product ${parsed.id} scaffolded at ${projectName}`);
      return;
    }
    throw new Error(`unsupported installable product action: ${product.action.kind}`);
  }

  if (parsed.kind === 'app') {
    const targetDir = path.resolve(process.cwd(), projectName);
    console.log(`\n  Scaffolding app ${parsed.id} → ${targetDir}\n`);
    await runApp(['scaffold', parsed.id, targetDir]);
    outro(`App ${parsed.id} scaffolded at ${projectName}`);
    return;
  }

  const preset = resolvePreset(parsed.id);
  const laneKey = preset.lane || preset.id;

  const runTarget = partial.runTarget || pick(await select({
    message: 'Where will this run?',
    initialValue: 'local',
    options: (await RUN_TARGET_OPTIONS_LAZY()).map((row) => ({
      value: row.value,
      label: row.label,
      hint: row.hint,
    })),
  }));

  if (runTarget !== 'local') {
    const { detectContext, missingForInit } = await import('./lib/detect-context.js');
    const ctx = await detectContext();
    const missing = missingForInit(ctx, (await resolveAccountAuth({ env: process.env })).value, { runTarget });
    await printContextSummary(ctx);
    if (missing.length) {
      console.log(`  Missing for ${runTarget}: ${missing.join(', ')}`);
      console.log('  Use the guided commands printed after scaffold — the tooling is already shipped.\n');
    }
  }

  const created = await runLocalInit({ projectName, lane: laneKey, runTarget, prompt: null });
  await applyPresetSelection(created.dir, preset);
  outro(`Created ${projectName} (${preset.id} · ${runTarget})`);
}

async function initFromArgs(argv) {
  const opts = parseInitArgs(argv);
  if (!opts.projectName) {
    console.error('\n  ✗ --name is required for non-interactive init.\n');
    process.exit(1);
  }
  await runLocalInit({ ...opts, prompt: null });
}

async function runTuiCommand() {
  try {
    const code = await runInteractive();
    if (Number.isInteger(code) && code !== 0) process.exitCode = code;
  }
  catch (e) {
    if (e?.code !== 'AGENTSAM_SETUP_CANCELLED') {
      reportCliError(e);
      process.exitCode = 1;
    }
  }
}


let parsedGlobals;
try { parsedGlobals = parseGlobalFlags(process.argv.slice(2)); }
catch (error) { console.error('✗ ' + error.message); process.exit(2); }
applyGlobalFlags(parsedGlobals.flags);
if (parsedGlobals.flags.cwd) {
  try { process.chdir(parsedGlobals.flags.cwd); }
  catch { console.error('✗ --cwd directory not found: ' + parsedGlobals.flags.cwd); process.exit(2); }
}
const requestedCommand = parsedGlobals.flags.version ? '--version'
  : parsedGlobals.flags.help && !parsedGlobals.command ? '--help'
  : parsedGlobals.command;
// Keep the old top-level studio spelling as an undiscoverable compatibility
// redirect; the public product entry point is `agentsam open`.
const command = requestedCommand === 'studio' ? 'open'
  : requestedCommand && !requestedCommand.startsWith('-') ? (getCliCommand(requestedCommand)?.id || requestedCommand) : requestedCommand;
const rest = forwardCommandArgs(parsedGlobals);
const optionArgs = rest.includes('--') ? rest.slice(0, rest.indexOf('--')) : rest;
const helpRequested = optionArgs.includes('--help') || optionArgs.includes('-h');
// Local app launches and the static command guide require neither account
// credentials nor secure-storage hydration (including keychain prompts).
const lightweight = ['--version', '-v', '--help', '-h', 'help', 'open', 'cheat-sheet', 'update'].includes(command)
  || isDirectoryArg(command) || helpRequested || command === 'app-server';
if (!lightweight) await hydrateSecureCredentials(process.env);

const catalogEntry = command && !command.startsWith('-') ? getCliCommand(command) : null;
if (catalogEntry && process.stderr.isTTY && (parsedGlobals.flags.verbose || rest.includes('--verbose')) && command !== 'help' && !rest.includes('--help') &&
    !rest.includes('-h') && catalogEntry.skill &&
    catalogEntry.skill !== 'agentsam-app-fundamentals') {
  printAssistTip(catalogEntry);
}

try {
if (command === 'app-server') {
  // The native binary owns the whole surface, including --help and subcommands.
  try { process.exitCode = await runAppServer(rest); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'ast') {
  try { await (await import('./commands/ast.js')).runAst(rest); }
  catch (e) { reportCliError(e); process.exitCode = Number.isInteger(e?.exitCode) ? e.exitCode : 1; }
} else if (command === 'inspect' && (rest.includes('--help') || rest.includes('-h'))) {
  // Keep the existing inspect path/world-state help authoritative instead of a
  // generic registry stub that hides its positional argument and safety boundary.
  await runInspect(rest);
} else if (command === 'remote' && (rest.includes('--help') || rest.includes('-h'))) {
  // Remote owns a full lifecycle help (enroll-device, whoami, logout, report…);
  // the catalog summary must not shadow it for `remote [<sub>] --help`.
  try {
    const code = await runRemote(rest, { version: pkg.version });
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (['mcp', 'agent', 'acp', 'a2a', 'terminal', 'session'].includes(command) && helpRequested) {
  const handler = { mcp: runMcp, agent: runAgent, acp: runAcp, a2a: runA2a, terminal: runTerminal, session: runSession }[command];
  const result = await handler(rest);
  if (typeof result === 'number' && result !== 0) process.exitCode = result;
} else if (command && !command.startsWith('-') && helpRequested) {
  const entry = getCliCommand(command);
  if (!entry) { console.error('Unknown command: ' + command); process.exitCode = 2; }
  else console.log(renderCommandHelp(entry, VERSION));
} else if (command === '--version' || command === '-v') {
  console.log(VERSION);
} else if (command === 'help') {
  if (rest[0] === 'mcp') {
    const result = await runMcp([...rest.slice(1), '--help']);
    if (typeof result === 'number' && result !== 0) process.exitCode = result;
  } else await runHelp(rest, { version: VERSION });
} else if (command === '--help' || command === '-h') {
  if (rest.includes('--json')) await runHelp(['--json'], { version: VERSION });
  else printHelp();
} else if (!command) {
  if (parsedGlobals.flags.json) await runHelp(['--json'], { version: VERSION });
  else if (!parsedGlobals.flags.nonInteractive && process.stdin.isTTY && process.stdout.isTTY) {
    await runTuiCommand();
  } else {
    printHelp();
  }
} else if (command === 'open') {
  if (requestedCommand === 'studio' && !optionArgs.some(arg => ['--json', '--quiet', '-q'].includes(arg))) {
    console.error('Use agentsam open to launch AgentSam.');
  }
  process.exitCode = runDesktopOpen(rest);
} else if (isDirectoryArg(command)) {
  process.exitCode = runDesktopOpen([command, ...rest]);
} else if (command === 'explain' || command === 'assist' || (command === 'choose' && rest[0] === 'runtime')) {
  const code = await runCatalog(command === 'choose' ? 'choose' : command, command === 'choose' ? rest.slice(1) : rest);
  if (code) process.exitCode = code;
} else if (command === 'sam' || command === 'os') {
  const { runSam } = await import('./commands/sam.js');
  const result = await runSam(rest);
  if (result?.ok === false) process.exitCode = 2;
} else if (command === 'doctor') {
  try {
    const code = await runDoctor(rest);
    if (code) process.exitCode = code;
  } catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'auth') {
  try {
    const code = await runAuth(rest);
    if (code) process.exitCode = code;
  } catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'py') {
  const { runPythonCommand } = await import('./commands/python.js');
  const code = runPythonCommand(rest);
  if (code) process.exitCode = code;
} else if (command === 'create') {
  try {
    const opts = parseCreateArgs(rest);
    if (opts.help || !opts.projectName) {
      console.log(`agentsam create <name> --preset <${listPresets().map((row) => row.id).join('|')}> [--target local|cloudflare|gcp|docker]`);
    } else {
      const preset = resolvePreset(opts.preset);
      const created = await runLocalInit({ projectName: opts.projectName, lane: preset.lane, runTarget: opts.runTarget, prompt: null });
      await applyPresetSelection(created.dir, preset);
      console.log(`  ✓ Preset      ${preset.id}\n  ✓ Features    ${preset.features.join(', ') || 'none'}\n  ✓ Capabilities ${preset.capabilities.length}\n`);
    }
  } catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'add') {
  try { await runAdd(rest); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'plugins' || command === 'plugin') {
  try { await runPlugins(rest); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'install' && rest[0] === 'plugins') {
  try { await runPlugins(['install', ...rest.slice(1)]); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'dev') {
  try { await runDev(rest); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'inspect') {
  try { await runInspect(rest); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'engine') {
  try {
    const code = await runEngine(rest);
    if (typeof code === 'number' && code !== 0) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = e?.exitCode || 1;
  }
} else if (command === 'machine') {
  try {
    const code = await runMachine(rest);
    if (typeof code === 'number' && code !== 0) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = e?.exitCode || 1;
  }
} else if (command === 'capabilities') {
  try { await runCapabilities(rest); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'context') {
  try {
    await runContext(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = e?.exitCode || 1;
  }
} else if (command === 'status') {
  try {
    await runStatus(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'db') {
  try {
    await runDb(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'models') {
  try {
    await runModels(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'imessage' || command === 'settings') {
  try {
    const code = await (command === 'imessage' ? runImessage(rest) : runSettings(rest));
    if (typeof code === 'number' && code !== 0) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'hooks' || command === 'hook') {
  try {
    const code = await runHooks(rest);
    if (typeof code === 'number' && code !== 0) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'app' || command === 'apps') {
  try {
    await runApp(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'providers') {
  try {
    await runProviders(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'credentials' || command === 'credential') {
  try {
    const code = await runCredentials(rest);
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'cheat-sheet' || command === 'cheatsheet') {
  try {
    process.exitCode = (await runCheatSheet(rest, { version: VERSION })) || 0;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'setup') {
  try {
    const code = await runSetup(rest);
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'runtime' || command === 'agentsamd') {
  try {
    const code = await runRuntime(rest);
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'compute') {
  try {
    const code = await runCompute(rest);
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'google-cloud' || command === 'gcp' || command === 'gcloud') {
  try {
    const code = await runGoogleCloud(rest);
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'billing' || command === 'costs') {
  try {
    const code = await runBilling(rest);
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'update') {
  try {
    const code = await runUpdate(rest);
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'env') {
  try {
    await runEnv(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'eval') {
  try {
    const result = await runEval(rest);
    if (['replay', 'compare', 'grade', 'workflow-input'].includes(rest[0]) && result?.passed === false) process.exitCode = 1;
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (['agent', 'acp', 'a2a'].includes(command)) {
  try {
    const handler = { agent: runAgent, acp: runAcp, a2a: runA2a }[command];
    const result = await handler(rest);
    if (typeof result === 'number' && result !== 0) process.exitCode = result;
    else if (result?.ok === false) process.exitCode = 1;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'mcp') {
  try {
    await runMcp(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'cloudflare' || command === 'cf') {
  try {
    await runCloudflare(rest);
  } catch (e) {
    if (!e?.reported) reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'go') {
  try {
    await runGo(rest);
  } catch (e) {
    if (!e?.reported) reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'run' || command === 'runs') {
  try {
    await runRun(rest);
  } catch (e) {
    if (!e?.reported) reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'site') {
  try { await (await import('./commands/site-scrape.js')).runSiteScrape(rest); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'rust' || command === 'wasm' || command === 'rapid-rust') {
  try {
    if (!rest.length) {
      console.log('agentsam rust — native Rust build and tooling commands');
      console.log('  agentsam rust --help');
      console.log('  agentsam rust doctor');
      console.log('  agentsam rust status  (alias of doctor)');
    } else await runRust(rest);
  } catch (e) {
    // This command is a native CLI passthrough, not an HTTP request.
    // Preserve the real exit code and never classify a clap usage error as HTTP 500.
    if (Number.isInteger(e?.exitCode)) {
      console.error(`  rust command exited ${e.exitCode}; see native output above`);
    } else if (!e?.reported) reportCliError(e);
    process.exitCode = Number(e?.exitCode || 1);
  }
} else if (command === 'login') {
  try {
    await runLogin(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'logout') {
  try {
    await runLogout(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'whoami') {
  try {
    await runWhoami(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'terminal') {
  try {
    const result = await runTerminal(rest);
    if (result?.ok === false) process.exitCode = 1;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'remote') {
  try {
    const code = await runRemote(rest, { version: pkg.version });
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'rc' || command === 'remote-control') {
  try {
    const result = await runRc(rest);
    if (result?.ok === false) process.exitCode = 1;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'api-key' || command === 'apikey' || command === 'api-keys') {
  try {
    await runApiKey(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'session') {
  try {
    await runSession(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'resume') {
  try {
    await runResume(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'exec' || command === 'geaux') {
  try {
    const { runShell } = await import('./commands/shell.js');
    if (command === 'geaux' && rest.some((arg) => arg === '--skill' || arg.startsWith('--skill='))) throw new Error('Geaux selects its own skill; use agentsam exec to choose another.');
    const result = command === 'geaux' && !rest.length
      ? await runShell([], { skill: 'geaux' })
      : await runShell(['--exec', ...(command === 'geaux' ? ['--skill', 'geaux'] : []), ...rest], { interactive: false });
    if (result?.ok === false) process.exitCode = 1;
  } catch (e) {
    if (rest.includes('--json')) console.log(JSON.stringify({ schema:'agentsam.exec.v1', ok:false, status:e?.approval?.status || 'failed', error: e?.envelope || { code: e?.code || 'exec_failed', message: e?.message || String(e) }, ...(e?.approval ? { approval:e.approval } : {}) }));
    else reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'shell') {
  try {
    const result = await runShell(rest);
    if (Number.isInteger(result?.exitCode) && result.exitCode !== 0) process.exitCode = result.exitCode;
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'goals' || command === 'goal') {
  try {
    await runGoals(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'goap') {
  try {
    await runGoap(rest[0]?.startsWith('-') ? 'status' : rest[0], {
      cwd: process.cwd(),
      json: rest.includes('--json'), args: rest[0]?.startsWith('-') ? rest : rest.slice(1),
    });
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'brand') {
  try {
    await runBrand(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'plan') {
  try {
    await runPlan(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'ollama') {
  try {
    await runOllama(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'design') {
  const { runDesign } = await import('./commands/design.js');
  const code = await runDesign(rest);
  if (code) process.exitCode = code;
} else if (command === 'workflows' || command === 'workflow') {
  try {
    const code = await runWorkflows(rest);
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'container' || command === 'containers') {
  try {
    const code = await runContainer(rest);
    if (code) process.exitCode = code;
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'tunnel') {
  try {
    await runTunnel(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'connections' || command === 'connection') {
  try {
    await runConnections(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'deploy') {
  try {
    if (rest.includes('--help') || rest.includes('-h')) {
      console.log('agentsam deploy [--target <cloudflare|gcp|local>] [--account-id <id>] [--dry-run] [--plan]');
    } else await runDeploy(parseDeployArgs(rest));
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'dockerize') {
  try {
    await runDockerize(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else if (command === 'cad') {
  try {
    await runCad(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'package') {
  try {
    await runPackage(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'merch') {
  try {
    await runMerch(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'receipts') {
  try {
    await runReceipts(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'security' || command === 'sca') {
  await runSecurity(rest);
} else if (command === 'skills') {
  try {
    await runSkills(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'skill') {
  try {
    await runSkill(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'merkle') {
  await runMerkle(rest);
} else if (command === 'deploy-receipt') {
  await runDeployReceipt(rest);
} else if (command === 'recon') {
  await runRecon(rest);
} else if (command === 'mini') {
  try {
    await runMini(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'autorag') {
  try { await (await import('./commands/autorag.js')).runAutoRag(rest); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'codebaseindex' || command === 'ingest' || command === 'codebase-index') {
  try {
    await (await import('./commands/codebaseindex.js')).runCodebaseindex(rest);
  } catch (e) {
    if (e?.code !== 'AGENTSAM_CODEBASEINDEX_CANCELLED') {
      reportCliError(e);
      process.exitCode = 1;
    }
  }
} else if (command === 'memory') {
  try { await (await import('./commands/memory.js')).runMemory(rest); }
  catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'document') {
  try { await (await import('./commands/document.js')).runDocument(rest); }
  catch (e) { reportCliError(e); process.exitCode = Number.isInteger(e?.exitCode) ? e.exitCode : 1; }
} else if (['index', 'search', 'repo'].includes(command)) {
  try {
    const commands = await import('./commands/knowledge.js');
    await ({ index: commands.runKnowledge, search: commands.runSearch, repo: commands.runRepository })[command](rest);
  } catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'init') {
  try {
    const existing = !rest.includes('--name') && (rest.includes('.') || rest.includes('--existing') || rest.includes('--cwd') || fs.existsSync(path.join(await repositoryRoot(), '.git')));
    if (existing) await (await import('./commands/knowledge.js')).runRepositoryInit(rest);
    else if (rest.includes('--help') || rest.includes('-h')) printHelp();
    else if (rest.some((a) => a.startsWith('--'))) await initFromArgs(rest);
    else await initInteractive({});
  } catch (e) { reportCliError(e); process.exitCode = 1; }
} else if (command === 'identity') {
  const sub = rest[0];
  const identityProtocol = await import('./commands/identity-protocol.js');
  if (sub === 'preview') {
    try {
      await runIdentityPreview(rest.slice(1));
    } catch (e) {
      reportCliError(e);
      process.exit(1);
    }
  } else if (sub === 'init') {
    try {
      await runIdentityInit(rest);
    } catch (e) {
      reportCliError(e);
      process.exit(1);
    }
  } else if (sub === 'providers') {
    try {
      await identityProtocol.runIdentityProviders(rest.slice(1));
    } catch (e) {
      reportCliError(e);
      process.exit(1);
    }
  } else if (sub === 'plan') {
    try {
      await identityProtocol.runIdentityPlan(rest.slice(1));
    } catch (e) {
      reportCliError(e);
      process.exit(1);
    }
  } else if (sub === 'schema') {
    try {
      await identityProtocol.runIdentitySchema(rest.slice(1));
    } catch (e) {
      reportCliError(e);
      process.exit(1);
    }
  } else if (sub === 'resolve') {
    try {
      await identityProtocol.runIdentityResolve(rest.slice(1));
    } catch (e) {
      reportCliError(e);
      process.exit(1);
    }
  } else {
    identityProtocol.printIdentityHelp();
    process.exit(1);
  }
} else if (command === 'scaffold') {
  try {
    const { runScaffold } = await import('./lib/scaffold/index.js');
    await runScaffold(rest[0] ?? null);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
  }
} else {
  console.error(`\n  Unknown command: ${command}\n`);
  const suggestions = suggestCliCommands(command);
  if (suggestions.length) {
    console.error('  Did you mean:');
    for (const row of suggestions) {
      console.error(`    agentsam ${row.id}  — ${row.summary}`);
    }
    console.error('');
  }
  console.error('  See agentsam help or agentsam help --search <query>.');
  process.exitCode = 2;
}

} catch (error) {
  reportCliError(error);
  process.exitCode = error?.exitCode || 1;
}

// Credentials were rejected everywhere: in an interactive terminal, run the normal
// `agentsam login` (link + press ENTER, loopback handoff) instead of leaving the user
// with a dead end. Non-interactive/--json callers keep the structured error.
if (pendingReauth && process.stdin.isTTY && process.stdout.isTTY && !optionArgs.includes('--json') && command !== 'login') {
  try {
    console.error('  Your credentials were rejected. Signing in again:\n');
    await (await import('./commands/account-auth.js')).runLogin([]);
    console.error('\n  Signed in. Run your command again.\n');
    process.exitCode = 1;
  } catch (e) {
    console.error('  Sign-in did not complete: ' + (e?.message || e) + '\n  Run: agentsam login\n');
  }
}
