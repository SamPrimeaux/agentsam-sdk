// Generated from packages/agentsam-vault/src/runtime/scope-policy.ts. Do not edit.
function assertCredentialScope(serialized, requested) {
  let scopes;
  try {
    scopes = typeof serialized === "string" ? JSON.parse(serialized) : serialized;
  } catch {
    scopes = null;
  }
  if (!Array.isArray(scopes) || scopes.some((s) => typeof s !== "string" || !s.trim()) || !scopes.includes(requested)) {
    throw Object.assign(new Error("credential_scope_not_granted"), { code: "credential_scope_not_granted" });
  }
}
export {
  assertCredentialScope
};
