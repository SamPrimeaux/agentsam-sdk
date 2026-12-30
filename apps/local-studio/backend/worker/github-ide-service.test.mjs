import assert from 'node:assert/strict';
import test from 'node:test';
import { sealPluginOAuthPayload } from './plugin-oauth-store.js';
import { handleIdeSourceRequest, isIdeSourceRequest } from './ide-source-service.js';

const owner='au_test',account='SamPrimeaux',vault='v'.repeat(64),installation='pinst_github_test';
const sha='a'.repeat(40),nextSha='b'.repeat(40);
const get=path=>new Request('https://studio.example'+path);
const parse=async r=>({status:r.status,...await r.json()});
const params=new URLSearchParams({account,repo:'Example/my-app',branch:'main'});
async function env(grantedOwner=owner,scopes='read:user user:email repo'){
  const grant={
    id:'pgrant_github_test',account_id:grantedOwner,installation_id:installation,
    provider_key:'github',provider_account_id:account,client_id:'test-github-client',
    grant_kind:'provider',plugin_key:'github',installation_enabled:1,setup_status:'connected',
    revoked_at:null,credential_format:'oauth-envelope-v1',
    scopes_json:JSON.stringify(String(scopes||'').split(/\s+/).filter(Boolean)),
    metadata_json:JSON.stringify({oauth_owner:'local-studio',oauth_client_id:'test-github-client'}),
    credentials_ciphertext:await sealPluginOAuthPayload({VAULT_MASTER_KEY:vault},grantedOwner,installation,{
      access_token:'token-secret',refresh_token:null,expires_at:0,
    }),
  };
  const DB={prepare(sql){return {bind(...args){return {
    async first(){
      if(!sql.includes('agentsam_plugin_oauth_grants'))return null;
      return grant.account_id===args[0]&&args[1]==='github'&&grant.provider_account_id===args[2]&&args[3]==='github'?grant:null;
    },
    async run(){return {meta:{changes:0}};},
  };}};}};
  return {VAULT_MASTER_KEY:vault,GITHUB_CLIENT_ID:'test-github-client',GITHUB_CLIENT_SECRET:'test-github-secret',DB};
}
test('GitHub files use the authorized source route, not arbitrary URLs',()=>{
  assert.equal(isIdeSourceRequest('/api/work/ide/github/repos'),true);
  assert.equal(isIdeSourceRequest('/api/work/ide/github/file'),true);
  assert.equal(isIdeSourceRequest('/api/work/ide/github/../../../secrets'),false);
});
test('GitHub requires explicit OAuth account and ownership',async()=>{
  const grant=await env();
  assert.equal((await parse(await handleIdeSourceRequest(get('/api/work/ide/github/repos'),grant,owner))).status,401);
  assert.equal((await parse(await handleIdeSourceRequest(get('/api/work/ide/github/repos?account='+account),grant,'other'))).status,401);
  // App user tokens have no OAuth repo scope; installed repository permissions
  // are resolved from GitHub instead of a legacy token scopes string.
  const appToken=await parse(await handleIdeSourceRequest(get('/api/work/ide/github/repos?account='+account),await env(owner,''),owner,{
    fetchImpl:async()=>Response.json({total_count:0,installations:[]}),
  }));
  assert.equal(appToken.status,200);
});
test('GitHub lists only connected OAuth account repos and returns no token',async()=>{
  let called=0;
  const response=await parse(await handleIdeSourceRequest(get('/api/work/ide/github/repos?account='+account),await env(),owner,{
    fetchImpl:async(url,opts)=>{
      assert.equal(opts.headers.authorization,'Bearer token-secret');called++;
      if(String(url).includes('/user/installations?'))
        return Response.json({total_count:1,installations:[{id:1234,permissions:{contents:'write'}}]});
      assert.ok(String(url).includes('/user/installations/1234/repositories?'));
      return Response.json({total_count:1,repositories:[{full_name:'Example/my-app',default_branch:'main',permissions:{push:true}}]});
    },
  }));
  assert.equal(response.status,200);assert.equal(called,2);
  assert.equal(response.repositories[0].fullName,'Example/my-app');
  assert.equal(response.repositories[0].canPush,true);
  assert.equal(JSON.stringify(response).includes('token-secret'),false);
});
test('GitHub reads lazily selected folders and validates SHA-based file reads',async()=>{
  const grant=await env();
  const folder=await parse(await handleIdeSourceRequest(get('/api/work/ide/github/tree?'+params),grant,owner,{
    fetchImpl:async(url)=>{assert.ok(String(url).includes('/repos/Example/my-app/contents?ref=main'));
      return Response.json([{type:'dir',path:'src',name:'src'},{type:'file',path:'README.md',name:'README.md',sha,size:18}]);},
  }));
  assert.equal(folder.status,200);assert.deepEqual(folder.entries.map(x=>x.name),['src','README.md']);
  const fileParams=new URLSearchParams(params);fileParams.set('path','src/hello.md');
  const file=await parse(await handleIdeSourceRequest(get('/api/work/ide/github/file?'+fileParams),grant,owner,{
    fetchImpl:async(url)=>{
      assert.ok(String(url).includes('/contents/src/hello.md?ref=main'));
      return Response.json({type:'file',path:'src/hello.md',name:'hello.md',size:15,sha,
        encoding:'base64',content:btoa('Hello GitHub!')});},
  }));
  assert.equal(file.status,200);assert.equal(file.file.content,'Hello GitHub!');
  assert.equal(file.file.version,sha);
});
test('GitHub previews binary image content without decoding it as UTF-8',async()=>{
  const grant=await env();
  const fileParams=new URLSearchParams(params);fileParams.set('path','assets/photo.png');fileParams.set('preview','1');
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10]);
  const response=await handleIdeSourceRequest(get('/api/work/ide/github/file?'+fileParams),grant,owner,{
    fetchImpl:async url=>{
      assert.ok(String(url).includes('/contents/assets/photo.png?ref=main'));
      return Response.json({type:'file',path:'assets/photo.png',name:'photo.png',size:bytes.length,sha,
        encoding:'base64',content:Buffer.from(bytes).toString('base64')});
    }
  });
  assert.equal(response.status,200);
  assert.equal(response.headers.get('content-type'),'image/png');
  assert.equal(response.headers.get('x-file-version'),sha);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[...bytes]);
});
test('GitHub streams larger binary previews from its validated raw-content host',async()=>{
  const grant=await env();
  const fileParams=new URLSearchParams(params);fileParams.set('path','assets/clip.mp4');fileParams.set('preview','1');
  const bytes=Uint8Array.from([0,1,2,3,4]);
  let rawRequested=false;
  const response=await handleIdeSourceRequest(get('/api/work/ide/github/file?'+fileParams),grant,owner,{
    fetchImpl:async (url,options={})=>{
      if(String(url).includes('/contents/assets/clip.mp4?ref=main'))return Response.json({type:'file',path:'assets/clip.mp4',name:'clip.mp4',size:bytes.length,sha,
        encoding:'none',download_url:'https://raw.githubusercontent.com/Example/my-app/main/assets/clip.mp4'});
      rawRequested=true;
      assert.equal(String(url),'https://raw.githubusercontent.com/Example/my-app/main/assets/clip.mp4');
      assert.equal(options.headers.authorization,'Bearer token-secret');
      return new Response(bytes,{headers:{'content-type':'video/mp4','content-length':String(bytes.length)}});
    }
  });
  assert.equal(rawRequested,true);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('content-type'),'video/mp4');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[...bytes]);
});
test('GitHub write uses exact expected SHA, selected branch, and no silent overwrite',async()=>{
  const grant=await env(),p=new URLSearchParams(params);p.set('path','README.md');
  const req=new Request('https://studio.example/api/work/ide/github/file?'+p,{method:'PUT',headers:{'content-type':'application/json'},
    body:JSON.stringify({path:'README.md',branch:'main',content:'updated',expectedSha:sha})});
  const response=await parse(await handleIdeSourceRequest(req,grant,owner,{
    fetchImpl:async(url,opts)=>{
      assert.equal(opts.method,'PUT');
      const body=JSON.parse(opts.body);
      assert.equal(body.sha,sha);assert.equal(body.branch,'main');
      assert.equal(atob(body.content),'updated');
      return Response.json({content:{sha:nextSha}});
    },
  }));
  assert.equal(response.status,200);assert.equal(response.file.version,nextSha);
  const rejected=await parse(await handleIdeSourceRequest(new Request(req.url,{method:'PUT',
    body:JSON.stringify({path:'README.md',branch:'main',content:'changed',expectedSha:'unverified'})}),grant,owner,{
    fetchImpl:async()=>{throw Error('should not call GitHub');},
  }));
  assert.equal(rejected.status,400);
  const conflictingRequest=new Request(req.url,{method:'PUT',headers:{'content-type':'application/json'},
    body:JSON.stringify({path:'README.md',branch:'main',content:'updated',expectedSha:sha})});
  const conflicting=await parse(await handleIdeSourceRequest(conflictingRequest,grant,owner,{fetchImpl:async()=>new Response('{}',{status:409})}));
  assert.equal(conflicting.status,409);assert.equal(conflicting.error,'version_conflict');
});
test('GitHub rejects invalid repository, branch, and cross-directory file requests',async()=>{
  const grant=await env();
  const reject=[`/api/work/ide/github/tree?account=${encodeURIComponent(account)}&repo=bad&branch=main`,
    `/api/work/ide/github/tree?account=${encodeURIComponent(account)}&repo=Example%2Fmy-app&branch=feature..bad`,
    `/api/work/ide/github/file?account=${encodeURIComponent(account)}&repo=Example%2Fmy-app&branch=main&path=..%2Fsecret`];
  for(const path of reject)assert.equal((await parse(await handleIdeSourceRequest(get(path),grant,owner))).status,400);
});

