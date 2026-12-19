#!/usr/bin/env node

import pkg from '../package.json' with { type: 'json' };
import { cancel, intro, isCancel, outro, select, text } from '@clack/prompts';
import path from 'node:path';
import { buildLocalScaffoldMeta } from './lib/local-scaffold.js';
import { writeScaffoldFiles } from './lib/write-files.js';
import { initializeGitRepository } from './lib/init-git.js';
import { initializeLocalSqlite } from './local/sqlite.js';
import { printContextSummary } from './lib/detect-context.js';
import { runOllama } from './commands/ollama.js';
import { runModels } from './commands/models.js';
import { runApp } from './commands/app.js';
import { runProviders } from './commands/providers.js';
import { runEnv } from './commands/env.js';
import { runTunnel } from './commands/tunnel.js';
import { runContainer } from './commands/container.js';
import { runDeploy } from './commands/deploy.js';
import { runConnections } from './commands/connections.js';
import { runIdentityPreview } from './commands/identity-preview.js';
import { runIdentityInit } from './commands/identity-init.js';
import { runContext } from './commands/context.js';
import { runDb } from './commands/db.js';
import { runStatus } from './commands/status.js';
import { runInteractive } from './commands/interactive.js';
import { runShell } from './commands/shell.js';
import { DesktopLaunchError, isDirectoryArg, launchDesktop, resolveProjectDir } from './cli/desktop-launch.js';
import { runGoap } from './commands/goap.js';
import { runGoals } from './commands/goals.js';
import { runBrand } from './commands/brand.js';
import { runPlan } from './commands/plan.js';
import { runDockerize } from './commands/dockerize.js';
import { runMini } from './commands/mini.js';
import { runMerkle } from './commands/merkle.js';
import { runDeployReceipt } from './commands/deploy-receipt.js';
import { runSecurity } from './commands/security.js';
import { runPackage } from './commands/package.js';
import { runMerch } from './commands/merch.js';
import { runReceipts } from './commands/receipts.js';
import { runRecon } from './commands/recon.js';
import { runCad } from './commands/cad.js';
import { runMachine } from './commands/machine.js';
import { runEngine } from './commands/engine.js';
import { runSkills } from './commands/skills.js';
import { runSkill } from './commands/skill.js';
import { runEval } from './commands/eval.js';
import { runMcp } from './commands/mcp.js';
import { runCloudflare } from './commands/cloudflare.js';
import { runGo } from './commands/go.js';
import { runRust } from './commands/rust.js';
import { runWhoami } from './commands/whoami.js';
import { runTerminal } from './commands/terminal.js';
import { runApiKey } from './commands/api-key.js';
import { runRc } from './commands/rc.js';
import { runRemote } from './commands/remote.js';
import { runResume } from './commands/resume.js';
import { runLogin, runLogout } from './commands/account-auth.js';
import { runPlugins } from './commands/plugins.js';
import { runCredentials } from './commands/credentials.js';
import { runCheatSheet } from './commands/cheat-sheet.js';
import { runCatalog } from './commands/catalog.js';
import { runAuth } from './commands/auth.js';
import { runDoctor } from './commands/doctor.js';
import { runHooks } from './commands/hooks.js';
import { runImessage } from './commands/imessage.js';
import { runSettings } from './commands/settings.js';
import { runCompute } from './commands/compute.js';
import { runGoogleCloud } from './commands/google-cloud.js';
import { runBilling } from './commands/billing.js';
import { runUpdate } from './commands/update.js';
import { runSetup } from './commands/setup.js';
import { runRuntime } from './commands/runtime.js';
import { runWorkflows } from './commands/workflows.js';
import { runRun } from './commands/run.js';
import { applyPresetSelection, runAdd, runCapabilities, runDev, runInspect } from './commands/product.js';
import { listPresets, resolvePreset } from './presets/index.js';
import {
  getInstallableProductChoice,
  guidanceForRunTarget,
  listInitProjectTypeOptions,
  parseProjectTypeChoice,
  RUN_TARGET_OPTIONS,
} from './lib/init-options.js';
import { resolveAccountAuth } from './lib/account-session.js';
import fs from 'node:fs';
import { repositoryRoot } from './knowledge/config.js';
import { renderDiagnosticError } from './errors/index.js';
import { renderHelpOverview, runHelp } from './ui/cli/help.js';
import { hydrateSecureCredentials } from './security/local-vault.js';
import { getCliCommand, printAssistTip, suggestCliCommands } from './cli/command-catalog.js';
import { renderCliError } from '../packages/agentsam-errors/src/cli.js';

