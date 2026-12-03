import test from "node:test";
import assert from "node:assert/strict";
import {failurePercent,plotHealthTimeline,rankHealthOperations} from "../frontend/src/pages/analytics/health-view-model.ts";

test("missing measurements and zero denominators never become healthy-looking percentages",()=>{
  assert.equal(failurePercent(0,0),null);
  assert.equal(failurePercent(4,3),null);
  assert.equal(failurePercent(0,5),0);
  assert.equal(failurePercent(5,20),25);
});
test("plot retains real elapsed gaps and does not invent buckets",()=>{
  const available=(bucket,events,failures)=>({bucket,events,failures});
  const p=plotHealthTimeline([available("2026-11-24",4,0),available("2026-11-11",0,0),available("2026-11-12",10,2),available("undefined",10,2)]);
  assert.equal(p.length,3);
  assert.deepEqual(p.map(x=>x.rate),[null,20,0]);
  assert.equal(p[0].position,3);
  assert.equal(p[2].position,97);
  assert.ok(p[1].position < 15);
  assert.equal(plotHealthTimeline([p[0]])[0].position,50);
});
test("ranked operations can switch between failures and volume without changing input order",()=>{
  const rows=[{operation:"read",samples:89,failures:0},{operation:"build",samples:5,failures:5},{operation:"write",samples:11,failures:1}];
  assert.deepEqual(rankHealthOperations(rows,"failures").map(r=>r.operation),["build","write"]);
  assert.deepEqual(rankHealthOperations(rows,"samples",2).map(r=>r.operation),["read","write"]);
  assert.equal(rows[0].operation,"read");
});
