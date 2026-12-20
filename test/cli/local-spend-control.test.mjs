import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createLocalSession,loadLocalSession,saveLocalSession,updateSessionSpend} from '../../src/lib/local-sessions.js';

test('session reservations survive stale session saves, failed requests and resume',t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'agentsam-spend-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const session=createLocalSession({cwd,project_root:cwd,total_cost_usd:0.1},{projectRoot:cwd});
  assert.equal(updateSessionSpend(session,{delta:200_000_000,limit:500_000_000,reserve:true}),300_000_000);
  saveLocalSession({...session,title:'stale writer'},{projectRoot:cwd});
  const resumed=loadLocalSession(session.id,{projectRoot:cwd});
  assert.equal(resumed.spend_committed_units,300_000_000);
  assert.throws(()=>updateSessionSpend(resumed,{delta:300_000_000,limit:500_000_000,reserve:true}),/spend_session_limit_exceeded/);
  assert.equal(updateSessionSpend(resumed,{delta:-100_000_000}),200_000_000);
  assert.equal(updateSessionSpend(resumed,{delta:300_000_000,limit:500_000_000,reserve:true}),500_000_000);
  assert.throws(()=>updateSessionSpend(resumed,{delta:1,limit:500_000_000,reserve:true}),/spend_session_limit_exceeded/);
});
