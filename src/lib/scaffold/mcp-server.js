import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileTree } from './writer.js';
import {
  mcpServerTemplates,
  resolveMcpServerTemplateConfig,
} from './templates/mcp-server/index.js';

async function directoryHasEntries(dir) {
  try {
    const entries = await fs.readdir(dir);
    return entries.length > 0;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export async function createMcpServerProject(input = {}, options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const pythonSdkSource = input.pythonSdkSource ? path.resolve(cwd, input.pythonSdkSource) : '';
  if (pythonSdkSource) {
    const manifest = await fs.readFile(path.join(pythonSdkSource, 'pyproject.toml'), 'utf8');
    if (!/^name\s*=\s*"agentsam-sdk"/m.test(manifest)) throw new Error('mcp_python_sdk_source_invalid');
    await fs.access(path.join(pythonSdkSource, 'agentsam_sdk', 'mcp', '__init__.py'));
  }
  const config = resolveMcpServerTemplateConfig({...input, pythonSdkSource});
  const outputDir = path.resolve(cwd, input.outputDir || input.output || config.projectName);
  const force = Boolean(input.force || options.force);

  if (!force && await directoryHasEntries(outputDir)) {
    throw new Error(`mcp_output_not_empty:${outputDir}`);
  }

  const files = mcpServerTemplates(config);
  const manifest = JSON.parse(files['agentsam.mcp.json']);
  await writeFileTree(outputDir, files);

  return Object.freeze({
    ok: true,
    preset: config.preset,
    project_name: config.projectName,
    display_name: config.displayName,
    output_dir: outputDir,
    file_count: Object.keys(files).length,
    tool_count: manifest.tools.length,
    tool_names: manifest.tools.map((tool) => tool.name),
    auth_mode: config.authMode,
    install_command: config.runtime === 'python' ? 'uv sync' : 'npm install',
    test_command: config.runtime === 'python' ? 'uv run python -m unittest discover -s tests' : 'npm test',
    dev_command: config.runtime === 'python' ? 'uv run python server.py' : 'npm run dev',
    manifest_path: path.join(outputDir, 'agentsam.mcp.json'),
    runtime: config.runtime,
    transport: config.transport,
    endpoint_path: config.transport === 'stdio' ? null : '/mcp',
  });
}

// Print standalone, shell-safe commands without installing or deploying anything.
export function renderMcpCreationResult(result) {
  const dir = "'" + result.output_dir.replace(/'/g, "'\\''") + "'";
  const command = action => '    agentsam mcp factory ' + action + ' ' + dir;
  return [
    '', '  ✓ Created MCP server: ' + result.display_name,
    '    Directory: ' + result.output_dir,
    '    Runtime:   ' + result.runtime + ' · ' + result.transport,
    '    Tools:     ' + result.tool_count,
    '    Auth:      ' + result.auth_mode,
    '', '  Next steps (run one at a time):',
    command('validate'), command('install'), command('test'),
    ...(result.transport === 'stdio'
      ? ['', '  Inspect tools from this trusted local project:', command('project-tools') + ' --trust-project',
         '  For client configuration, see the generated README.md. The client launches the stdio process.']
      : ['', '  Start a development server:', command('dev'),
         ...(result.auth_mode === 'oauth' ? ['  Configure your OAuth issuer, resource audience, and token verifier before authenticated use.'] : []),
         ...(result.auth_mode === 'public' ? ['  Local loopback testing only; do not expose this unauthenticated server.'] : []),
         ...(result.runtime === 'cloudflare-worker' ? ['  Deployment is separate and explicitly opt-in.'] : [])]),
    '',
  ].join('\n') + '\n';
}