test('GitHub Changes compare is account scoped and identifies renamed committed files',async()=>{
  const query=new URLSearchParams({...Object.fromEntries(params),base:'main',branch:'feature/editor'});
  const route='/api/work/ide/github/changes?'+query.toString();
  const response=await parse(await handleIdeSourceRequest(get(route),await env(),owner,{
    fetchImpl:async (resource,options)=>{
      assert.equal(options.headers.authorization,'Bearer token-secret');
      assert.ok(String(resource).includes('/repos/Example/my-app/compare/main...feature%2Feditor?per_page=100'));
      return Response.json({ahead_by:2,behind_by:1,files:[
        {filename:'src/workbench.ts',status:'modified',sha,additions:4,deletions:2,patch:'@@ -1,2 +1,4 @@\n-old\n+new\n+extra'},
        {filename:'src/current.ts',previous_filename:'src/previous.ts',status:'renamed',sha:nextSha,additions:1,deletions:1,patch:'@@ -1 +1 @@\n-old\n+new'},
      ]});
    },
  }));
  assert.equal(response.status,200);
  assert.deepEqual(response.files.map(file=>file.path),['src/workbench.ts','src/current.ts']);
  assert.equal(response.files[1].previous_path,'src/previous.ts');
  assert.equal(response.files[0].additions,4);
  assert.equal(response.files[0].deletions,2);
  assert.equal(response.ahead,2);
  assert.equal(response.behind,1);
  assert.equal(JSON.stringify(response).includes('token-secret'),false);
  const selectedDiff=await parse(await handleIdeSourceRequest(
    get('/api/work/ide/github/changes?'+new URLSearchParams({...Object.fromEntries(query),path:'src/workbench.ts'})),
    await env(),owner,{fetchImpl:async resource=>{
      const url=String(resource);
      if(url.includes('/compare/'))return Response.json({ahead_by:2,behind_by:1,files:[
        {filename:'src/workbench.ts',status:'modified',sha,additions:4,deletions:2,patch:'@@ -1,2 +1,4 @@\n-old\n+new\n+extra'},
        {filename:'src/current.ts',previous_filename:'src/previous.ts',status:'renamed',sha:nextSha,additions:1,deletions:1,patch:'@@ -1 +1 @@\n-old\n+new'},
      ]});
      if(url.endsWith('/contents/src/workbench.ts?ref=main'))return Response.json({type:'file',encoding:'base64',size:4,content:btoa('old\n')});
      if(url.endsWith('/contents/src/workbench.ts?ref=feature%2Feditor'))return Response.json({type:'file',encoding:'base64',size:4,content:btoa('new\n')});
      throw Error('Unexpected GitHub diff request: '+url);
    }},
  ));
  assert.equal(selectedDiff.status,200);
  assert.equal(selectedDiff.file.path,'src/workbench.ts');
  assert.match(selectedDiff.file.patch,/\+extra/);
  assert.equal(selectedDiff.file.additions,4);
  assert.equal(selectedDiff.file.originalText,'old\n');
  assert.equal(selectedDiff.file.modifiedText,'new\n');
  assert.equal(selectedDiff.file.binary,false);
  const same=await parse(await handleIdeSourceRequest(
    get('/api/work/ide/github/changes?'+new URLSearchParams({...Object.fromEntries(params),base:'main'})),
    await env(),owner,{fetchImpl:async()=>{throw Error('same branch should skip provider');}},
  ));
  assert.equal(same.status,200);assert.deepEqual(same.files,[]);
});

