/**
 * AgentSam Remote Control product manifest. Built from deployment configuration; nothing here
 * names a deployment, domain, account, machine or connection.
 */
export const RC_SCOPES = Object.freeze({
  machinesRead: 'terminal.read',
  terminalExecute: 'terminal.execute',
  filesRead: 'file.read',
  filesWrite: 'file.write',
});

export const RC_TOOLS = Object.freeze([
  {
    name: 'rc.health',
    title: 'Remote Control status',
    description: 'Report that this AgentSam Remote Control server is reachable and which account the token acts for.',
    required_scopes: [RC_SCOPES.machinesRead],
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'rc.machines.list',
    title: 'List machine connections',
    description: 'List this account\'s registered agentsamd runtime connections (machine, lane, health). Legacy ExecOS connections are not Remote Control machines.',
    required_scopes: [RC_SCOPES.machinesRead],
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'rc.terminal.run',
    title: 'Run a command on a machine',
    description: 'Run one shell command on the machine behind an explicitly selected connection_id. The command runs on that connection or fails with a clear error; it never falls back to another machine or provider.',
    required_scopes: [RC_SCOPES.terminalExecute],
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'rc.fs.list',
    title: 'List a directory on a machine',
    description: 'List files and folders in a directory on the machine behind an explicit connection_id. Paths are on that machine; "~" is its home directory.',
    required_scopes: [RC_SCOPES.filesRead],
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'rc.fs.read',
    title: 'Read a file on a machine',
    description: 'Read a text file on the machine behind an explicit connection_id. Returns the content and its sha256 version.',
    required_scopes: [RC_SCOPES.filesRead],
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'rc.fs.write',
    title: 'Write a file on a machine',
    description: 'Create a file, or replace one, on the machine behind an explicit connection_id. Replacing an existing file requires overwrite=true or the expected_sha256 returned by rc.fs.read.',
    required_scopes: [RC_SCOPES.filesWrite],
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'rc.fs.edit',
    title: 'Edit a file on a machine',
    description: 'Replace one exact, unique occurrence of old_text with new_text in a text file on the machine behind an explicit connection_id. Fails, changing nothing, if old_text is missing or appears more than once.',
    required_scopes: [RC_SCOPES.filesWrite],
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'rc.fs.mkdir',
    title: 'Create a directory on a machine',
    description: 'Create a directory on the machine behind an explicit connection_id.',
    required_scopes: [RC_SCOPES.filesWrite],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'rc.fs.move',
    title: 'Move or rename a path on a machine',
    description: 'Move or rename a file or directory on the machine behind an explicit connection_id.',
    required_scopes: [RC_SCOPES.filesWrite],
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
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
    // Defaults are derived by the host from read-only tools and the resource's required scopes;
    // write scopes (file.write, terminal.execute) stay opt-in and keep their execution approvals.
    scopes: [...new Set(RC_TOOLS.flatMap((tool) => tool.required_scopes))].map((scope) => ({ scope })),
    tools: RC_TOOLS,
  });
}
