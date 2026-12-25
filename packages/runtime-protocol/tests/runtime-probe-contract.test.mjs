import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { invalidRuntimeProbe } from '../src/result.js';
import { invoke } from '../src/adapters/agentsamd.js';
const schema = JSON.parse(readFileSync(new URL('../../agentsam-contracts/schemas/runtime-verify.v1.schema.json', import.meta.url)));
const validate = new Ajv2020({ strict: false, allErrors: true }).compile(schema);
const stage = (state, fields = {}) => {
  const s = { ok: true, state, observed_at_unix_ms: 1, duration_ms: null, exit_code: null, output_bytes: null, challenge_bytes: null, http_status: null, ...fields };
  s.unavailable = Object.fromEntries(['duration_ms','exit_code','output_bytes','challenge_bytes','http_status'].filter(k => s[k] === null).map(k => [k,s.reason || 'not_applicable']));
  return s;
};
const receipt = () => ({
  schema: 'agentsam.runtime.v1', result_schema: 'agentsam.runtime.verify.v1', pid: 12, ppid: 1, unavailable: {},
  ready_local: true, liveness: stage('responded'), authentication: stage('accepted'),
  execution: stage('verified', {duration_ms: 0, exit_code: 0, output_bytes: 16, challenge_bytes: 16}),
  connectivity: stage('skipped', {ok: false, reason: 'connectivity_not_requested'}),
});
const wrap = result => ({ok: true, operation: 'runtime.verify', result});
test('versioned verification distinguishes zero, absence, and successful evidence', () => {
  const report = receipt();
  assert.equal(validate(report), true, JSON.stringify(validate.errors));
  assert.equal(invalidRuntimeProbe('runtime.verify', wrap(report)), null);
  for (const mutate of [
    r => { delete r.execution.duration_ms; },
    r => { r.execution.duration_ms = null; },
    r => { r.execution.exit_code = 3; },
    r => { r.execution.unavailable.duration_ms = 'not_applicable'; },
    r => { r.connectivity.ok = true; },
    r => { r.ppid = null; },
    r => { r.ready_local = false; },
  ]) {
    const bad = receipt(); mutate(bad);
    assert.equal(validate(bad), false, JSON.stringify(bad));
    assert.ok(invalidRuntimeProbe('runtime.verify', wrap(bad)), JSON.stringify(bad));
  }
});
test('adapter rejects a tagged but malformed HTTP 200, and empty legacy proof', async () => {
  for (const payload of [wrap({...receipt(), pid: null}), {ok: true}]) {
    const response = await invoke({connection:{base_url:'https://example.test',token:'test'},operation:'runtime.verify',input:{},fetch:async()=>Response.json(payload)});
    assert.equal(response.ok,false);
    assert.equal(response.error.code,'runtime_result_invalid');
  }
});

test('generated protobuf preserves absence separately from measured zero', async () => {
  const { default: wire } = await import('../../../src/rpc/generated/runtime_pb.js');
  const missing = new wire.ProbeStage();
  missing.getUnavailableMap().set('duration_ms','not_applicable');
  let decoded = wire.ProbeStage.deserializeBinary(missing.serializeBinary());
  assert.equal(decoded.hasDurationMs(),false);
  assert.equal(decoded.getUnavailableMap().get('duration_ms'),'not_applicable');
  missing.setDurationMs(0);
  missing.getUnavailableMap().del('duration_ms');
  decoded = wire.ProbeStage.deserializeBinary(missing.serializeBinary());
  assert.equal(decoded.hasDurationMs(),true);
  assert.equal(decoded.getDurationMs(),0);
});
