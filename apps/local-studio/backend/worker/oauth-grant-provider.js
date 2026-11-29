const LOCAL_STUDIO_PROVIDER_PREFIX = "local-studio:";

/** App-owned storage key in the existing D1 provider-grant table. */
export function localStudioGoogleGrantKey(provider) {
  return LOCAL_STUDIO_PROVIDER_PREFIX + provider;
}

/** Public provider names for connection inventory and status projections. */
export const OAUTH_GRANT_PROVIDER_SQL =
  `CASE WHEN LOWER(provider) LIKE '${LOCAL_STUDIO_PROVIDER_PREFIX}%'`
  + ` THEN SUBSTR(LOWER(provider), ${LOCAL_STUDIO_PROVIDER_PREFIX.length + 1}) ELSE LOWER(provider) END`;
