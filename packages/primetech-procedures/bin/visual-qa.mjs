#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { runResponsiveVisualQa } from '../src/creative/responsive-qa.js';

const HELP = `PrimeTech Visual QA\n\nUsage:\n  primetech-visual-qa --config <path> [options]\n\nOptions:\n  --config <path>          JSON config file (required)\n  --workflow <id>          Workflow ID inside workflowCollectionPath\n  --url <url>              Override the target base URL\n  --target-preset <id>     Select a target preset from the workflow\n  --output <path>          Override the evidence output directory\n  --baseline <path>        Directory containing approved baseline screenshots\n  --storage-state <path>   Playwright storage-state file for authenticated pages\n  --browser <name>         chromium, firefox or webkit (default: chromium)\n  --headed                 Show the browser instead of running headless\n  --help                   Show this help\n\nThe runner never overwrites approved baselines. Missing baselines or non-critical findings produce a review result, not a false green.\n`;

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') result.help = true;
    else if (arg === '--headed') result.headless = false;
    else if (['--config', '--workflow', '--url', '--target-preset', '--output', '--baseline', '--storage-state', '--browser'].includes(arg)) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      result[arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
      index += 1;
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { process.stdout.write(HELP); process.exitCode = 0; }
  else {
    if (!args.config) throw new Error('A --config path is required.');
    const projectRoot = process.cwd();
    const configPath = path.resolve(projectRoot, args.config);
    const relative = path.relative(projectRoot, configPath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('The config file must be inside the current project.');
    const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
    const result = await runResponsiveVisualQa({
      projectRoot,
      ...config,
      ...(args.workflow ? { workflowId: args.workflow } : {}),
      ...(args.url ? { baseUrl: args.url } : {}),
      ...(args.targetPreset ? { targetPreset: args.targetPreset } : {}),
      ...(args.output ? { outputDir: args.output } : {}),
      ...(args.baseline ? { baselineDir: args.baseline } : {}),
      ...(args.storageState ? { storageStatePath: args.storageState } : {}),
      ...(args.browser ? { browserName: args.browser } : {}),
      ...(args.headless !== undefined ? { headless: args.headless } : {}),
    });
    process.stdout.write(`${result.status.toUpperCase()} · ${result.workflowId}\n`);
    process.stdout.write(`${JSON.stringify(result.summary, null, 2)}\n`);
    process.stdout.write(`JSON report: ${result.reportPath}\nHTML report: ${result.htmlReportPath}\n`);
    if (result.status === 'fail') process.exitCode = 1;
  }
} catch (error) {
  process.stderr.write(`${error?.message || error}\n`);
  process.stderr.write('Run `primetech-visual-qa --help` for usage.\n');
  process.exitCode = 1;
}
