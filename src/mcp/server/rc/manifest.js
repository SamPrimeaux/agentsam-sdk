/**
 * AgentSam Remote Control product manifest. Built from deployment configuration; nothing here
 * names a deployment, domain, account, machine or connection.
 */
export const RC_SCOPES = Object.freeze({
  machinesRead: 'terminal.read',
  machinesManage: 'terminal.manage',
  terminalExecute: 'terminal.execute',
  filesRead: 'file.read',
  filesWrite: 'file.write',
  containersRead: 'container.read',
  containersManage: 'container.manage',
  containerExecute: 'container.execute',
});

const readOnly = Object.freeze({ readOnlyHint: true, idempotentHint: true, openWorldHint: false });
const write = Object.freeze({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });

/**
 * The public catalog mirrors the account-owned agentsam-rc registry tools,
 * plus the legacy explicit-connection terminal name for existing MCP clients.
 * The health probe is the authenticated read-only machine-list operation; it is
 * deliberately not a customer-facing tool of its own.
 */
export const RC_TOOLS = Object.freeze([
  {
    name: 'rc.machines.list',
    title: 'List AgentSam machines',
    description: 'List this account\'s registered AgentSam machines and their agentsamd connections, runtime, platform and health. Credentials are never returned.',
    required_scopes: [RC_SCOPES.machinesRead],
    annotations: readOnly,
  },
  {
    name: 'rc.machine.pair',
    title: 'Pair an AgentSam machine',
    description: 'Create a one-time enrollment code for a new machine, or attach an agentsamd runtime to an existing machine instance.',
    required_scopes: [RC_SCOPES.machinesManage],
    annotations: write,
  },
  {
    name: 'rc.machine.update',
    title: 'Update an AgentSam machine',
    description: 'Update an account-owned machine connection name, execution lane, active/default state, priority or endpoint.',
    required_scopes: [RC_SCOPES.machinesManage],
    annotations: write,
  },
  {
    name: 'rc.machine.rotate',
    title: 'Rotate AgentSam machine credentials',
    description: 'Issue a replacement one-time pairing code without interrupting the current machine; credentials are replaced only after successful redemption.',
    required_scopes: [RC_SCOPES.machinesManage],
    annotations: write,
  },
  {
    name: 'rc.machine.revoke',
    title: 'Revoke AgentSam machine credentials',
    description: 'Revoke active runtime credentials and disable remote execution for the selected account-owned machine connection.',
    required_scopes: [RC_SCOPES.machinesManage],
    annotations: write,
  },
  {
    name: 'rc.machine.remove',
    title: 'Remove an AgentSam machine',
    description: 'Remove an account-owned machine registration and its connection credentials. The terminal.manage OAuth scope authorizes this operation.',
    required_scopes: [RC_SCOPES.machinesManage],
    annotations: write,
  },
  {
    name: 'rc.machine.tunnel',
    title: 'Configure an AgentSam machine tunnel',
    description: 'Set or clear the public HTTPS tunnel endpoint for an account-owned machine connection.',
    required_scopes: [RC_SCOPES.machinesManage],
    annotations: write,
  },
  {
    name: 'rc.fs.list',
    title: 'List directory',
    description: 'List files and folders in a directory on the machine behind an explicit connection_id. "~" is the machine home; relative paths resolve from home.',
    required_scopes: [RC_SCOPES.filesRead],
    annotations: readOnly,
  },
  {
    name: 'rc.fs.read',
    title: 'Read file',
    description: 'Read a text file on the machine behind an explicit connection_id. Returns content and its sha256 version.',
    required_scopes: [RC_SCOPES.filesRead],
    annotations: readOnly,
  },
  {
    name: 'rc.fs.write',
    title: 'Write file',
    description: 'Create a file, or replace one, on the machine behind an explicit connection_id. Replacing requires overwrite=true or the expected_sha256 from rc.fs.read.',
    required_scopes: [RC_SCOPES.filesWrite],
    annotations: write,
  },
  {
    name: 'rc.fs.edit',
    title: 'Edit file',
    description: 'Replace one exact, unique occurrence of old_text with new_text on the machine behind an explicit connection_id. Fails without changing anything if the match is missing or ambiguous.',
    required_scopes: [RC_SCOPES.filesWrite],
    annotations: write,
  },
  {
    name: 'rc.fs.mkdir',
    title: 'Create directory',
    description: 'Create a directory on the machine behind an explicit connection_id.',
    required_scopes: [RC_SCOPES.filesWrite],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'rc.fs.move',
    title: 'Move or rename',
    description: 'Move or rename a file or directory on the machine behind an explicit connection_id.',
    required_scopes: [RC_SCOPES.filesWrite],
    annotations: write,
  },
  {
    name: 'agentsam_terminal_sandbox',
    title: 'Terminal Sandbox',
    description: 'Run a command in the account-selected sandbox runtime. An optional connection_id selects a specific account-owned sandbox connection.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: write,
  },
  {
    name: 'agentsam_terminal_local',
    title: 'Terminal Local',
    description: 'Run a command on the account-selected local AgentSam machine. An optional connection_id selects a specific account-owned local connection.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: write,
  },
  {
    name: 'agentsam_terminal_remote',
    title: 'Terminal Remote',
    description: 'Run a command on the account-selected remote AgentSam machine. An optional connection_id selects a specific account-owned remote connection.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: write,
  },
  {
    name: 'rc.terminal.run',
    title: 'Run command on selected machine (compatibility)',
    description: 'Run a command on the explicit account-owned connection_id. Delegates to the same registered local, remote or sandbox terminal tool as the current lane-specific interface.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: write,
  },
  {
    name: 'rc.fs.search',
    title: 'Search files',
    description: 'Find files by name, or search file contents, under a directory on the machine behind an explicit connection_id. Skips .git, node_modules and similar unless hidden=true. Returns line numbers for content matches; page with next_offset.',
    required_scopes: [RC_SCOPES.filesRead],
    annotations: readOnly,
  },
  {
    name: 'rc.fs.stat',
    title: 'File info',
    description: 'Size, type, mode and modified time for a path on the machine behind an explicit connection_id.',
    required_scopes: [RC_SCOPES.filesRead],
    annotations: readOnly,
  },
  {
    name: 'rc.fs.remove',
    title: 'Remove file or directory',
    description: 'Delete a file, or a directory with recursive=true, on the machine behind an explicit connection_id.',
    required_scopes: [RC_SCOPES.filesWrite],
    annotations: write,
  },
  {
    name: 'rc.process.list',
    title: 'List processes',
    description: 'List running processes on the machine behind an explicit connection_id, optionally filtered by command substring.',
    required_scopes: [RC_SCOPES.machinesRead],
    annotations: readOnly,
  },
  {
    name: 'rc.process.kill',
    title: 'Signal a process',
    description: 'Send term, int, hup or kill to a process id on the machine behind an explicit connection_id. pid 1 and the AgentSam daemon are refused.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: write,
  },
  {
    name: 'rc.session.start',
    title: 'Start terminal session',
    description: 'Start a persistent shell on a machine. It keeps running between calls, so interactive programs, REPLs and long builds work. Returns a session id.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: write,
  },
  {
    name: 'rc.session.list',
    title: 'List terminal sessions',
    description: 'List terminal sessions for this account, optionally for one machine or status.',
    required_scopes: [RC_SCOPES.machinesRead],
    annotations: readOnly,
  },
  {
    name: 'rc.session.input',
    title: 'Send input to a terminal session',
    description: 'Type into a running terminal session. enter=true appends a newline, which runs the line.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: write,
  },
  {
    name: 'rc.session.output',
    title: 'Read terminal session output',
    description: 'Read buffered output from a terminal session by byte offset. Pass next_offset from the previous read to receive only new output.',
    required_scopes: [RC_SCOPES.machinesRead],
    annotations: readOnly,
  },
  {
    name: 'rc.session.signal',
    title: 'Signal a terminal session',
    description: 'Send int, term, hup or kill to the shell running in a terminal session.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: write,
  },
  {
    name: 'rc.session.close',
    title: 'Close a terminal session',
    description: 'End a terminal session and its shell.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: write,
  },
  {
    name: 'agentsam_terminal_output_get',
    title: 'Terminal Output Get',
    description: 'Read a bounded page of retained stdout or stderr for an account-owned terminal job. Full output is encrypted and retained for three days.',
    required_scopes: [RC_SCOPES.machinesRead],
    annotations: readOnly,
  },
  {
    name: 'container.list',
    title: 'List containers',
    description: 'List containers on the machine behind an explicit connection_id, with each container substrate readiness and setup guidance.',
    required_scopes: [RC_SCOPES.containersRead],
    annotations: readOnly,
  },
  {
    name: 'container.inspect',
    title: 'Inspect a container',
    description: 'Image, resources, mounts, published ports and state of one container.',
    required_scopes: [RC_SCOPES.containersRead],
    annotations: readOnly,
  },
  {
    name: 'container.create',
    title: 'Create a container',
    description: 'Create a container from an image on a ready substrate. Nothing is mounted, published or made read-only unless requested.',
    required_scopes: [RC_SCOPES.containersManage],
    annotations: write,
  },
  {
    name: 'container.start',
    title: 'Start a container',
    description: 'Start a container, or with scope provider start the container substrate service itself.',
    required_scopes: [RC_SCOPES.containersManage],
    annotations: write,
  },
  {
    name: 'container.stop',
    title: 'Stop a container',
    description: 'Stop a running container.',
    required_scopes: [RC_SCOPES.containersManage],
    annotations: write,
  },
  {
    name: 'container.connect',
    title: 'Open a container shell',
    description: 'Open an interactive shell session in a running container. Returns the session to attach to.',
    required_scopes: [RC_SCOPES.containerExecute],
    annotations: write,
  },
  {
    name: 'container.delete',
    title: 'Delete a container',
    description: 'Delete a container.',
    required_scopes: [RC_SCOPES.containersManage],
    annotations: write,
  },
]);

export function buildRcManifest({ issuer, resource, name = 'agentsam-remote-control', version = '1.0.0', homepageUrl = null, paths = {} } = {}) {
  if (!/^https:\/\/[^?#]+$/.test(String(issuer || ''))) throw new Error('rc_manifest_issuer_required');
  if (!/^https:\/\/[^?#]+$/.test(String(resource || ''))) throw new Error('rc_manifest_resource_required');
  return Object.freeze({
    name, version,
    transport: { kind: 'streamable-http', path: new URL(resource).pathname },
    auth: { type: 'oauth', issuer, protected_resource_metadata: paths.protectedResourceMetadata || '/.well-known/oauth-protected-resource' },
    resource: { audience: resource, homepage_url: homepageUrl || undefined },
    // Defaults are derived from read-only tools and required resource scopes.
    // Mutating scopes (terminal.manage, terminal.execute, file.write) remain opt-in.
    scopes: [...new Set(RC_TOOLS.flatMap((tool) => tool.required_scopes))].map((scope) => ({ scope })),
    tools: RC_TOOLS,
  });
}