test('GitHub Changes refuses incomplete comparisons and requires an explicit base',async()=>{
  const incomplete=await parse(await handleIdeSourceRequest(
    get('/api/work/ide/github/changes?'+new URLSearchParams({...Object.fromEntries(params),base:'main',branch:'feature/large'})),
    await env(),owner,{fetchImpl:async()=>Response.json({files:Array.from({length:100},(_,i)=>({filename:'src/'+i+'.ts',status:'modified'}))})},
  ));
  assert.equal(incomplete.status,409);
  assert.equal(incomplete.error,'github_compare_too_large');
  const noBase=await parse(await handleIdeSourceRequest(get('/api/work/ide/github/changes?'+params),await env(),owner,{
    fetchImpl:async()=>{throw Error('missing base must not fetch');},
  }));
  assert.equal(noBase.status,400);
});

test('GitHub branch discovery remains inside authorized repository and account',async()=>{
  const response=await parse(await handleIdeSourceRequest(
    get('/api/work/ide/github/branches?'+new URLSearchParams({account,repo:'Example/my-app'})),
    await env(),owner,{fetchImpl:async (url,options)=>{
      assert.ok(String(url).endsWith('/repos/Example/my-app/branches?per_page=100&page=1'));
      assert.equal(options.headers.authorization,'Bearer token-secret');
      return Response.json([{name:'main',protected:true},{name:'feature/editor',protected:false}]);
    }},
  ));
  assert.equal(response.status,200);
  assert.deepEqual(response.branches.map(b=>b.name),['main','feature/editor']);
  assert.equal(response.nextPage,null);
});

