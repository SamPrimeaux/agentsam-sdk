import test from 'node:test';
import assert from 'node:assert/strict';
import {dailyScripture} from './daily-scripture.js';
test('first reading matches reference and date',()=>{
  const r=dailyScripture('America/Chicago',new Date('2026-12-15T06:27:00Z'));
  assert.equal(r.reference,'Ephesians 4:29');
  assert.equal(r.translation,'WEB');
  assert.equal(r.date,'2026-12-15');
  assert.equal(r.artwork.sceneKey,'celestial-forest');
});
test('timezone controls civil-day rotation',()=>{
  const t=new Date('2026-12-16T00:30:00Z');
  assert.equal(dailyScripture('America/Chicago',t).reference,'Ephesians 4:29');
  assert.equal(dailyScripture('UTC',t).reference,'Psalm 46:1');
});
test('stable across refresh, wraps before epoch, validates zone',()=>{
  assert.deepEqual(dailyScripture('UTC',new Date('2026-12-15T01:00:00Z')),dailyScripture('UTC',new Date('2026-12-15T23:00:00Z')));
  assert.equal(dailyScripture('UTC',new Date('2026-12-14T12:00:00Z')).reference,'Psalm 23:3');
  assert.throws(()=>dailyScripture('not/a-zone'),/invalid_timezone/);
});
