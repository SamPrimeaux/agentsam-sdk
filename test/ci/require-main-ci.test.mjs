import test from 'node:test';
import assert from 'node:assert/strict';
import {selectMainRun,assertVerifiedRun,requireMainCI} from '../../scripts/ci/require-main-ci.mjs';
const sha='a'.repeat(40);
const run={id:42,run_attempt:1,head_sha:sha,head_branch:'main',event:'push',status:'completed',conclusion:'success'};
const job={name:'verify',status:'completed',conclusion:'success'};
test('accepts only canonical exact-main push and actual verify job',()=>{
 assert.equal(selectMainRun([{...run,id:99,event:'workflow_dispatch'},{...run,id:100,head_sha:'b'.repeat(40)},run],sha),run);
 assert.doesNotThrow(()=>assertVerifiedRun(run,[job],sha));
 for(const jobs of [[],[{...job,conclusion:'skipped'}],[job,job]]) assert.throws(()=>assertVerifiedRun(run,jobs,sha),/verdict/);
 assert.throws(()=>assertVerifiedRun({...run,conclusion:'failure'},[job],sha),/not_successful/);
});
test('waits for current main CI without starting a build and rejects stale main',async()=>{
 let attempts=0;
 const fetchImpl=async url=>Response.json(url.includes('/git/ref/')?{object:{sha}}:url.includes('/workflows/')?{workflow_runs:++attempts===1?[]:[run]}:{jobs:[job]});
 const args={repo:'owner/repo',sha,ref:'refs/heads/main',token:'test',fetchImpl,pause:async()=>{},attempts:2};
 assert.equal(await requireMainCI(args),42);
 await assert.rejects(requireMainCI({...args,fetchImpl:async()=>Response.json({object:{sha:'b'.repeat(40)}})}),/no_longer_current/);
 await assert.rejects(requireMainCI({...args,ref:'refs/heads/other'}),/invalid_context/);
});