const VERSION = pkg.version;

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
  const json = process.argv.includes('--json');
  const rendered = error?.envelope
    ? renderCliError(error, { json })
    : ['provider','transport'].includes(error?.domain)
      ? renderDiagnosticError(error)
      : '✗ ' + (error?.message || String(error)) + causeDetail(error) + '\n  next: Run agentsam ' +
        (process.argv[2] || 'help') + ' --help for usage.';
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

  const meta = buildLocalScaffoldMeta(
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

  const dir = writeScaffoldFiles(meta.projectName, meta.files);
  const git = initializeGitRepository(dir);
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
    for (const step of guidanceForRunTarget(meta.runTarget, { projectName: meta.projectName })) {
      console.log(`    ${step}`);
    }
    console.log('');
  }
  return { dir, meta };
}

async function initInteractive(partial = {}) {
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

  const typeOptions = listInitProjectTypeOptions();
  const typeChoice = partial.projectType || pick(await select({
    message: 'What do you want to build?',
    initialValue: typeOptions[0]?.value || 'preset:fullstack',
    options: typeOptions.map((row) => ({
      value: row.value,
      label: row.label,
      hint: row.hint,
    })),
  }));
  const parsed = parseProjectTypeChoice(typeChoice) || { kind: 'preset', id: 'fullstack' };

  if (parsed.kind === 'scaffold') {
    const { runScaffold } = await import('./lib/scaffold/index.js');
    await runScaffold(parsed.id);
    outro(`Scaffold ${parsed.id} ready`);
    return;
  }

  if (parsed.kind === 'product') {
    const product = getInstallableProductChoice(parsed.id);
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
    options: RUN_TARGET_OPTIONS.map((row) => ({
      value: row.value,
      label: row.label,
      hint: row.hint,
    })),
  }));

  if (runTarget !== 'local') {
    const { detectContext, missingForInit } = await import('./lib/detect-context.js');
    const ctx = await detectContext();
    const missing = missingForInit(ctx, resolveAccountAuth({ env: process.env }).value, { runTarget });
    printContextSummary(ctx);
    if (missing.length) {
      console.log(`  Missing for ${runTarget}: ${missing.join(', ')}`);
      console.log('  Use the guided commands printed after scaffold — the tooling is already shipped.\n');
    }
  }

  const created = await runLocalInit({ projectName, lane: laneKey, runTarget, prompt: null });
  applyPresetSelection(created.dir, preset);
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
  try { await runInteractive(); }
  catch (e) {
    if (e?.code !== 'AGENTSAM_SETUP_CANCELLED') {
      reportCliError(e);
      process.exitCode = 1;
    }
  }
}

/** Desktop-first: open/focus AgentSam Local Studio, optionally at a project directory. */
function runDesktopCommand(dirArg) {
  try {
    const projectDir = resolveProjectDir(dirArg);
    launchDesktop({ projectDir });
  } catch (e) {
    if (!(e instanceof DesktopLaunchError)) throw e;
    console.error(e.message);
    process.exitCode = e.code === 'path_not_found' || e.code === 'path_not_directory' || e.code === 'invalid_path' ? 2 : 1;
  }
}

const command = process.argv[2];
const rest = process.argv.slice(3);

hydrateSecureCredentials(process.env);

const catalogEntry = command && !command.startsWith('-') ? getCliCommand(command) : null;
if (catalogEntry && command !== 'help' && !rest.includes('--help') &&
    !rest.includes('-h') && catalogEntry.skill &&
    catalogEntry.skill !== 'agentsam-app-fundamentals') {
  printAssistTip(catalogEntry);
}

