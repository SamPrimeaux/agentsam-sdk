// Model selectors are opaque catalog keys, not executable arguments or provider credentials.
// Match the existing hosted execution boundary's safe selector syntax.
export function isExplicitModelKey(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value);
}
