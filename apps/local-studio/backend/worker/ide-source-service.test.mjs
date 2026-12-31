import assert from 'node:assert/strict';
import test from 'node:test';
import { sealOauthToken, oauthAad } from '../../../../packages/agentsam-vault/src/crypto/oauth-envelope.js';
import { sealPluginOAuthPayload } from './plugin-oauth-store.js';
import { handleIdeSourceRequest, isIdeSourceRequest, normalizeR2Listing } from './ide-source-service.js';

const owner='user_123';
const cloud='a'.repeat(32);
const vault='v'.repeat(64);
function get(path) {return new Request('https://agentsam.example'+path);}
async function parse(res){return {status:res.status,...await res.json()};}
async function fixture(provider,account,scopes,grantOwner=owner) {
  // Drive uses the canonical account-owned plugin installation and grant.
  // Cloudflare compatibility fixtures below still model its existing adapter.
  if(provider==='google_drive'){
    const installation='pinst_drive_'+account;
    const expiresAt=Math.floor(Date.now()/1000)+1800;
    return {id:'pgrant_drive_'+account,account_id:grantOwner,provider_key:provider,
      provider_account_id:account,provider,account_identifier:account,
      plugin_key:'google-drive',grant_kind:'provider',installation_id:installation,
      client_id:'test-id',installation_enabled:1,setup_status:'connected',revoked_at:null,
      expires_at:expiresAt,credential_format:'oauth-envelope-v1',
      scopes_json:JSON.stringify(String(scopes||'').split(/\s+/).filter(Boolean)),
      metadata_json:'{}',
      credentials_ciphertext:await sealPluginOAuthPayload({VAULT_MASTER_KEY:vault},grantOwner,installation,{
        access_token:'unit-test-access',refresh_token:null,expires_at:expiresAt,
      })};
  }
  return {account_id:grantOwner,provider,account_identifier:account,
    is_active:1,revoked_at:null,expires_at:Math.floor(Date.now()/1000)+1800,
    scopes,metadata_json:JSON.stringify({
      display:account,
      ...(provider==='cloudflare'?{cloudflare_account_id:account}:{oauth_owner:'local-studio',oauth_client_id:'test-id'}),
    }),
    access_token_encrypted:await sealOauthToken(vault,'unit-test-access',oauthAad(provider,grantOwner,account))};
}
function db(rows){
  return {prepare(sql){return {bind(...args){return {
    async first(){
      if(sql.includes('agentsam_plugin_oauth_grants'))return rows.find(row=>
        row.grant_kind==='provider'&&row.account_id===args[0]&&row.provider_key===args[1]&&
        row.provider_account_id===args[2]&&row.plugin_key===args[3]&&
        (args.length<5||row.client_id===args[4]))||null;
      if(!sql.includes('user_oauth_tokens'))return null;
      return rows.find(row=>row.account_id===args[0]&&row.provider===(sql.includes("'cloudflare'")?'cloudflare':args[1])&&row.account_identifier===(sql.includes("'cloudflare'")?args[1]:sql.includes('IN (?,?)')?args[3]:args[2]))||null;
    },
    async all(){
      if(sql.includes('FROM agentsam_plugins')) {
        const provider=args[0];
        const defaults=['https://www.googleapis.com/auth/drive.file'];
        return {results:[{
          id:'plg_test_google_drive',
          plugin_key:provider,
          config_json:JSON.stringify({oauth_permissions:{
            default_scopes:defaults,
            required_scopes:defaults,
            available_scopes:[...defaults,'https://www.googleapis.com/auth/drive','https://www.googleapis.com/auth/drive.readonly'],
          }}),
        }]};
      }
      if(sql.includes('agentsam_plugin_oauth_grants'))return {results:rows.filter(row=>
        row.grant_kind==='provider'&&row.account_id===args[0]&&(!args[1]||row.provider_key===args[1]))};
      const filtered=rows.filter(row=>row.account_id===args[0]&&
        (sql.includes("'cloudflare'")?row.provider==='cloudflare':row.provider==='google_drive'));
      return {results:filtered};
    },
    async run(){return {meta:{changes:1}};}
  };}};}}
}
function env(rows){return {DB:db(rows),VAULT_MASTER_KEY:vault,GOOGLE_CLIENT_ID:'test-id',GOOGLE_CLIENT_SECRET:'test-secret'};}
test('Only the expected IDE paths match',()=>{
  assert.equal(isIdeSourceRequest('/api/work/ide/drive/file'),true);
  assert.equal(isIdeSourceRequest('/api/work/ide/r2/buckets'),true);
  assert.equal(isIdeSourceRequest('/api/work/ide/r2/buckets/../../abc'),false);
  assert.equal(isIdeSourceRequest('/api/work/connect/github/start'),false);
});
test('No anonymous read or implicit Drive account selection',async()=>{
  assert.equal((await handleIdeSourceRequest(get('/api/work/ide/drive/files'),env([]),'')).status,401);
  assert.equal((await handleIdeSourceRequest(get('/api/work/ide/drive/files'),env([]),owner)).status,400);
  assert.equal((await handleIdeSourceRequest(new Request('https://agentsam.example/api/work/ide/sources',{method:'POST'}),env([]),owner)).status,405);
});
test('Drive lists only explicitly chosen account and never returns OAuth credentials',async()=>{
  const a='a@example.com';const b='b@example.com';
  const rows=[await fixture('google_drive',a,'https://www.googleapis.com/auth/drive.file'),
              await fixture('google_drive',b,'https://www.googleapis.com/auth/drive.file')];
  let seen='';
  const fetchImpl=async (url,opts)=>{
    seen=String(url);
    assert.equal(opts.headers.authorization,'Bearer unit-test-access');
    return Response.json({files:[{id:'file_123',name:'workspace.md',mimeType:'text/markdown',version:'7',capabilities:{canDownload:true}}]});
  };
  const data=await parse(await handleIdeSourceRequest(get('/api/work/ide/drive/files?account='+encodeURIComponent(b)),env(rows),owner,{fetchImpl}));
  assert.equal(data.status,200);
  assert.equal(data.entries[0].name,'workspace.md');
  assert.equal(data.entries[0].readonly,true);
  assert.equal(JSON.stringify(data).includes('unit-test-access'),false);
  assert.ok(seen.includes('files?'));
  assert.ok(!seen.includes(a));
});
test('Drive missing grant and wrong granted scope fail before provider API calls',async()=>{
  const a='a@example.com';
  let invoked=false;
  const fetchImpl=async()=>{invoked=true;return Response.json({files:[]});};
  const rows=[await fixture('google_drive',a,'https://www.googleapis.com/auth/calendar.events')];
  const data=await parse(await handleIdeSourceRequest(get('/api/work/ide/drive/files?account='+a),env(rows),owner,{fetchImpl}));
  assert.equal(data.status,403);
  assert.equal(data.error,'oauth_insufficient_scope');
  assert.equal(invoked,false);
  const other=await parse(await handleIdeSourceRequest(get('/api/work/ide/drive/files?account='+a),env(rows),'unrelated_user',{fetchImpl}));
  assert.equal(other.status,401);
});
test('R2 listing normalizes shared provider folder prefixes and object metadata',()=>{
  const value=normalizeR2Listing({
    objects:[{key:'src/a.ts',etag:'hash123',size:34,http_metadata:{contentType:'text/typescript'}}],
    prefixes:['src/components/'],cursor:'next',truncated:true,
  },'src/');
  assert.deepEqual(value.entries.map(x=>x.path),['src/components/','src/a.ts']);
  const nested=normalizeR2Listing({objects:[{key:'src/a.ts',etag:'hash123',size:34}],prefixes:[]},'src/');
  assert.deepEqual(nested.entries.map(x=>x.path),['src/a.ts']);
  assert.equal(nested.entries[0].version,'hash123');
  assert.equal(value.truncated,true);
});
test('Cloudflare OAuth scope gate rejects R2 account lacking read scopes',async()=>{
  const rows=[await fixture('cloudflare',cloud,'containers.read')];
  let called=false;
  const data=await parse(await handleIdeSourceRequest(get('/api/work/ide/r2/buckets?account='+cloud),env(rows),owner,{
    fetchImpl:async()=>{called=true;return Response.json({success:true,result:{buckets:[]}});}
  }));
  assert.equal(data.status,403);
  assert.equal(data.error,'cloudflare_permission_missing');
  assert.equal(called,false);
});
test('R2 bucket discovery forwards pagination and preserves jurisdiction',async()=>{
  const rows=[await fixture('cloudflare',cloud,'workers-r2.read')];
  const response=await parse(await handleIdeSourceRequest(
    get('/api/work/ide/r2/buckets?account='+cloud+'&cursor=next'),env(rows),owner,{
      fetchImpl:async url=>{
        assert.equal(new URL(url).searchParams.get('cursor'),'next');
        return Response.json({success:true,result:{buckets:[{name:'assets',jurisdiction:'eu'}]},
          result_info:{cursor:'end'}});
      },
    }));
  assert.equal(response.status,200);
  assert.deepEqual(response.buckets,[{name:'assets',jurisdiction:'eu'}]);
  assert.equal(response.cursor,'end');
});
test('R2 OAuth-backed browse returns live provider data but not bearer credentials',async()=>{
  const rows=[await fixture('cloudflare',cloud,'workers-r2.read workers-r2-bucket-item.read')];
  let seen='';
  const data=await parse(await handleIdeSourceRequest(get('/api/work/ide/r2/objects?account='+cloud+'&bucket=my-bucket&prefix=src%2F'),env(rows),owner,{
    fetchImpl:async (url,opts)=>{
      seen=String(url);
      assert.equal(opts.headers.Authorization || opts.headers.authorization,'Bearer unit-test-access');
      return Response.json({success:true,result:[{key:'src/index.ts',etag:'v1',size:7,http_metadata:{contentType:'text/plain'}}],result_info:{delimited:['src/components/'],cursor:'next',is_truncated:true}});
    }
  }));
  assert.equal(data.status,200);
  assert.deepEqual(data.entries.map(entry=>entry.path),['src/components/','src/index.ts']);
  assert.ok(seen.includes('/accounts/'+cloud+'/r2/buckets/my-bucket/objects'));
  assert.ok(seen.includes('delimiter=%2F'));
  assert.ok(seen.includes('prefix=src%2F'));
  assert.equal(data.cursor,'next');
  assert.equal(data.truncated,true);
  assert.equal(JSON.stringify(data).includes('unit-test-access'),false);
});
test('Cloudflare control-plane scope cannot be silently promoted to container file access',async()=>{
  const rows=[await fixture('cloudflare',cloud,'containers.read')];
  const data=await parse(await handleIdeSourceRequest(get('/api/work/ide/containers/applications?account='+cloud),env(rows),owner,{
    fetchImpl:async()=>Response.json({success:true,result:[{id:'app1',name:'worker-editor'}]})
  }));
  assert.equal(data.status,200);
  assert.equal(data.applications[0].name,'worker-editor');
  assert.equal(data.filesystemAvailable,false);
});

