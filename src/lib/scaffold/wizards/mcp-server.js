import { MCP_RUNTIME_TARGETS } from '../templates/mcp-server/runtime-adapters.js';
import {
  text,
  select,
  confirm,
  isCancel,
  cancel,
} from '@clack/prompts';
import { createMcpServerProject, renderMcpCreationResult } from '../mcp-server.js';
import { listMcpServerPresets } from '../templates/mcp-server/presets.js';

function validateOptionalUrl(value, label) {
  const candidate = String(value || '').trim();
  if (!candidate) return undefined;
  try {
    const parsed = new URL(candidate);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      return `${label} must be an absolute HTTP(S) URL.`;
    }
  } catch {
    return `${label} must be an absolute HTTP(S) URL.`;
  }
  return undefined;
}

export async function runMcpServerWizard(options = {}) {
  const choose = options.selectImpl || select;
  const ask = options.textImpl || text;
  const approve = options.confirmImpl || confirm;
  const write = options.write || (value => process.stdout.write(value));
  const cancelled = () => { if (options.write) write('Cancelled. No files written.\n'); else cancel('Cancelled. No files written.'); return null; };

  const projectName = await ask({
    message: 'Project name?',
    placeholder: 'my-mcp-server',
    validate(value) {
      if (!String(value || '').trim()) return 'Enter a project name, for example my-mcp-server.';
      if (!/^[a-z0-9-]+$/.test(String(value).trim())) return 'Lowercase letters, numbers, and hyphens only.';
    },
  });
  if (isCancel(projectName)) return cancelled();

  const choice = await choose({
    message: 'Where should your MCP server run?',
    options: MCP_RUNTIME_TARGETS.map(target => ({
      value: target.runtime + ':' + target.transport, label: target.label, hint: target.hint,
    })),
    initialValue: 'node:stdio',
  });
  if (isCancel(choice)) return cancelled();
  const target = MCP_RUNTIME_TARGETS.find(target => target.runtime + ':' + target.transport === choice);
  if (!target) throw new Error('mcp_runtime_transport_unsupported');

  const presets = listMcpServerPresets();
  const preset = presets.length === 1 ? presets[0].key : await choose({
    message: 'Choose a tool preset',
    options: presets.map(item => ({ value: item.key, label: item.display_name, hint: item.description })),
  });
  if (isCancel(preset)) return cancelled();

  let authMode = target.transport === 'stdio' ? 'local' : 'oauth';
  if (target.runtime === 'node' && target.transport === 'streamable_http') {
    authMode = await choose({
      message: 'How should clients authenticate?',
      initialValue: 'oauth',
      options: [
        { value: 'oauth', label: 'OAuth', hint: 'Use your chosen identity provider; unconfigured requests fail closed' },
        { value: 'public', label: 'Local testing only', hint: 'No authentication; loopback only' },
      ],
    });
    if (isCancel(authMode)) return cancelled();
  }

  const issuer = authMode === 'oauth' ? await ask({
    message: 'OAuth issuer URL (optional now; required before use)',
    placeholder: 'https://identity.example.com',
    validate(value) { return validateOptionalUrl(value, 'OAuth issuer'); },
  }) : '';
  if (isCancel(issuer)) return cancelled();

  const audience = authMode === 'oauth' ? await ask({
    message: 'MCP resource URL (optional now; required before use)',
    placeholder: 'https://mcp.example.com/mcp',
    validate(value) { return validateOptionalUrl(value, 'MCP resource'); },
  }) : '';
  if (isCancel(audience)) return cancelled();

  const pythonSdkSource = target.runtime === 'python' ? await ask({
    message: 'Local AgentSam Python SDK source (optional; leave blank for published package)',
    placeholder: '/path/to/agentsam-sdk/python',
  }) : '';
  if (isCancel(pythonSdkSource)) return cancelled();

  const name = String(projectName).trim();
  const output = await ask({ message: 'Output directory', placeholder: './' + name, defaultValue: './' + name });
  if (isCancel(output)) return cancelled();
  const destination = String(output || './' + name).trim();
  const confirmed = await approve({
    message: 'Create ' + name + ' in ' + destination + ' (' + target.label + ', ' + authMode + ')?',
    initialValue: true,
  });
  if (isCancel(confirmed) || !confirmed) return cancelled();

  const result = await createMcpServerProject({
    projectName: name, preset, ...target, authMode, output: destination,
    pythonSdkSource: String(pythonSdkSource || '').trim(),
    issuer: String(issuer || '').trim(), audience: String(audience || '').trim(),
  }, { cwd: options.cwd });

  write(renderMcpCreationResult(result));
  return result;
}
