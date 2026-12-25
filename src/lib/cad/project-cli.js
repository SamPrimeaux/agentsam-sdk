import fs from 'node:fs';
import path from 'node:path';
import { runProjectWorkflow, CAD_PROJECT_WORKFLOWS } from './project-workflows.js';
import { FileProjectStore } from './project-store.js';
import { createProjectRuntime } from './project-runtime.js';

export function localProjectRuntime(root = process.cwd(), onProjectChanged) {
  return createProjectRuntime({
    store: new FileProjectStore(path.join(root, '.agentsam/cad/projects')),
    artifactRoot: path.join(root, '.agentsam/cad/artifacts'),
    onProjectChanged,
  });
}

export function formatProjectTools(tools) {
  const width = Math.max(...tools.map(t => t.name.length));
  return [
    `CAD project tools · ${tools.length} · canonical cad.project.v2`,
    '',
    ...tools.map(t => `  ${t.name.padEnd(width)}  ${t.description}`),
    '',
    'Machine output: agentsam cad project tools --json',
  ].join('\n');
}

export function formatProjectWorkflows(workflows) {
  const width = Math.max(...workflows.map(w => w.key.length));
  return [
    `CAD project workflows · ${workflows.length}`,
    '',
    ...workflows.flatMap(w => [
      `  ${w.key.padEnd(width)}  ${w.description}`,
      `  ${''.padEnd(width)}  steps: ${w.steps.join(' → ')}`,
    ]),
    '',
    'Run: agentsam cad project workflow <key> <input.json> [--root <dir>]',
    'Machine output: agentsam cad project workflows --json',
  ].join('\n');
}

export async function runProjectCli(args) {
  if (!args.length || args.includes('--help')) {
    console.log('agentsam cad project <get|validate|apply|save|restore|build|inspect|render|export|tools|workflows|workflow> <request.json> [--root <project-directory>] [--json]');
    return;
  }
  const names = {
    get: 'design_project_get', validate: 'design_project_validate', apply: 'design_apply_operation',
    save: 'design_project_save', restore: 'design_project_restore', build: 'design_model_build',
    inspect: 'design_model_inspect', render: 'design_model_render', export: 'design_model_export',
  };
  const json = args.includes('--json');
  const rootIndex = args.indexOf('--root');
  const root = rootIndex < 0 ? process.cwd() : path.resolve(args[rootIndex + 1]);
  const runtime = localProjectRuntime(root);
  if (args[0] === 'workflows') {
    console.log(json ? JSON.stringify(CAD_PROJECT_WORKFLOWS) : formatProjectWorkflows(CAD_PROJECT_WORKFLOWS));
    return CAD_PROJECT_WORKFLOWS;
  }
  if (args[0] === 'workflow') {
    const input = JSON.parse(fs.readFileSync(args[2] === '-' ? 0 : args[2], 'utf8'));
    const evidence = await runProjectWorkflow(runtime, args[1], input, {
      evidenceRoot: path.join(root, '.agentsam/cad/workflow-runs'),
    });
    console.log(JSON.stringify(evidence));
    return evidence;
  }
  if (args[0] === 'invoke') {
    const input = JSON.parse(Buffer.from(args[2], 'base64url').toString('utf8'));
    const result = await runtime.execute(args[1], input);
    console.log(JSON.stringify(result));
    return result;
  }
  if (args[0] === 'tools') {
    const tools = runtime.catalog();
    console.log(json ? JSON.stringify(tools) : formatProjectTools(tools));
    return tools;
  }
  const tool = names[args[0]];
  if (!tool) throw new Error('unknown_project_command');
  const request = JSON.parse(fs.readFileSync(args[1] === '-' ? 0 : args[1], 'utf8'));
  const result = await runtime.execute(tool, request);
  console.log(JSON.stringify(result));
  return result;
}
