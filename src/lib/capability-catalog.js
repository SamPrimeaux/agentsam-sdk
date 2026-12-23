// Discovery only: no tool invocation, grant mutation or provider probes.
export function projectCapabilityCatalog(manifest, context = null) {
  const authenticated = context?.authenticated === true;
  const catalog = authenticated ? context.capability_catalog : null;
  const tools = authenticated ? context.tool_catalog : null;
  const provider = authenticated ? context.provider_inventory : null;
  const scopes = authenticated && Array.isArray(context.tokenPermissions) ? context.tokenPermissions : [];
  return {
    ...manifest,
    account: {
      state: authenticated ? 'authenticated' : 'unverified',
      account_id: authenticated ? context.account_id : null,
      credential_scopes: scopes,
      capability_catalog: catalog || { state: 'unavailable', capabilities: [] },
      tool_catalog: tools || { state: 'unavailable', tools: [] },
      provider_grants: provider?.state === 'observed' ? { state: provider.state, grants: provider.grants || [] } : { state: provider?.state || 'unavailable', grants: [] },
    },
  };
}

export function renderCapabilityCatalog(view, { stableOnly = false, accountOnly = false } = {}) {
  const lines = ['AgentSam · Capabilities and tools', ''];
  const local = Object.values(view.capabilities || {}).filter(row => !stableOnly || row.status === 'stable');
  if (!accountOnly) {
    lines.push(`SDK capabilities · ${local.length} declared (not verified runnable)`);
    for (const row of local) lines.push(`  ${row.id}  [${row.status || 'declared'}${row.api_only ? ', package API; no host handler' : ''}]  ${row.description || ''}`);
  }
  const account = view.account;
  const catalog = account.capability_catalog;
  const tools = account.tool_catalog;
  lines.push('', `Account · ${account.account_id || account.state}`, `  Credential scopes: ${account.credential_scopes.join(', ') || '(not verified)'}`,
    `Hosted capability definitions · ${catalog.state}${catalog.state === 'verified' ? ' · ' + catalog.capabilities.length : ''}`);
  for (const row of catalog.capabilities || []) lines.push(`  ${row.capability_key}  [${row.is_mutating ? 'write' : 'read'}]  ${row.description || ''}`);
  lines.push('', `Hosted tools · ${tools.state}${tools.state === 'observed' ? ' · ' + tools.tools.length + ' records' : ''}`);
  for (const row of tools.tools || []) {
    const status = !Number(row.is_active) ? 'disabled' : Number(row.is_degraded) ? 'degraded' : 'registered';
    lines.push(`  ${row.tool_key || row.tool_name}  [${row.is_global ? 'global' : 'account'}, ${status}${row.plugin_key ? ', ' + row.plugin_key : ''}${Number(row.requires_approval) ? ', approval required' : ''}]  ${row.description || ''}`);
  }
  lines.push('', `Provider grant records · ${account.provider_grants.state}`);
  for (const grant of account.provider_grants.grants) {
    lines.push(`  ${grant.provider_key} · ${grant.revoked_at ? 'revoked' : 'recorded'} · ${(grant.scopes || []).length} scopes`);
    for (const scope of grant.scopes || []) lines.push('    ' + scope);
  }
  lines.push('', 'Catalog definitions and recorded grants do not imply handler readiness or permission to execute.');
  return lines.join('\n');
}
