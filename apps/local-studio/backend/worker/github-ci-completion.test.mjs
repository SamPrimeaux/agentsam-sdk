import test from "node:test";
import assert from "node:assert/strict";
import { githubCICompletion } from "./github-ci-completion.js";
const headSha="1".repeat(40);
const baseSha="2".repeat(40);
const event = () => ({ action:"completed", repository:{id:1,full_name:"o/r"}, workflow_run:{id:23,workflow_id:45,run_attempt:1,status:"completed",conclusion:"success",head_sha:headSha,event:"pull_request",pull_requests:[{number:7,head:{sha:headSha},base:{sha:baseSha}}]}});
test("completion binds repo, workflow, run, attempt, exact head and PR hint",()=>{
  const result=githubCICompletion("workflow_run",event());
  assert.equal(result.completionIdentityVerified,true);
  assert.equal(result.completionKey,`github:workflow_run:1:45:23:1:${headSha}`);
  assert.deepEqual(result.pullRequests,[{number:"7",headSha,baseSha}]);
});
test("same completion deduplicates; another attempt or SHA must be independent",()=>{
  const a=event(),b=event(),c=event();
  b.workflow_run.run_attempt=2;c.workflow_run.head_sha="3".repeat(40);
  assert.equal(githubCICompletion("workflow_run",a).completionKey,githubCICompletion("workflow_run",event()).completionKey);
  assert.notEqual(githubCICompletion("workflow_run",a).completionKey,githubCICompletion("workflow_run",b).completionKey);
  assert.notEqual(githubCICompletion("workflow_run",a).completionKey,githubCICompletion("workflow_run",c).completionKey);
});
test("missing or malformed identities never authorize continuation",()=>{
  for(const mutate of [
    p=>delete p.workflow_run.id,p=>delete p.workflow_run.run_attempt,p=>p.workflow_run.head_sha="0".repeat(40),
    p=>p.workflow_run.head_sha=" " + headSha,p=>p.workflow_run.status="in_progress",p=>p.workflow_run.conclusion="bogus",
    p=>p.repository.id=NaN,p=>p.repository.full_name="invalid"
  ]){
    const p=event();mutate(p);const result=githubCICompletion("workflow_run",p);
    assert.equal(result.completionIdentityVerified,false);assert.equal(result.completionKey,null);
  }
});
test("complete failures remain identified, but non-completion events never return a key",()=>{
  const p=event();p.workflow_run.conclusion="failure";
  assert.equal(githubCICompletion("workflow_run",p).completionIdentityVerified,true);
  assert.equal(githubCICompletion("workflow_job",p),null);
  p.action="requested";assert.equal(githubCICompletion("workflow_run",p),null);
});
