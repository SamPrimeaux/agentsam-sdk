const LOCAL_STUDIO_PROVIDER_PREFIX = "local-studio:";
const clean = (value) => String(value ?? "").trim();

/** App-owned storage key shared by all Local Studio Google resource services. */
export function localStudioGoogleGrantKey(provider) {
  return LOCAL_STUDIO_PROVIDER_PREFIX + clean(provider).toLowerCase();
}

/** Read the current namespaced key first, then the pre-namespace Local Studio key. */
export function googleProviderStorageKeys(provider) {
  const canonical = clean(provider).toLowerCase();
  return [...new Set([localStudioGoogleGrantKey(canonical), canonical])];
}

/** A Google grant is usable only by the exact Local Studio web OAuth client. */
export function isLocalStudioGoogleGrant(row, clientId) {
  let metadata = {};
  try {
    const parsed = JSON.parse(row?.metadata_json || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) metadata = parsed;
  } catch {
    // Invalid metadata is not evidence of ownership.
  }
  const owner = clean(row?.oauth_owner || metadata.oauth_owner);
  const grantClientId = clean(row?.oauth_client_id || metadata.oauth_client_id);
  return Boolean(clean(clientId)) && owner === "local-studio" && grantClientId === clean(clientId);
}

/** Inspect the deployed token schema so old databases can use metadata-only ownership. */
export async function googleOauthTokenColumns(env) {
  const statement = env.DB.prepare("PRAGMA table_info(user_oauth_tokens)");
  let result = null;
  if (typeof statement?.all === "function") result = await statement.all();
  else if (typeof statement?.bind === "function") {
    const bound = statement.bind();
    if (typeof bound?.all === "function") result = await bound.all();
  }
  return new Set((result?.results || []).map((row) => clean(row?.name)).filter(Boolean));
}

/** SQL predicate with one client-id placeholder; never accepts legacy/foreign clients. */
export function googleGrantOwnerPredicate(hasOwnerColumns) {
  return hasOwnerColumns
    ? "oauth_owner='local-studio' AND oauth_client_id=?"
    : "CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_owner') END='local-studio' " +
      "AND CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_client_id') END=?";
}

/** Public provider names for connection inventory and status projections. */
export const OAUTH_GRANT_PROVIDER_SQL =
  `CASE WHEN LOWER(provider) LIKE '${LOCAL_STUDIO_PROVIDER_PREFIX}%'`
  + ` THEN SUBSTR(LOWER(provider), ${LOCAL_STUDIO_PROVIDER_PREFIX.length + 1}) ELSE LOWER(provider) END`;
