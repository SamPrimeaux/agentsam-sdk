/**
 * AgentSam Remote Control product manifest. Built from deployment configuration; nothing here
 * names a deployment, domain, account, machine or connection.
 */
export const RC_SCOPES = Object.freeze({
  machinesRead: 'terminal.read',
  terminalExecute: 'terminal.execute',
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
    description: 'List this account\'s registered runtime connections (machine, adapter, lane, health). Use a returned id as connection_id for rc.terminal.run.',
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
]);

export function buildRcManifest({ issuer, resource, name = 'agentsam-remote-control', version = '1.0.0', homepageUrl = null, paths = {} } = {}) {
  if (!/^https:\/\/[^?#]+$/.test(String(issuer || ''))) throw new Error('rc_manifest_issuer_required');
  if (!/^https:\/\/[^?#]+$/.test(String(resource || ''))) throw new Error('rc_manifest_resource_required');
  return Object.freeze({
    name, version,
    transport: { kind: 'streamable-http', path: new URL(resource).pathname },
    auth: { type: 'oauth', issuer, protected_resource_metadata: paths.protectedResourceMetadata || '/.well-known/oauth-protected-resource' },
    resource: { audience: resource, homepage_url: homepageUrl || undefined },
    default_scopes: [RC_SCOPES.machinesRead],
    scopes: Object.values(RC_SCOPES).map((scope) => ({ scope })),
    tools: RC_TOOLS,
  });
}
