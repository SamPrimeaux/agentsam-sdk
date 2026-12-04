/**
 * Resolve a dotted route namespace from an app manifest without maintaining a
 * second hand-written route map in the worker.
 */
export function resolveManifestRouteNamespace(appManifest, namespace, resolver) {
  const routes = appManifest?.routes;
  if (!routes || typeof routes !== 'object') throw new Error('app_manifest_routes_missing');
  const prefix = String(namespace || '').trim() + '.';
  if (prefix === '.') throw new Error('route_namespace_required');
  const entries = Object.keys(routes).filter((routeId) => routeId.startsWith(prefix)).sort();
  if (!entries.length) throw new Error('app_manifest_route_namespace_missing:' + namespace);

  const result = {};
  for (const routeId of entries) {
    const spec = routes[routeId];
    const path = typeof resolver === 'function'
      ? resolver(appManifest.id, routeId)
      : (typeof spec === 'string' ? spec : spec?.path);
    if (typeof path !== 'string' || !path.startsWith('/')) {
      throw new Error('app_manifest_route_unresolved:' + routeId);
    }
    const segments = routeId.slice(prefix.length).split('.').filter(Boolean);
    if (!segments.length) throw new Error('app_manifest_route_invalid:' + routeId);
    let target = result;
    for (const segment of segments.slice(0, -1)) {
      const current = target[segment];
      if (current !== undefined && (typeof current !== 'object' || current === null)) {
        throw new Error('app_manifest_route_namespace_collision:' + routeId);
      }
      target[segment] ??= {};
      target = target[segment];
    }
    const leaf = segments[segments.length - 1];
    if (Object.prototype.hasOwnProperty.call(target, leaf)) {
      throw new Error('app_manifest_route_duplicate:' + routeId);
    }
    target[leaf] = path;
  }

  const freeze = (value) => {
    for (const child of Object.values(value)) if (child && typeof child === 'object') freeze(child);
    return Object.freeze(value);
  };
  return freeze(result);
}
