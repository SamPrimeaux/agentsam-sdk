import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export function selectMainRun(runs, sha) {
  return runs.filter(r => r.head_sha === sha && r.head_branch === 'main' && r.event === 'push')
    .sort((a,b) => b.id - a.id)[0] || null;
}
export function assertVerifiedRun(run, jobs, sha) {
  if (!run || run.head_sha !== sha || run.head_branch !== 'main' || run.event !== 'push' || run.status !== 'completed' || run.conclusion !== 'success') throw Error('main_ci_not_successful');
  const verify = jobs.filter(j => j.name === 'verify');
  if (verify.length !== 1 || verify[0].conclusion !== 'success' || verify[0].status !== 'completed') throw Error('main_ci_verdict_missing_or_failed');
}
export async function requireMainCI({repo, sha, ref, token, fetchImpl=fetch, pause=sleep, attempts=55}) {
  if (ref !== 'refs/heads/main' || !/^[a-f0-9]{40}$/.test(sha || '') || !/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !token) throw Error('main_ci_invalid_context');
  const request = async path => {
    const response = await fetchImpl('https://api.github.com/repos/'+repo+path, {headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw Error('main_ci_github_http_'+response.status);
    return response.json();
  };
  for(let i=0;i<attempts;i++){
    const main = await request('/git/ref/heads/main');
    if(main.object?.sha !== sha) throw Error('main_ci_source_no_longer_current');
    const data = await request('/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha='+sha+'&per_page=100');
    const run=selectMainRun(data.workflow_runs || [],sha);
    if(run?.status==='completed'){
      const jobs=await request('/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
      assertVerifiedRun(run,jobs.jobs || [],sha);
      console.log('VERIFIED_MAIN_CI '+sha+' run='+run.id+' attempt='+run.run_attempt);
      return run.id;
    }
    if(i+1<attempts) await pause(15000);
  }
  throw Error('main_ci_verdict_timed_out');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const {GITHUB_REPOSITORY:repo,GITHUB_SHA:sha,GITHUB_REF:ref,GH_TOKEN:token}=process.env;
  requireMainCI({repo,sha,ref,token}).catch(e=>{console.error(e.message);process.exitCode=1});
}
