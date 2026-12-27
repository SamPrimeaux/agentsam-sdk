/** True when `grants` (exact keys or `domain.*`) cover `scope` (exact or `domain.*`). */
export function scopeCovers(grants, scope) {
  const need = String(scope ?? '').trim();
  if (!need || !Array.isArray(grants)) return false;
  const held = new Set(grants.map(value => String(value ?? '').trim()));
  if (need.startsWith('kms.')) return !need.includes('*') && held.has(need);
  if (held.has('*') || held.has(need)) return true;
  const base = (need.endsWith('.*') ? need.slice(0, -2) : need).split('.');
  for (let length = base.length - 1; length > 0; length -= 1) {
    if (held.has(`${base.slice(0, length).join('.')}.*`)) return true;
  }
  return false;
}
