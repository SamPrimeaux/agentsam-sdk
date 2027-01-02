/** A requested permission must be explicitly present; corrupt and empty grants are not authority. */
export function assertCredentialScope(serialized: unknown, requested: string): void {
  let scopes: unknown;
  try { scopes = typeof serialized === 'string' ? JSON.parse(serialized) : serialized; }
  catch { scopes = null; }
  if (!Array.isArray(scopes) || scopes.some(s => typeof s !== 'string' || !s.trim()) || !scopes.includes(requested)) {
    throw Object.assign(new Error('credential_scope_not_granted'), { code: 'credential_scope_not_granted' });
  }
}
