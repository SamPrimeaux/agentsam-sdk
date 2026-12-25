import { discoverAllCadTools } from './discovery.js';
import { ifcStatus } from './ifc.js';
import { createOcctNativeProvider } from './occt-native-provider.mjs';

export const CAD_DOCTOR_ENGINES = Object.freeze(['blender', 'ifc', 'freecad', 'openscad', 'occt']);

/**
 * Truthful engine availability for `agentsam cad doctor`. Reuses the
 * existing discovery/status probes; an engine is only "available" when its
 * probe actually found and exercised it. The Python SDK lane
 * (`python -m agentsam_sdk.cli cad doctor`) remains the FreeCAD kernel-proof
 * probe; this Node doctor reports discovery-level availability.
 */
export async function cadDoctor({ engine = 'all', env = process.env, platform = process.platform } = {}) {
  const wanted = engine === 'all' ? [...CAD_DOCTOR_ENGINES] : [engine];
  for (const name of wanted) {
    if (!CAD_DOCTOR_ENGINES.includes(name))
      throw new Error(`unsupported CAD engine: ${name}. Expected all, ${CAD_DOCTOR_ENGINES.join(', ')}.`);
  }
  const engines = [];
  const discovered = wanted.some(n => ['blender', 'freecad', 'openscad'].includes(n))
    ? await discoverAllCadTools({ env, platform, cache: false })
    : null;
  for (const name of wanted) {
    if (name === 'ifc') {
      const status = await ifcStatus({ env, platform });
      engines.push({
        engine: 'ifc', name: 'IFC / IfcOpenShell', available: Boolean(status.available && status.adapter),
        version: status.ifcopenshell ?? null, binary: status.python ?? null,
        source: status.source ?? null, execution_lane: 'native',
        ...(status.available ? {} : { guidance: status.guidance, searched: status.searched }),
      });
    } else if (name === 'occt') {
      const status = await createOcctNativeProvider().doctor();
      engines.push({
        engine: 'occt', name: 'OCCT native', available: Boolean(status.ready),
        version: status.version ?? null, binary: status.binary ?? null,
        source: status.binary ? 'configured' : 'none', execution_lane: status.execution_lane ?? 'local',
        ...(status.ready ? { capabilities: status.capabilities } : { error: status.reason }),
      });
    } else {
      const tool = discovered.tools.find(t => t.tool === name);
      engines.push({
        engine: name, name: tool.name, available: Boolean(tool.available),
        version: tool.version ?? null, binary: tool.binary ?? null,
        source: tool.source ?? null, execution_lane: tool.execution_lane ?? 'native',
        ...(tool.available ? {} : { error: tool.error ?? null, guidance: tool.install_guidance ?? null }),
      });
    }
  }
  return {
    capability: 'cad.doctor',
    engines,
    available_count: engines.filter(e => e.available).length,
    total: engines.length,
  };
}

export function formatCadDoctor(report) {
  const lines = [`CAD engines · ${report.available_count}/${report.total} available`, ''];
  for (const e of report.engines) {
    const mark = e.available ? '✓' : '○';
    const guidance = typeof e.guidance === 'string' ? e.guidance
      : e.guidance ? [e.guidance.description, e.guidance.command, e.guidance.url].filter(Boolean).join(' · ')
      : null;
    const detail = e.available
      ? [e.version, e.binary].filter(Boolean).join(' · ')
      : (e.error || guidance || 'not found');
    lines.push(`  ${mark} ${e.engine.padEnd(9)} ${e.available ? 'available' : 'unavailable'}  ${detail}`);
  }
  lines.push('', 'Machine output: agentsam cad doctor --engine all --json');
  return lines.join('\n');
}