import {executeRegisteredGithubRead,isRegisteredGithubRead} from './github-ide-service.js';
import {connectedAgentToolRows} from './plugin-registry.js';
test('canonical GitHub compare uses the account grant directly and is discoverable despite legacy both target',async()=>{
  const tool={tool_key:'agentsam_github_compare',plugin_key:'github',handler_type:'github',connector_access_class:'read',dispatch_target:'both',account_id:null,is_active:1};
  const grants=[{provider_key:'github',plugin_key:'github',grant_kind:'provider',client_id:'current-client',provider_account_id:'sam',installation_enabled:1,setup_status:'connected'}];
  assert.equal(isRegisteredGithubRead(tool),true);
  assert.equal(connectedAgentToolRows({plugins:[{account_id:'au_test',plugin_key:'github',is_enabled:1,setup_status:'connected'}],tools:[tool]},'au_test').length,1);
  const x=await executeRegisteredGithubRead({GITHUB_CLIENT_ID:'current-client',GITHUB_OAUTH_CLIENT_ID:'obsolete-client'},'au_test',tool,{repo:'Alice/repo',base:'main',head:'feature'},{listGrants:async()=>grants,
    resolveAccess:async(_env,owner,account)=>{assert.equal(owner,'au_test');assert.equal(account,'sam');return {ok:true,accessToken:'account-grant'};},
    fetchImpl:async(url,opts)=>{assert.equal(url,'https://api.github.com/repos/Alice/repo/compare/main...feature');assert.equal(opts.headers.authorization,'Bearer account-grant');return Response.json({ahead_by:2,behind_by:1,files:[]});}
  });
  assert.equal(x.result.ahead_by,2);
  assert.doesNotMatch(JSON.stringify(x),/account-grant/);
  await assert.rejects(()=>executeRegisteredGithubRead({GITHUB_CLIENT_ID:'current-client'},'au_test',tool,{repo:'Alice/repo',base:'main',head:'feature'},{listGrants:async()=>[...grants,{...grants[0],provider_account_id:'another'}]}),/account_selection_required/);
  assert.equal(isRegisteredGithubRead({...tool,plugin_key:'inneranimalmedia-mcp-server'}),false);
});

