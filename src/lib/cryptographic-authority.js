// Safe client-side projection of optional hosted ASRust evidence. Older hosts
// have no evidence; never synthesize verification from a scope catalog.
export function projectCryptographicAuthority(context) {
  const authenticated = context?.authenticated === true && Boolean(context?.account_id);
  const evidence = authenticated ? context.cryptographic_authority : null;
  const validSources = context?.auth_type === 'api_key'
    ? ['asrust', 'identity_registry'] : context?.auth_type === 'local_studio_session' ? ['auth_sessions'] : [];
  const source = validSources.includes(evidence?.source) ? evidence.source : 'unknown';
  const binding = ['responded', 'bound_unverified', 'not_bound', 'unavailable'].includes(evidence?.binding_state)
    ? evidence.binding_state : 'unknown';
  const kms = binding === 'responded' && ['configured', 'not_configured'].includes(evidence?.kms_state)
    ? evidence.kms_state : 'unknown';
  const scopes = Array.isArray(context?.tokenPermissions ?? context?.token_permissions)
    ? (context.tokenPermissions ?? context.token_permissions) : [];
  // Derive from the selected, verified account API credential, not session
  // wildcard or offered catalog. No network operation is asserted here.
  const explicit = authenticated && context?.auth_type === 'api_key'
    ? scopes.filter(scope => typeof scope === 'string' && /^kms\.[a-z0-9_.]+$/.test(scope)) : [];
  return { source, binding_state: binding, kms_state: kms,
    explicit_kms_scopes: [...new Set(explicit)], operations_verified: false };
}