test('Google Drive file read is bounded and explicitly read-only',async()=>{
  const email='a@example.com';
  const rows=[await fixture('google_drive',email,'https://www.googleapis.com/auth/drive.file')];
  const result=await parse(await handleIdeSourceRequest(get('/api/work/ide/drive/file?account='+email+'&id=file_123'),env(rows),owner,{
    fetchImpl:async url=>{
      if(String(url).includes('?fields='))return Response.json({
        id:'file_123',name:'notes.md',mimeType:'text/markdown',size:'11',version:'4',capabilities:{canDownload:true}
      });
      return new Response('hello world',{headers:{'content-type':'text/plain','content-length':'11'}});
    }
  }));
  assert.equal(result.status,200);
  assert.equal(result.file.content,'hello world');
  assert.equal(result.file.version,'4');
  assert.equal(result.file.readonly,true);
});
test('Drive file cannot be opened as an arbitrary binary file or over size limit',async()=>{
  const email='a@example.com';
  const rows=[await fixture('google_drive',email,'https://www.googleapis.com/auth/drive.file')];
  const token=env(rows);
  let requests=0;
  const result=await parse(await handleIdeSourceRequest(get('/api/work/ide/drive/file?account='+email+'&id=file_123'),token,owner,{
    fetchImpl:async()=>{requests++;return Response.json({id:'file_123',name:'photo.png',mimeType:'image/png',size:'15424',version:'4'});}
  }));
  assert.equal(result.status,415);
  assert.equal(result.error,'binary_file_not_editable');
  assert.equal(requests,1);
});
test('Google Drive streams binary media through the preview route without UTF-8 conversion',async()=>{
  const email='a@example.com';
  const rows=[await fixture('google_drive',email,'https://www.googleapis.com/auth/drive.file')];
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10]);
  const response=await handleIdeSourceRequest(get('/api/work/ide/drive/file?account='+email+'&id=file_123&preview=1'),env(rows),owner,{
    fetchImpl:async url=>{
      if(String(url).includes('?fields='))return Response.json({id:'file_123',name:'photo.png',mimeType:'image/png',size:'8',version:'5',capabilities:{canDownload:true}});
      return new Response(bytes,{headers:{'content-type':'image/png','content-length':'8'}});
    }
  });
  assert.equal(response.status,200);
  assert.equal(response.headers.get('content-type'),'image/png');
  assert.equal(response.headers.get('x-file-version'),'5');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[...bytes]);
});
test('R2 object text read honors explicit jurisdiction and does not expose secrets',async()=>{
  const rows=[await fixture('cloudflare',cloud,'workers-r2-bucket-item.read')];
  const url='/api/work/ide/r2/file?account='+cloud+'&bucket=my-bucket&key=src%2Fnotes.md&jurisdiction=eu';
  const out=await parse(await handleIdeSourceRequest(get(url),env(rows),owner,{
    fetchImpl:async (resource,options)=>{
      assert.ok(String(resource).endsWith('/objects/src/notes.md'));
      assert.equal(options.headers['cf-r2-jurisdiction'],'eu');
      return new Response('hello R2',{headers:{'etag':'"etag-123"','content-type':'text/plain'}});
    }
  }));
  assert.equal(out.status,200);
  assert.equal(out.file.content,'hello R2');
  assert.equal(out.file.version,'etag-123');
  assert.equal(out.file.readonly,true);
  assert.equal(JSON.stringify(out).includes('unit-test-access'),false);
});
test('R2 streams binary media through the preview route and preserves jurisdiction',async()=>{
  const rows=[await fixture('cloudflare',cloud,'workers-r2-bucket-item.read')];
  const bytes=Uint8Array.from([0,255,1,2,3]);
  const response=await handleIdeSourceRequest(get('/api/work/ide/r2/file?account='+cloud+'&bucket=my-bucket&key=assets%2Fclip.mp4&jurisdiction=eu&preview=1'),env(rows),owner,{
    fetchImpl:async (resource,options)=>{
      assert.ok(String(resource).endsWith('/objects/assets/clip.mp4'));
      assert.equal(options.headers['cf-r2-jurisdiction'],'eu');
      return new Response(bytes,{headers:{'etag':'"etag-media"','content-type':'video/mp4','content-length':'5'}});
    }
  });
  assert.equal(response.status,200);
  assert.equal(response.headers.get('content-type'),'video/mp4');
  assert.equal(response.headers.get('x-file-version'),'etag-media');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[...bytes]);
});
test('R2 rejects path traversal, unsupported jurisdiction and write verbs',async()=>{
  const rows=[await fixture('cloudflare',cloud,'workers-r2-bucket-item.read')];
  const f=async()=>{throw Error('must not call provider');};
  const key=encodeURIComponent('../private.md');
  const base='/api/work/ide/r2/file?account='+cloud+'&bucket=my-bucket&key='+key;
  assert.equal((await handleIdeSourceRequest(get(base),env(rows),owner,{fetchImpl:f})).status,400);
  assert.equal((await handleIdeSourceRequest(get(base+'&jurisdiction=bad'),env(rows),owner,{fetchImpl:f})).status,400);
  assert.equal((await handleIdeSourceRequest(new Request('https://agentsam.example/api/work/ide/r2/file',{method:'POST'}),env(rows),owner,{fetchImpl:f})).status,405);
});