try {
if (command === 'ast') {
  try { await (await import('./commands/ast.js')).runAst(rest); }
  catch (e) { reportCliError(e); process.exitCode = Number.isInteger(e?.exitCode) ? e.exitCode : 1; }
} else if (command === 'inspect' && (rest.includes('--help') || rest.includes('-h'))) {
  // Keep the existing inspect path/world-state help authoritative instead of a
  // generic registry stub that hides its positional argument and safety boundary.
  await runInspect(rest);
} else if (command && !command.startsWith('-') && (rest.includes('--help') || rest.includes('-h'))) {
  const entry = getCliCommand(command);
  if (!entry) { console.error('Unknown command: ' + command); process.exitCode = 2; }
  else { console.log('agentsam '+entry.id+' — '+entry.summary); for (const u of entry.usage?.length ? entry.usage : ['agentsam '+entry.id+' [--help]']) console.log('  '+u); }
} else if (command === '--version' || command === '-v') {
  console.log(VERSION);
} else if (command === 'help') {
  await runHelp(rest, { version: VERSION });
} else if (command === '--help' || command === '-h') {
  printHelp();
} else if (!command) {
  if (process.stdin.isTTY && process.stdout.isTTY) {
    await runTuiCommand();
  } else {
    printHelp();
  }
} else if (command === 'open' || command === 'desktop' || command === 'studio') {
  runDesktopCommand(rest.find((a) => !a.startsWith('-')) ?? null);
} else if (isDirectoryArg(command)) {
  runDesktopCommand(command);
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
      applyPresetSelection(created.dir, preset);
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
    process.exit(1);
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
    process.exitCode = runCheatSheet(rest, { version: VERSION }) || 0;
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
    await runEval(rest);
  } catch (e) {
    reportCliError(e);
    process.exit(1);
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
    runLogout(rest);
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
    const code = await runRemote(rest);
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
} else if (command === 'resume') {
  try {
    await runResume(rest);
  } catch (e) {
    reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'exec') {
  try {
    const { runShell } = await import('./commands/shell.js');
    const result = await runShell(['--exec', ...rest], { interactive: false });
    if (result?.ok === false) process.exitCode = 1;
  } catch (e) {
    if (rest.includes('--json')) console.log(JSON.stringify({ schema:'agentsam.exec.v1', ok:false, status:e?.approval?.status || 'failed', error: e?.envelope || { code: e?.code || 'exec_failed', message: e?.message || String(e) }, ...(e?.approval ? { approval:e.approval } : {}) }));
    else reportCliError(e);
    process.exitCode = 1;
  }
} else if (command === 'shell') {
  try {
    await runShell(rest);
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
    runSkills(rest);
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
    const existing = !rest.includes('--name') && (rest.includes('.') || rest.includes('--existing') || rest.includes('--cwd') || fs.existsSync(path.join(repositoryRoot(), '.git')));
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
      if (row.skill) console.error(`      tip: use skill ${row.skill}`);
    }
    console.error('');
  }
  printHelp();
  process.exitCode = 2;
}

} catch (error) {
  reportCliError(error);
  process.exitCode = error?.exitCode || 1;
}

// Credentials were rejected everywhere: in an interactive terminal, run the normal
// `agentsam login` (link + press ENTER, loopback handoff) instead of leaving the user
// with a dead end. Non-interactive/--json callers keep the structured error.
if (pendingReauth && process.stdin.isTTY && process.stdout.isTTY && !process.argv.includes('--json') && command !== 'login') {
  try {
    console.error('  Your credentials were rejected. Signing in again:\n');
    await (await import('./commands/account-auth.js')).runLogin([]);
    console.error('\n  Signed in. Run your command again.\n');
    process.exitCode = 1;
  } catch (e) {
    console.error('  Sign-in did not complete: ' + (e?.message || e) + '\n  Run: agentsam login\n');
  }
}
