/** Resolve immutable provider subject through canonical account ownership. Never match by email. */
export async function resolveOpenAIAccount(adapter, profile, { linkUserId } = {}) {
  const error = code => Object.assign(new Error(code), { code });
  const active = user => user && user.status === 'active' &&
    (!Object.hasOwn(user, 'account_status') || user.account_status === 'active');
  let user = await adapter.findUserByProvider('openai', profile.subject);
  if (user && linkUserId && user.id !== linkUserId) throw error('openai_identity_conflict');
  if (!user && !profile.email) throw error('openai_email_verification_required');
  if (!user && linkUserId) user = await adapter.findUserById(linkUserId);
  if (user && !active(user)) throw error('account_not_active');
  if (linkUserId && !user) throw error('account_not_active');
  if (!user) {
    const conflict = adapter.findOpenAIEmailConflict
      ? await adapter.findOpenAIEmailConflict(profile.email) : await adapter.findUserByEmail(profile.email);
    if (conflict) throw error('openai_explicit_link_required');
    // IAM's existing account/user + membership batch also inserts verified email and
    // immutable subject. Portable adapters preserve their own existing store contract.
    user = await adapter.createUser({ email: profile.email, displayName: profile.name,
      passwordHash: null, salt: null, openAIProfile: profile });
  }
  if (!active(user)) throw error('account_not_active');
  const accountId = adapter.findOpenAIPersonalAccount ? await adapter.findOpenAIPersonalAccount(user.id) : user.id;
  if (!accountId || (user.openai_account_id && user.openai_account_id !== accountId)) throw error('account_not_active');
  await adapter.upsertProviderIdentity({ accountId, provider: 'openai', providerSubject: profile.subject, email: user.email });
  // Read the binding back before issuing any session (including explicit linking).
  const bound = await adapter.findUserByProvider('openai', profile.subject);
  if (!active(bound) || bound.id !== user.id) throw error('openai_identity_conflict');
  return { user: bound, accountId };
}