test('Drive text edit uses existing OAuth grant and rejects stale document version before upload',async()=>{
  const account='write@example.com';
  const rows=[await fixture('google_drive',account,'https://www.googleapis.com/auth/drive.file')];
  let uploads=0;
  const fetchImpl=async(url,options)=>{
    assert.equal(options.headers.authorization,'Bearer unit-test-access');
    if(String(url).includes('/upload/')){
      uploads++;
      assert.equal(options.method,'PATCH');
      assert.equal(new TextDecoder().decode(options.body),'Updated markdown');
      return Response.json({id:'file_123',version:'4'});
    }
    return Response.json({id:'file_123',name:'workspace.md',mimeType:'text/markdown',version:'3',size:50,
      capabilities:{canDownload:true,canEdit:true}});
  };
  const url='/api/work/ide/drive/file?account='+encodeURIComponent(account)+'&id=file_123';
  const makePut=version=>new Request('https://agentsam.example'+url,{method:'PUT',
    headers:{'content-type':'application/json'},body:JSON.stringify({id:'file_123',content:'Updated markdown',expectedVersion:version})});
  const stale=await parse(await handleIdeSourceRequest(makePut('2'),env(rows),owner,{fetchImpl}));
  assert.equal(stale.status,409);assert.equal(stale.error,'version_conflict');assert.equal(uploads,0);
  const saved=await parse(await handleIdeSourceRequest(makePut('3'),env(rows),owner,{fetchImpl}));
  assert.equal(saved.status,200);assert.equal(saved.file.version,'4');assert.equal(uploads,1);
  assert.equal(JSON.stringify(saved).includes('unit-test-access'),false);
});
test('Drive readonly grant cannot write even when file claims canEdit',async()=>{
  const account='readonly@example.com';
  const rows=[await fixture('google_drive',account,'https://www.googleapis.com/auth/drive.readonly')];
  let uploads=0;
  const url='/api/work/ide/drive/file?account='+encodeURIComponent(account)+'&id=file_123';
  const data=await parse(await handleIdeSourceRequest(new Request('https://agentsam.example'+url,{method:'PUT',
    headers:{'content-type':'application/json'},body:JSON.stringify({id:'file_123',content:'No',expectedVersion:'3'})}),env(rows),owner,{fetchImpl:async()=>{
      uploads++;return Response.json({id:'file_123',name:'file.md',mimeType:'text/markdown',version:'3',capabilities:{canEdit:true,canDownload:true}});
    }}));
  assert.equal(data.status,403);assert.equal(data.error,'drive_write_not_permitted');assert.equal(uploads,1);
});

