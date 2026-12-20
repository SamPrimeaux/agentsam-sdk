import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { reserveSessionSpend } from '../../src/local/session-spend.js';

test('persisted reservations survive restart and enforce exact remaining budget',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`CREATE TABLE agentsam_project_sessions(id TEXT PRIMARY KEY,project_root TEXT,state_json TEXT);
    INSERT INTO agentsam_project_sessions VALUES('session','project','{"total_cost_usd":0.1}');`);
  const reserve=(delta,limit=500_000_000)=>reserveSessionSpend(db,'session','project',{delta,limit,reserve:true});
  assert.equal(reserve(200_000_000),300_000_000);
  assert.throws(()=>reserve(300_000_000),/spend_session_limit_exceeded/);
  assert.equal(reserveSessionSpend(db,'session','project',{delta:-100_000_000}),200_000_000);
  assert.equal(reserve(300_000_000),500_000_000);
  assert.throws(()=>reserve(1),/spend_session_limit_exceeded/);
  assert.equal(JSON.parse(db.prepare('SELECT state_json FROM agentsam_project_sessions').get().state_json).spend_committed_units,500_000_000);
  assert.throws(()=>reserveSessionSpend(db,'session','elsewhere',{delta:1,reserve:true}),/spend_session_unavailable/);
});
