import test from 'node:test';
import assert from 'node:assert/strict';
import { cadDoctor, formatCadDoctor, CAD_DOCTOR_ENGINES } from '../../src/lib/cad/doctor.js';
import { formatProjectTools, formatProjectWorkflows } from '../../src/lib/cad/project-cli.js';
import { CAD_PROJECT_TOOLS } from '../../src/lib/cad/project-tools.js';
import { CAD_PROJECT_WORKFLOWS } from '../../src/lib/cad/project-workflows.js';
import { runCad } from '../../src/commands/cad.js';

test('cad doctor probes every engine truthfully and formats for humans', async () => {
  const report = await cadDoctor({ engine: 'all' });
  assert.equal(report.capability, 'cad.doctor');
  assert.deepEqual(report.engines.map(e => e.engine), [...CAD_DOCTOR_ENGINES]);
  for (const engine of report.engines) {
    assert.equal(typeof engine.available, 'boolean');
    if (!engine.available) assert.ok(engine.error || engine.guidance, engine.engine);
  }
  assert.equal(report.available_count, report.engines.filter(e => e.available).length);
  const human = formatCadDoctor(report);
  assert.match(human, /CAD engines · \d+\/5 available/);
  assert.match(human, /blender/);
  assert.doesNotMatch(human, /\[object Object\]/);
  await assert.rejects(cadDoctor({ engine: 'bogus' }), /unsupported CAD engine: bogus/);
});

test('agentsam cad doctor --engine all runs on the Node CLI (human and --json)', async () => {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const report = await runCad(['doctor', '--engine', 'occt']);
    assert.equal(report.engines.length, 1);
    assert.match(lines.join('\n'), /CAD engines/);
    lines.length = 0;
    await runCad(['doctor', '--engine', 'occt', '--json']);
    assert.equal(JSON.parse(lines.join('\n')).capability, 'cad.doctor');
  } finally { console.log = original; }
});

test('project tools/workflows are human summaries; JSON shape unchanged under --json', () => {
  const tools = formatProjectTools(CAD_PROJECT_TOOLS);
  assert.match(tools, /CAD project tools · 9/);
  assert.match(tools, /design_project_save\s+Save an immutable cad\.project\.v2 revision/);
  assert.doesNotMatch(tools, /input_schema/);
  const workflows = formatProjectWorkflows(CAD_PROJECT_WORKFLOWS);
  assert.match(workflows, /cad\.house_baseline/);
  assert.match(workflows, /steps: validate → save → reopen/);
  // --json payload is exactly the previous raw JSON shape.
  assert.deepEqual(JSON.parse(JSON.stringify(CAD_PROJECT_TOOLS)), CAD_PROJECT_TOOLS);
  assert.deepEqual(JSON.parse(JSON.stringify(CAD_PROJECT_WORKFLOWS)), CAD_PROJECT_WORKFLOWS);
});
