// What a brand manifest says must physically be inside the built app
// (manifest.native), and the checks that make a build fail instead of
// silently shipping without it. Pure functions: no env, no filesystem.
//
//   "native": {
//     "sidecars": [
//       { "id": "agentsamd", "required_on": ["macos", "windows", "linux"] },
//       { "id": "agentsam-swift-island", "required_on": [], "fallback": "tray" }
//     ],
//     "background_services": [
//       { "id": "rc", "label": "com.example.rc", "mechanism": "smappservice",
//         "plist": "com.example.rc.plist", "sidecar": "<sidecar id>", "platforms": ["macos"] },
//       { "id": "daemon", "label": "com.example.daemon", "mechanism": "launchd_user_agent",
//         "sidecar": "<sidecar id>", "platforms": ["macos"] }
//     ]
//   }
//
// `required_on` lists the operating systems where a missing sidecar fails the
// build. A sidecar with a `fallback` and no `required_on` is optional by design.

export const NATIVE_OSES = Object.freeze(['macos', 'windows', 'linux']);
const ID = /^[a-z0-9][a-z0-9-]*$/;
const LABEL = /^[a-z0-9][a-z0-9.-]*$/;
export const SERVICE_MECHANISMS = Object.freeze(['smappservice', 'launchd_user_agent']);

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
  const services = native.background_services;
  if (services !== undefined) {
    if (!Array.isArray(services)) {
      problems.push('native.background_services must be an array');
    } else {
      const ids = new Set();
      const labels = new Set();
      for (const service of services) {
        const name = 'native.background_services.' + (service && service.id);
        if (!service || typeof service !== 'object' || Array.isArray(service)) {
          problems.push('native.background_services entry must be an object');
          continue;
        }
        if (typeof service.id !== 'string' || !ID.test(service.id)) problems.push('native.background_services entry needs an id matching ' + ID);
        else if (ids.has(service.id)) problems.push(name + ' is a duplicate id');
        ids.add(service.id);
        if (typeof service.label !== 'string' || !LABEL.test(service.label)) problems.push(name + '.label is invalid');
        else if (labels.has(service.label)) problems.push(name + '.label is already used by another service');
        labels.add(service.label);
        if (!SERVICE_MECHANISMS.includes(service.mechanism)) {
          problems.push(name + '.mechanism must be one of ' + SERVICE_MECHANISMS.join(', '));
        } else if (service.mechanism === 'smappservice') {
          if (typeof service.plist !== 'string' || service.plist !== service.label + '.plist') {
            problems.push(name + '.plist must be "<label>.plist"');
          }
        } else if (service.plist !== undefined) {
          problems.push(name + '.plist is only for smappservice (a launchd user agent writes its own plist at runtime)');
        }
        const platforms = service.platforms;
        if (!Array.isArray(platforms) || platforms.length === 0 || platforms.some((os) => !NATIVE_OSES.includes(os))) {
          problems.push(name + '.platforms must be a non-empty list of ' + NATIVE_OSES.join(', '));
        }
        const sidecar = byId.get(service.sidecar);
        if (!sidecar) {
          problems.push(name + '.sidecar must name a declared sidecar');
        } else if (Array.isArray(platforms) && platforms.some((os) => !sidecar.required_on.includes(os))) {
          // A service whose program can be silently dropped is not a service.
          problems.push('sidecar ' + service.sidecar + ' must be required_on every platform of ' + name);
        }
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
