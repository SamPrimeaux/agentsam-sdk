/**
 * Match an application content hash against an HTTP If-Match header.
 *
 * Some edge layers expose weak ETags for content-addressed JSON even though
 * the application stores a stable hash. Compare the opaque tag value so a
 * weak prefix does not turn a valid current revision into a false conflict.
 * The wildcard is safe only after the caller has resolved and authorized the
 * resource represented by currentHash.
 */
export function ifMatches(header, currentHash) {
  if (typeof header !== 'string' || typeof currentHash !== 'string' || !currentHash) return false;

  const value = header.trim();
  if (value === '*') return true;

  return value.split(',').some((candidate) => {
    let tag = candidate.trim();
    if (tag.startsWith('W/')) tag = tag.slice(2).trim();
    if (tag.startsWith('"') && tag.endsWith('"')) tag = tag.slice(1, -1);
    return tag === currentHash;
  });
}
