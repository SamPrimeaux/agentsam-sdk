import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalStudioRuntimeVisuals } from '../src/lib/runtime-visuals/local-studio-runtime.ts';
import { motionForScene, motionForSignal } from './companion-events.ts';
import { companionStateAsset, resolveCompanion, extendBuiltInCompanion } from './companions.ts';
import { workstations } from './workstations.generated.ts';

test('workstation clips resolve for every manifest, preserving base and account art', () => {
  for (const [id, pack] of Object.entries(workstations)) {
    const profile = resolveCompanion(id);
    for (const [key, clip] of Object.entries(pack.states)) {
      assert.ok(companionStateAsset(profile,key)?.endsWith(pack.directory + '/' + clip.src));
      assert.ok(profile.galleryStates?.some(entry => entry.id === key));
    }
  }
  const engineer = resolveCompanion('engineer');
  assert.match(engineer.states.working!, /engineer-working.png$/);
  assert.match(engineer.states.error!, /bridge-collapse.png$/);
  assert.match(engineer.states.idle!, /animations\/engineer-idle.png$/);
  assert.match(resolveCompanion('coder').states.working!, /animations\/coder-working.png$/);
  const custom = extendBuiltInCompanion(engineer, [{companionId:'engineer', animations:[
    {id:'working', label:'Mine', description:'Custom art', kind:'static', src:'mine.png', frames:1, fps:1, loop:false},
  ]}]);
  assert.equal(custom.states.working, 'mine.png');
});

test('one conversation reacts to its own runtime, without stale victories or false test reports', () => {
  const runtime = createLocalStudioRuntimeVisuals();
  const history: string[] = [];
  const surface = runtime.controllerFor('lead');
  const stop = surface.subscribe(scene => history.push(motionForSignal(motionForScene(scene)!).state));
  runtime.startAgentTurn('one', undefined, undefined, 'lead');
  runtime.failAgentTurn('other', 'failure', 'other');
  assert.deepEqual(history, ['idle', 'working']);
  runtime.failAgentTurn('one', 'failed', 'lead');
  assert.equal(history.at(-1), 'error');
  assert.equal(motionForScene(surface.getScene(), true), null);
  runtime.startAgentTurn('two', undefined, undefined, 'lead');
  runtime.cancelAgentTurn('one', 'lead');
  assert.equal(history.at(-1), 'working');
  runtime.cancelAgentTurn('two', 'lead');
  assert.equal(history.at(-1), 'idle');
  assert.ok(!history.includes('success'));
  runtime.startAgentTurn('three', undefined, undefined, 'lead');
  runtime.completeAgentTurn('three','lead');
  assert.equal(history.at(-1), 'success');
  assert.equal(motionForSignal(motionForScene(surface.getScene())!).message, 'Turn complete');
  assert.equal(motionForSignal({type:'tests-passed'}).message, 'Tests passed');
  stop();
});