test('R2 hierarchical list restores folders when the provider returns flat nested keys',()=>{
  const result=normalizeR2Listing({
    result:[{key:'src/a.ts',etag:'one'},{key:'src/nested/b.ts',etag:'two'},{key:'README.md',etag:'three'}],
    result_info:{delimited:[]},
  });
  assert.deepEqual(result.entries.map(entry=>entry.path),['src/','README.md']);
  const next=normalizeR2Listing({
    result:[{key:'src/a.ts',etag:'one'},{key:'src/nested/b.ts',etag:'two'}],
    result_info:{delimited:[]},
  },'src/');
  assert.deepEqual(next.entries.map(entry=>entry.path),['src/nested/','src/a.ts']);
});

test('Files discovery resolves plugin IDs from agentsam_plugins, not fixed source URLs',async()=>{
  const e=env([]);
  const original=e.DB.prepare.bind(e.DB);
  e.DB.prepare=(sql)=>{
    if(sql.includes('FROM agentsam_plugins'))return {
      all:async()=>({results:[
        {id:'plg_2ca659475bd1ee6a',provider_key:'google_drive',auth_type:'oauth',config_json:'{}'},
        {id:'plg_1111111111111111',provider_key:'github',auth_type:'oauth',config_json:'{}'},
        {id:'plg_2222222222222222',plugin_key:'cloudflare-media-messaging',provider_key:'cloudflare',auth_type:'oauth'},
        {id:'plg_4444444444444444',plugin_key:'agentsam-mcp',provider_key:'cloudflare',auth_type:'oauth'},
        {id:'plg_3333333333333333',plugin_key:'cloudflare',provider_key:'cloudflare',auth_type:'oauth'},
      ]}),
    };
    return original(sql);
  };
  const response=await parse(await handleIdeSourceRequest(get('/api/work/ide/sources'),e,owner));
  assert.equal(response.status,200);
  assert.deepEqual(response.connectionPlugins,{
    googleDrive:'plg_2ca659475bd1ee6a',
    github:'plg_1111111111111111',
    cloudflare:'plg_3333333333333333',
  });
  assert.equal(JSON.stringify(response).includes('access_token_encrypted'),false);
});

test('Drive metadata rehydrates a file through the same account grant without downloading content',async()=>{
  const account='a@example.com';
  const rows=[await fixture('google_drive',account,'https://www.googleapis.com/auth/drive.file')];
  let calls=0;
  const fetchImpl=async(url,opts)=>{
    calls++;
    assert.match(String(url),/\/drive\/v3\/files\/doc_123\?fields=/);
    assert.equal(opts.headers.authorization,'Bearer unit-test-access');
    return Response.json({id:'doc_123',name:'Proposal',mimeType:'application/vnd.google-apps.document',version:'9',capabilities:{canDownload:true,canEdit:true}});
  };
  const request=get('/api/work/ide/drive/file?account='+encodeURIComponent(account)+'&id=doc_123&metadata=1');
  const data=await parse(await handleIdeSourceRequest(request,env(rows),owner,{fetchImpl}));
  assert.equal(data.status,200);
  assert.deepEqual(data.file,{id:'doc_123',name:'Proposal',mimeType:'application/vnd.google-apps.document',size:0,version:'9',readonly:true});
  assert.equal(calls,1);
  const other=await handleIdeSourceRequest(request,env(rows),'unrelated_user',{fetchImpl});
  assert.equal(other.status,401);
  assert.equal(calls,1);
});