test('canonical GitHub mutation requires action authority and updates the exact requested branch and SHA',async()=>{
  const {executeRegisteredGithubTool}=await import('./github-ide-service.js');
  const tool={tool_key:'agentsam_github_write',plugin_key:'github',handler_type:'github',connector_access_class:'write'};
  const args={repo:'Alice/repo',path:'README.md',branch:'feature',message:'Update readme',content:'new',sha};
  await assert.rejects(()=>executeRegisteredGithubTool({},owner,tool,args),/action_approval/);
  const calls=[];
  const options={allowWrites:true,listGrants:async()=>[{provider_key:'github',plugin_key:'github',grant_kind:'provider',client_id:'current-client',provider_account_id:'sam',installation_enabled:1,setup_status:'connected'}],
    resolveAccess:async()=>({ok:true,accessToken:'account-grant'}),
    fetchImpl:async(url,opts)=>{
      calls.push({url,method:opts.method,body:opts.body&&JSON.parse(opts.body)});
      assert.equal(opts.headers.authorization,'Bearer account-grant');
      return Response.json(opts.method==='GET'?{type:'file',sha,encoding:'base64',content:btoa('old')}:{commit:{sha:nextSha}});
    }};
  await assert.rejects(()=>executeRegisteredGithubTool({GITHUB_CLIENT_ID:'current-client'},owner,tool,{...args,sha:nextSha},options),/version_conflict/);
  assert.equal(calls.length,1);
  const result=await executeRegisteredGithubTool({GITHUB_CLIENT_ID:'current-client'},owner,tool,args,options);
  assert.equal(result.ok,true);
  assert.equal(calls.at(-1).method,'PUT');
  assert.equal(calls.at(-1).body.branch,'feature');
  assert.equal(calls.at(-1).body.sha,sha);
});

test('GitHub App repos stay writable when the installation token reports false permissions',async()=>{
  const {generateKeyPairSync}=await import('node:crypto');
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,
    privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const base=await env();
  const row={plugin_installation_id:installation,account_id:owner,provider_account_id:account,
    resource_scope_json:'{}',config_json:'{}',grant_metadata_json:'{}'};
  const DB={prepare(sql){const inner=base.DB.prepare(sql);return {bind(...args){return {
    ...inner.bind(...args),async all(){return {results:[row]};},
    async run(){return {meta:{changes:1}};},
  };}};}};
  for(const [contents,expected] of [['write',true],['read',false]]){
    const response=await parse(await handleIdeSourceRequest(get('/api/work/ide/github/repos?account='+account),
      {...base,DB,GITHUB_APP_ID:'42',GITHUB_APP_PRIVATE_KEY:privateKey},owner,{fetchImpl:async url=>{
        const target=String(url);
        if(target.includes('/user/installations'))return Response.json({total_count:1,
          installations:[{id:1234,app_id:42,account:{login:account,id:7},permissions:{contents}}]});
        if(target.includes('/access_tokens'))return Response.json({token:'installation-token',permissions:{contents}});
        if(target.includes('/installation/repositories'))return Response.json({total_count:1,
          repositories:[{full_name:'Example/my-app',default_branch:'main',permissions:{push:false,admin:false}}]});
        return Response.json({id:42,slug:'test-app',login:account});
      }}));
    assert.equal(response.authSource,'github_app_installation',JSON.stringify(response));
    assert.equal(response.repositories[0].canPush,expected);
  }
});
