// What a brand manifest says must physically be inside the built app
// (manifest.native), and the checks that make a build fail instead of
// silently shipping without it. Pure functions: no env, no filesystem.
//
//   "native": {
//     "sidecars": [
//       { "id": "agentsamd", "required_on": ["macos", "windows", "linux"] },
//       { "id": "agentsam-swift-island", "required_on": [], "fallback": "tray" }
//     ],
//     "background_service": {
//       "label": "com.example.service", "plist": "com.example.service.plist",
//       "helper": "<sidecar id>", "platforms": ["macos"]
//     }
//   }
//
// `required_on` lists the operating systems where a missing sidecar fails the
// build. A sidecar with a `fallback` and no `required_on` is optional by design.

export const NATIVE_OSES = Object.freeze(['macos', 'windows', 'linux']);
const ID = /^[a-z0-9][a-z0-9-]*$/;
const LABEL = /^[a-z0-9][a-z0-9.-]*$/;

/** Operating system a build targets: from the target triple, else the host. */
export function targetOs(triple, platform = process.platform) {
  const t = String(triple || '');
  if (t.includes('apple-darwin')) return 'macos';
  if (t.includes('windows')) return 'windows';
  if (t.includes('linux')) return 'linux';
  return { darwin: 'macos', win32: 'windows', linux: 'linux' }[platform] ?? null;
}

/** Returns a list of problems with a manifest's `native` block (empty when valid). */
export function validateNative(native) {
  if (native === undefined) return [];
  const problems = [];
  if (native === null || typeof native !== 'object' || Array.isArray(native)) return ['native must be an object'];
  const sidecars = native.sidecars ?? [];
  if (!Array.isArray(sidecars)) problems.push('native.sidecars must be an array');
  const byId = new Map();
  for (const sidecar of Array.isArray(sidecars) ? sidecars : []) {
    if (!sidecar || typeof sidecar.id !== 'string' || !ID.test(sidecar.id)) {
      problems.push('native.sidecars entry needs an id matching ' + ID);
      continue;
    }
    if (byId.has(sidecar.id)) problems.push('native.sidecars has duplicate id ' + sidecar.id);
    const requiredOn = sidecar.required_on ?? [];
    if (!Array.isArray(requiredOn) || requiredOn.some((os) => !NATIVE_OSES.includes(os))) {
      problems.push('native.sidecars.' + sidecar.id + '.required_on must list only ' + NATIVE_OSES.join(', '));
    }
    byId.set(sidecar.id, { ...sidecar, required_on: Array.isArray(requiredOn) ? requiredOn : [] });
  }
  const service = native.background_service;
  if (service !== undefined) {
    if (!service || typeof service !== 'object' || Array.isArray(service)) {
      problems.push('native.background_service must be an object');
    } else {
      if (typeof service.label !== 'string' || !LABEL.test(service.label)) problems.push('native.background_service.label is invalid');
      if (typeof service.plist !== 'string' || service.plist !== service.label + '.plist') {
        problems.push('native.background_service.plist must be "<label>.plist"');
      }
      const platforms = service.platforms;
      if (!Array.isArray(platforms) || platforms.length === 0 || platforms.some((os) => !NATIVE_OSES.includes(os))) {
        problems.push('native.background_service.platforms must be a non-empty list of ' + NATIVE_OSES.join(', '));
      }
      const helper = byId.get(service.helper);
      if (!helper) {
        problems.push('native.background_service.helper must name a declared sidecar');
      } else if (Array.isArray(platforms) && platforms.some((os) => !helper.required_on.includes(os))) {
        // A service whose helper can be silently dropped is not a service.
        problems.push('sidecar ' + service.helper + ' must be required_on every platform of the background service');
      }
    }
  }
  return problems;
}

/** Declared sidecars that this build must contain but does not. */
export function missingRequiredSidecars(native, bundledIds, os) {
  const bundled = new Set(bundledIds);
  return (native?.sidecars ?? [])
    .filter((sidecar) => (sidecar.required_on ?? []).includes(os) && !bundled.has(sidecar.id))
    .map((sidecar) => sidecar.id);
}
