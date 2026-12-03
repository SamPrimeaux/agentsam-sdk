/* SamSketch has two CAD delivery profiles:
   - Packaged Desktop: the full native AgentSam OCCT engine.
   - Browser: a minimal, app-owned WebAssembly profile, loaded on demand. */
import { createOcctBrowserProvider, type CadParameters } from '@inneranimalmedia/agentsam-occt/browser';

type NativeMesh = { positions: number[]; normals: number[]; indices: number[]; volume_mm3: number; units: string; axes: string };
type TauriInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

function getNativeInvoke(): TauriInvoke | null {
  if (typeof window === 'undefined') return null;
  const host = window as Window & {
    __TAURI_INTERNALS__?: { invoke?: TauriInvoke };
    __TAURI__?: { core?: { invoke?: TauriInvoke } };
  };
  const internals = host.__TAURI_INTERNALS__;
  if (typeof internals?.invoke === 'function') return internals.invoke.bind(internals);
  const core = host.__TAURI__?.core;
  if (typeof core?.invoke === 'function') return core.invoke.bind(core);
  return null;
}

async function createNativeBooleanGLB(parameters: CadParameters): Promise<ArrayBuffer> {
  const invoke = getNativeInvoke();
  if (!invoke) throw new Error('occt_native_runtime_unavailable');
  const { outerRadius, cutterRadius, cutX, cutY, cutZ } = parameters;
  const projectId = 'samsketch-preview';
  await invoke('cad_engine_request', { projectId, request: {
    action: 'open',
    operations: [
      { id: 'outer', type: 'sphere', radius: outerRadius },
      { id: 'cutter', type: 'sphere', radius: cutterRadius },
      { id: 'translated-cutter', type: 'transform', base: 'cutter', translation: [cutX, cutY, cutZ], axis: [0, 0, 1], angle: 0 },
      { id: 'boolean-result', type: 'cut', base: 'outer', tool: 'translated-cutter' },
    ],
  } });
  const mesh = await invoke('cad_engine_request', { projectId, request: { action: 'mesh', id: 'boolean-result', deflection: 0.02 } }) as NativeMesh;
  if (!Array.isArray(mesh?.positions) || !Array.isArray(mesh?.normals) || !Array.isArray(mesh?.indices) || !mesh.indices.length) {
    throw new Error('occt_native_mesh_contract_invalid');
  }
  const [{ GLTFExporter }, THREE] = await Promise.all([
    import('three/examples/jsm/exporters/GLTFExporter.js'),
    import('three'),
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normals, 3));
  geometry.setIndex(mesh.indices);
  geometry.computeBoundingSphere();
  const material = new THREE.MeshStandardMaterial({ color: 0xd8d1c5, roughness: 0.58, metalness: 0.04 });
  const object = new THREE.Mesh(geometry, material);
  // Native OCCT mesh data is Z-up; glTF is Y-up.
  object.rotation.x = -Math.PI / 2;
  const scene = new THREE.Scene();
  scene.add(object);
  const binary = await new GLTFExporter().parseAsync(scene, { binary: true });
  if (!(binary instanceof ArrayBuffer)) throw new Error('occt_native_gltf_export_invalid');
  return binary;
}

const browserOcct = createOcctBrowserProvider({ loadEngine: async () => {
  const [{ default: initOpenCascade }, { default: wasmUrl }] = await Promise.all([
    import('./vendor/occt/opencascade.samsketch.js'),
    import('./vendor/occt/opencascade.samsketch.wasm?url'),
  ]);
  return initOpenCascade({
    locateFile: (name: string) => name.endsWith('.wasm') ? wasmUrl : name,
  });
} });

export async function createBooleanGLB(parameters: CadParameters): Promise<ArrayBuffer> {
  if (getNativeInvoke()) return createNativeBooleanGLB(parameters);
  return browserOcct.createBooleanGLB(parameters);
}

export type { CadParameters };
