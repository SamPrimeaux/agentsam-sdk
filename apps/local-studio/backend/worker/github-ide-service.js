/**
 * GitHub IDE files use the account-owned GitHub App installation first, with
 * the existing OAuth grant as a fallback. Tokens remain server-side and every
 * operation is scoped to an explicitly selected account, repository and path.
 */
import { resolveGithubConnectorAccess, isStudioGithubGrant } from './connector-oauth.js';
import { listPluginOAuthGrants } from './plugin-oauth-store.js';
import { resolveGitHubAppInstallationAccess } from './github-app-service.js';

const API = 'https://api.github.com';
const MAX_BYTES = 1024 * 1024;
const MAX_PREVIEW_BYTES = 100 * 1024 * 1024;
const safeRepo = value => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value || '') && !value.split('/').some(p=>p==='.'||p==='..');
const safeBranch = value => typeof value==='string' && value.length>0 && value.length<180 &&
  !/(^\/|\.\.|[\x00-\x20~^:?*\\\[]|\/$|\.lock$|@\{)/.test(value);
const safePath = value => typeof value==='string' && value.length>0 && value.length<850 &&
  !value.startsWith('/') && !value.includes('\\') && !value.includes('\0') &&
  !value.split('/').some(p=>!p||p==='.'||p==='..');
const toPath = p => p.split('/').map(encodeURIComponent).join('/');
function json(value,status=200){return Response.json(value,{status,headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff'}});}
function error(code,status=400){return json({ok:false,error:code},status);}
const providerCode = status => status===401?'github_reconnect_required':status===403?'github_permission_denied':status===404?'github_resource_not_found':status===409||status===422?'version_conflict':'github_provider_error';

async function requestProvider(fetchImpl,token,path,method='GET',payload){
  const response=await fetchImpl(API+path,{
    method,redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
      'x-github-api-version':'2022-11-28','user-agent':'agentsam-local-studio',...(payload?{'content-type':'application/json'}:{})},
    ...(payload?{body:JSON.stringify(payload)}:{}),
  });
  if(!response.ok)return {ok:false,status:response.status,code:providerCode(response.status)};
  return {ok:true,data:await response.json().catch(()=>null)};
}
function decodeBytes(encoded,maxBytes=MAX_BYTES) {
  const raw=encoded.replace(/\s/g,'');
  if(raw.length>Math.ceil(maxBytes*4/3)+8)throw Error('file_too_large');
  const binary=atob(raw);
  if(binary.length>maxBytes)throw Error('file_too_large');
  return Uint8Array.from(binary,c=>c.charCodeAt(0));
}
function decodeText(encoded) {
  return new TextDecoder('utf-8',{fatal:true}).decode(decodeBytes(encoded,MAX_BYTES));
}
const MIME_BY_EXTENSION={
  png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',svg:'image/svg+xml',avif:'image/avif',bmp:'image/bmp',tif:'image/tiff',tiff:'image/tiff',
  mp4:'video/mp4',webm:'video/webm',mov:'video/quicktime',m4v:'video/x-m4v',avi:'video/x-msvideo',mkv:'video/x-matroska',
  mp3:'audio/mpeg',wav:'audio/wav',m4a:'audio/mp4',aac:'audio/aac',ogg:'audio/ogg',oga:'audio/ogg',flac:'audio/flac',opus:'audio/opus',pdf:'application/pdf',
};
function mimeTypeForPath(path){const ext=String(path||'').split(/[?#]/,1)[0].split('.').at(-1)?.toLowerCase()||'';return MIME_BY_EXTENSION[ext]||'application/octet-stream';}
function encodeText(content){
  const bytes=new TextEncoder().encode(content);
  if(bytes.length>MAX_BYTES)throw Error('file_too_large');
  let binary='';
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}
export function isGithubIdeSourceRequest(path){
  return /^\/api\/work\/ide\/github\/(repos|tree|file|branches|changes|search|pulls)$/.test(path);
}
export async function handleGithubIdeSourceRequest(request,env,owner,opts={}){
  if(!owner)return error('unauthorized',401);
  const url=new URL(request.url);
  if(!isGithubIdeSourceRequest(url.pathname))return error('not_found',404);
  const {searchParams:sp}=url;
  const account=String(sp.get('account')||'').trim();
  const fetchImpl=opts.fetchImpl||fetch;
  const grant = await resolveGithubConnectorAccess(env, owner, account, { fetchImpl });
  if (!grant.ok) return error(grant.code, grant.code === 'github_oauth_refresh_unavailable' ? 503 : 401);
  let appAccess = null;
  let token = grant.accessToken;
  let appFailure = null;
  try {
    appAccess = await resolveGitHubAppInstallationAccess(env, owner, account, fetchImpl, {
      userAccessToken: grant.accessToken,
      installationId: sp.get('installation_id') || '',
    });
    token = appAccess.token;
  } catch (error) { appFailure = error; }
  const method=request.method;
  if(url.pathname.endsWith('/repos')){
    if(method!=='GET')return error('method_not_allowed',405);
    const page=Number(sp.get('page')||1);
    if(!Number.isInteger(page)||page<1||page>10)return error('github_page_invalid');
    if (appAccess) {
      const installed = await requestProvider(fetchImpl, token, '/installation/repositories?per_page=100&page='+page);
      if (!installed.ok) return error(installed.code, installed.status);
      const repos = installed.data?.repositories;
      if (!Array.isArray(repos)) return error('github_listing_invalid', 502);
      const mapped = repos.filter(repo=>safeRepo(repo?.full_name)).map(repo=>({
        fullName:repo.full_name,
        defaultBranch:repo.default_branch,
        private:Boolean(repo.private),
        // Installation tokens report every repo permission as false, so write
        // access comes from the installation's own grant.
        canPush:appAccess.installation.permissions?.contents==='write',
      }));
      const total = Number(installed.data?.total_count || mapped.length);
      return json({ok:true,repositories:mapped,nextPage:total>page*100?page+1:null,
        truncated:false,authSource:'github_app_installation',appInstallationId:String(appAccess.installation.id)});
    }
    // User OAuth fallback: enumerate App installations and their repository grants.
    const installed=await requestProvider(fetchImpl,token,'/user/installations?per_page=100');
    if(!installed.ok)return error(installed.code,installed.status);
    const installs=installed.data?.installations;
    if(!Array.isArray(installs)||installs.length>30||Number(installed.data.total_count||0)>30)
      return error('github_installation_listing_too_large',409);
    const all=new Map();
    for(const installation of installs) {
      if(!Number.isSafeInteger(installation.id)||installation.id<=0)continue;
      const contentsWrite=installation.permissions?.contents==='write';
      for(let part=1;part<=10;part++){
        const result=await requestProvider(fetchImpl,token,
          '/user/installations/'+installation.id+'/repositories?per_page=100&page='+part);
        if(!result.ok)return error(result.code,result.status);
        const repos=result.data?.repositories;
        if(!Array.isArray(repos))return error('github_listing_invalid',502);
        for(const repo of repos){
          if(!safeRepo(repo.full_name))continue;
          all.set(repo.full_name,{
            fullName:repo.full_name,defaultBranch:repo.default_branch,
            private:Boolean(repo.private),
            canPush:contentsWrite && Boolean(repo.permissions?.push||repo.permissions?.admin),
          });
        }
        if(part===10&&Number(result.data.total_count||0)>1000)
          return error('github_repo_listing_too_large',409);
        if(repos.length<100)break;
      }
    }
    const ordered=[...all.values()].sort((a,b)=>a.fullName.localeCompare(b.fullName));
    if(ordered.length>1000)return error('github_repo_listing_too_large',409);
    const start=(page-1)*100;
    return json({ok:true,repositories:ordered.slice(start,start+100),
      nextPage:ordered.length>start+100?page+1:null,truncated:false});
  }
  const repo=String(sp.get('repo')||'');
  if(!safeRepo(repo))return error('github_repository_required');
  // Cloud Code only ever creates and writes its own agentsam/ branches.
  if(url.pathname.endsWith('/branches') && method==='POST'){
    const body=await request.json().catch(()=>null);
    const from=body?.from, name=body?.name;
    if(!safeBranch(from)||!safeBranch(name)||!name.startsWith('agentsam/'))return error('github_work_branch_invalid');
    const existing=await requestProvider(fetchImpl,token,'/repos/'+repo+'/git/ref/heads/'+toPath(name));
    if(existing.ok)return json({ok:true,branch:name,created:false});
    if(existing.status!==404)return error(existing.code,existing.status);
    const head=await requestProvider(fetchImpl,token,'/repos/'+repo+'/git/ref/heads/'+toPath(from));
    if(!head.ok)return error(head.code,head.status);
    const made=await requestProvider(fetchImpl,token,'/repos/'+repo+'/git/refs','POST',{ref:'refs/heads/'+name,sha:head.data?.object?.sha});
    if(!made.ok)return error(made.code,made.status);
    return json({ok:true,branch:name,created:true});
  }
  if(url.pathname.endsWith('/pulls')){
    if(method!=='POST')return error('method_not_allowed',405);
    const body=await request.json().catch(()=>null);
    const title=String(body?.title||'').trim().slice(0,240);
    if(!title||!safeBranch(body?.base)||!safeBranch(body?.head)||!body.head.startsWith('agentsam/'))return error('github_pull_request_invalid');
    const made=await requestProvider(fetchImpl,token,'/repos/'+repo+'/pulls','POST',
      {title,head:body.head,base:body.base,body:String(body?.body||'').slice(0,20000)});
    if(!made.ok)return error(made.status===422?'github_pull_request_rejected':made.code,made.status);
    return json({ok:true,pull:{number:made.data?.number,url:made.data?.html_url}});
  }
  if(url.pathname.endsWith('/branches')){
    if(method!=='GET')return error('method_not_allowed',405);
    const page=Number(sp.get('page')||1);
    if(!Number.isInteger(page)||page<1||page>10)return error('github_page_invalid');
    const result=await requestProvider(fetchImpl,token,
      '/repos/'+repo+'/branches?per_page=100&page='+page);
    if(!result.ok)return error(result.code,result.status);
    if(!Array.isArray(result.data))return error('github_branch_listing_invalid',502);
    const branches=result.data.filter(row=>safeBranch(row?.name)).map(row=>({name:row.name,protected:Boolean(row.protected)}));
    return json({ok:true,branches,nextPage:branches.length===100 && page<10?page+1:null,
      truncated:branches.length===100 && page===10});
  }
  const branch=String(sp.get('branch')||'');
  if(!safeBranch(branch))return error('github_repository_and_branch_required');
  if(url.pathname.endsWith('/changes')){
    if(method!=='GET')return error('method_not_allowed',405);
    const base=String(sp.get('base')||'');
    if(!safeBranch(base))return error('github_base_branch_required');
    const requestedPath=String(sp.get('path')||'');
    if(requestedPath&&!safePath(requestedPath))return error('github_path_invalid');
    // This is a committed base-branch comparison. Local working-tree and staged
    // changes belong to the paired local runtime, never this GitHub provider.
    if(base===branch){
      if(requestedPath)return error('github_diff_not_found',404);
      return json({ok:true,base,branch,ahead:0,behind:0,files:[]});
    }
    const result=await requestProvider(fetchImpl,token,
      '/repos/'+repo+'/compare/'+encodeURIComponent(base)+'...'+encodeURIComponent(branch)+'?per_page=100');
    if(!result.ok)return error(result.code,result.status);
    const files=result.data?.files;
    if(!Array.isArray(files))return error('github_compare_invalid',502);
    // Never misrepresent an incomplete GitHub compare as a complete Changes list.
    if(files.length>=100)return error('github_compare_too_large',409);
    const mapped=files.filter(file=>safePath(file.filename)).map(file=>({
      path:file.filename,status:String(file.status||'modified'),
      previous_path:file.previous_filename&&safePath(file.previous_filename)?file.previous_filename:null,
      sha:typeof file.sha==='string'?file.sha:null,
      additions:Number.isFinite(Number(file.additions))?Number(file.additions):null,
      deletions:Number.isFinite(Number(file.deletions))?Number(file.deletions):null,
    }));
    if(requestedPath){
      const file=mapped.find(item=>item.path===requestedPath);
      if(!file)return error('github_diff_not_found',404);
      const raw=files.find(item=>item.filename===requestedPath);
      const patch=typeof raw?.patch==='string'?raw.patch:null;
      const readTextAtRef=async(ref,relativePath)=>{
        const content=await requestProvider(fetchImpl,token,
          '/repos/'+repo+'/contents/'+toPath(relativePath)+'?ref='+encodeURIComponent(ref));
        if(!content.ok)return {ok:false,status:content.status,code:content.code};
        const body=content.data;
        if(!body||body.type!=='file'||body.encoding!=='base64'||Number(body.size||0)>MAX_BYTES)return {ok:true,text:null};
        try{return {ok:true,text:decodeText(body.content||'')};}
        catch(error){
          if(error?.message==='file_too_large'||error?.message==='binary_file_not_editable')return {ok:true,text:null};
          return {ok:false,status:502,code:'github_diff_content_invalid'};
        }
      };
      const oldPath=file.previous_path||file.path;
      const [original,modified]=await Promise.all([
        file.status==='added'?Promise.resolve({ok:true,text:''}):readTextAtRef(base,oldPath),
        file.status==='removed'?Promise.resolve({ok:true,text:''}):readTextAtRef(branch,file.path),
      ]);
      if(!original.ok)return error(original.code||'github_diff_original_unavailable',original.status||502);
      if(!modified.ok)return error(modified.code||'github_diff_modified_unavailable',modified.status||502);
      const originalText=original.text;
      const modifiedText=modified.text;
      const binary=originalText===null||modifiedText===null;
      return json({ok:true,base,branch,file:{...file,patch,binary,
        originalText:binary?null:originalText,modifiedText:binary?null:modifiedText}});
    }
    return json({ok:true,base,branch,
      ahead:Number(result.data?.ahead_by)||0,behind:Number(result.data?.behind_by)||0,
      files:mapped});
  }
  if(url.pathname.endsWith('/search')){
    if(method!=='GET')return error('method_not_allowed',405);
    const needle=String(sp.get('q')||'').trim().toLowerCase();
    if(!needle)return error('github_search_query_required');
    const result=await requestProvider(fetchImpl,token,'/repos/'+repo+'/git/trees/'+encodeURIComponent(branch)+'?recursive=1');
    if(!result.ok)return error(result.code,result.status);
    const found=(result.data?.tree||[]).filter(x=>x.type==='blob'&&String(x.path).toLowerCase().includes(needle));
    return json({ok:true,paths:found.slice(0,100).map(x=>x.path),total:found.length,
      truncated:found.length>100||Boolean(result.data?.truncated)});
  }
  const filePath=String(sp.get('path')||'');
  if(filePath && !safePath(filePath))return error('github_path_invalid');
  const urlPath='/repos/'+repo+'/contents'+(filePath?'/'+toPath(filePath):'');
  if(url.pathname.endsWith('/tree')){
    if(method!=='GET')return error('method_not_allowed',405);
    const result=await requestProvider(fetchImpl,token,urlPath+'?ref='+encodeURIComponent(branch));
    if(!result.ok)return error(result.code,result.status);
    if(!Array.isArray(result.data))return error('github_folder_expected',400);
    return json({ok:true,entries:result.data.filter(x=>['file','dir'].includes(x.type)&&safePath(x.path)).map(x=>({
      id:x.path,name:x.name,kind:x.type==='dir'?'folder':'file',size:Number(x.size||0),
      version:x.sha||null,
    }))});
  }
  if(!filePath)return error('github_file_path_required');
  if(method==='GET'){
    const result=await requestProvider(fetchImpl,token,urlPath+'?ref='+encodeURIComponent(branch));
    if(!result.ok)return error(result.code,result.status);
    const file=result.data;
    if(!file || file.type!=='file' || !/^[a-f0-9]{40}$/i.test(file.sha||''))return error('github_file_unavailable',415);
    if(sp.get('preview')==='1'){
      if(Number(file.size||0)>MAX_PREVIEW_BYTES)return error('file_too_large',413);
      const headers=new Headers({'content-type':mimeTypeForPath(file.name||filePath),'cache-control':'private, no-store',
        'content-disposition':'inline','x-content-type-options':'nosniff','x-file-version':file.sha});
      if(file.encoding==='base64'){
        try{return new Response(decodeBytes(file.content||'',MAX_PREVIEW_BYTES),{status:200,headers});}
        catch(e){return error(e.message==='file_too_large'?'file_too_large':'github_binary_preview_unavailable',e.message==='file_too_large'?413:415);}
      }
      // Contents API omits inline content for larger blobs. Fetch only GitHub's
      // canonical raw host with the same user-scoped token, never a caller URL.
      let rawUrl;
      try{
        const parsed=new URL(String(file.download_url||''));
        if(parsed.protocol!=='https:'||parsed.hostname!=='raw.githubusercontent.com')return error('github_binary_preview_unavailable',415);
        rawUrl=parsed.toString();
      }catch{return error('github_binary_preview_unavailable',415);}
      const raw=await fetchImpl(rawUrl,{headers:{authorization:'Bearer '+token,accept:'application/octet-stream'},redirect:'error'});
      if(!raw.ok)return error('github_binary_preview_unavailable',raw.status===404?404:502);
      const length=raw.headers.get('content-length')||String(file.size||'');
      if(Number(length)>MAX_PREVIEW_BYTES)return error('file_too_large',413);
      if(length)headers.set('content-length',length);
      const rawType=raw.headers.get('content-type');
      if(rawType&&rawType!=='application/octet-stream')headers.set('content-type',rawType);
      return new Response(raw.body,{status:200,headers});
    }
    if(file.encoding!=='base64')return error('github_text_file_unavailable',415);
    if(Number(file.size||0)>MAX_BYTES)return error('file_too_large',413);
    try{return json({ok:true,file:{id:file.path,name:file.name,content:decodeText(file.content||''),
      version:file.sha,readonly:false}});}
    catch(e){return error(e.message==='file_too_large'?'file_too_large':'binary_file_not_editable',e.message==='file_too_large'?413:415);}
  }
  if(method!=='PUT')return error('method_not_allowed',405);
  let body;
  try{body=await request.json();}catch{return error('invalid_json');}
  // A new file has no sha; that is only allowed on a work branch.
  const creating=body.expectedSha===null&&branch.startsWith('agentsam/');
  if(typeof body.content!=='string'||!(creating||/^[a-f0-9]{40}$/i.test(body.expectedSha||''))||
      body.branch!==branch || body.path!==filePath)return error('github_version_required');
  let encoded;
  try{encoded=encodeText(body.content);}catch{return error('file_too_large',413);}
  const result=await requestProvider(fetchImpl,token,urlPath,'PUT',{
    message:'Edit '+filePath+' via AgentSam IDE',
    content:encoded,...(creating?{}:{sha:body.expectedSha}),branch,
  });
  if(!result.ok)return error(result.code,result.status===422?409:result.status);
  const version=result.data?.content?.sha;
  if(!/^[a-f0-9]{40}$/i.test(version||''))return error('github_write_unverified',502);
  return json({ok:true,file:{id:filePath,name:filePath.split('/').at(-1),content:body.content,version,readonly:false}});
}

// The same account-owned GitHub provider used by the IDE also executes the
// registered global tools. Explicitly enumerate implemented handlers; do not
// advertise schema rows whose operation has no executor, or send them to MCP.
const REGISTRY_GITHUB_READS = new Set([
  'agentsam_github_check_permission','agentsam_github_commit_get','agentsam_github_commit_status_get',
  'agentsam_github_compare','agentsam_github_list_branches','agentsam_github_list_commits','agentsam_github_grep','agentsam_github_job_logs_get','agentsam_github_pr_diff',
  'agentsam_github_pr_files','agentsam_github_pr_get','agentsam_github_pr_list',
  'agentsam_github_read','agentsam_github_read_many','agentsam_github_repo_get',
  'agentsam_github_repo_list','agentsam_github_search','agentsam_github_search_issues_prs',
  'agentsam_github_tree','agentsam_github_workflow_jobs_list',
  'agentsam_github_workflow_run_get','agentsam_github_workflow_runs_list',
]);
export function isRegisteredGithubRead(tool) {
  return tool?.plugin_key==='github' && tool.handler_type==='github'
    && tool.connector_access_class==='read' && REGISTRY_GITHUB_READS.has(tool.tool_key);
}
const REGISTRY_GITHUB_WRITES=new Set([
  'agentsam_github_comment_create','agentsam_github_commit_status_set','agentsam_github_commit_tree',
  'agentsam_github_create_branch','agentsam_github_create_repo','agentsam_github_delete','agentsam_github_delete_branch',
  'agentsam_github_issue','agentsam_github_patch','agentsam_github_pr','agentsam_github_pr_create',
  'agentsam_github_pr_merge','agentsam_github_pr_update','agentsam_github_write',
]);
export function isRegisteredGithubWrite(tool){
  return tool?.plugin_key==='github' && tool.handler_type==='github'
    && tool.connector_access_class==='write' && REGISTRY_GITHUB_WRITES.has(tool.tool_key);
}
export function isRegisteredGithubTool(tool){return isRegisteredGithubRead(tool)||isRegisteredGithubWrite(tool);}
const ghError=code=>Object.assign(new Error(code),{code});
function encodedRef(value) {
  if(!safeBranch(String(value||''))) throw ghError('github_ref_invalid');
  return encodeURIComponent(value);
}
function numericId(value) {
  const id=String(value||'');
  if(!/^[1-9][0-9]{0,18}$/.test(id)) throw ghError('github_resource_id_invalid');
  return id;
}
function queryParams(values) {
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries(values)) if(value!=null && value!=='') params.set(key,String(value));
  return params.size?'?'+params:'';
}
function boundedLimit(value, fallback=30, max=100) {
  const n=value==null?fallback:Number(value);
  if(!Number.isSafeInteger(n)||n<1||n>max)throw ghError('github_limit_invalid');
  return n;
}
export async function executeRegisteredGithubTool(env, owner, tool, args={}, options={}) {
  if(!isRegisteredGithubTool(tool))throw ghError('github_registered_handler_unavailable');
  if(isRegisteredGithubWrite(tool)&&options.allowWrites!==true)throw ghError('github_write_requires_action_approval');
  const fetchImpl=options.fetchImpl||fetch;
  const grants=await (options.listGrants||listPluginOAuthGrants)(env,owner,{providerKey:'github',pluginKey:'github',grantKind:'provider'});
  const clientId=env.GITHUB_CLIENT_ID;
  const eligible=grants.filter(g=>Number(g.installation_enabled)===1 && g.setup_status==='connected'
    && isStudioGithubGrant(g,clientId) && (!options.installationId||g.installation_id===options.installationId));
  const accounts=[...new Set(eligible.map(g=>g.provider_account_id).filter(Boolean))];
  if(accounts.length!==1)throw ghError(accounts.length?'github_account_selection_required':'github_oauth_required');
  const account=accounts[0];
  const grant=await (options.resolveAccess||resolveGithubConnectorAccess)(env,owner,account,{fetchImpl});
  if(!grant.ok)throw ghError(grant.code||'github_oauth_required');
  const read=async path=>{
    const result=await requestProvider(fetchImpl,grant.accessToken,path);
    if(!result.ok)throw ghError(result.code);
    return result.data;
  };
  const key=tool.tool_key;
  if(isRegisteredGithubWrite(tool))return executeGithubRegistryMutation(fetchImpl,grant.accessToken,key,args);
  if(key==='agentsam_github_repo_list'){
    const limit=boundedLimit(args.limit);
    const type=args.type||'all',sort=args.sort||'updated';
    if(!['all','owner','public','private','member'].includes(type)||!['created','updated','pushed','full_name'].includes(sort))throw ghError('github_repo_list_invalid');
    const repos=await read('/user/repos'+queryParams({type,sort,per_page:limit}));
    if(!Array.isArray(repos))throw ghError('github_listing_invalid');
    return {ok:true,repositories:repos.map(r=>({full_name:r.full_name,default_branch:r.default_branch,private:r.private,permissions:r.permissions,html_url:r.html_url})),possibly_truncated:repos.length===limit};
  }
  if(key==='agentsam_github_search_issues_prs'){
    const q=String(args.q||'').trim();if(!q||q.length>500)throw ghError('github_query_invalid');
    return {ok:true,result:await read('/search/issues'+queryParams({q,per_page:30}))};
  }
  if(!safeRepo(args.repo))throw ghError('github_repository_required');
  const base='/repos/'+args.repo;
  const readFile=async(file,defaultRef)=>{
    const path=typeof file==='string'?file:file?.path;
    if(!safePath(path))throw ghError('github_path_invalid');
    const ref=(typeof file==='object'&&(file.ref||file.branch))||defaultRef;
    if(ref)encodedRef(ref);
    const r=await read(base+'/contents/'+toPath(path)+queryParams({ref}));
    if(r?.type!=='file'||r.encoding!=='base64')throw ghError('github_file_not_text');
    const bytes=decodeBytes(r.content||'');
    const offset=Number(args.byte_offset||0),max=boundedLimit(args.max_bytes,12000,MAX_BYTES);
    if(!Number.isSafeInteger(offset)||offset<0||offset>bytes.length)throw ghError('github_byte_offset_invalid');
    if(offset<bytes.length&&(bytes[offset]&0xc0)===0x80)throw ghError('github_byte_offset_not_character_boundary');
    let end=Math.min(bytes.length,offset+max);
    while(end<bytes.length&&end>offset&&(bytes[end]&0xc0)===0x80)end--;
    if(end===offset&&offset<bytes.length)throw ghError('github_max_bytes_too_small');
    return {path,sha:r.sha,size:bytes.length,content:new TextDecoder('utf-8',{fatal:true}).decode(bytes.slice(offset,end)),next_byte_offset:end<bytes.length?end:null};
  };
  const boundedText=async response=>{
    if(!response.ok)throw ghError(providerCode(response.status));
    const reader=response.body?.getReader();
    if(!reader)return {text:'',truncated:false};
    const decoder=new TextDecoder();let text='',bytes=0,truncated=false;
    try{
      for(;;){
        const {value,done}=await reader.read();if(done)break;
        const remain=64000-bytes;
        if(value.length>remain){text+=decoder.decode(value.slice(0,remain),{stream:true});truncated=true;await reader.cancel();break;}
        bytes+=value.length;text+=decoder.decode(value,{stream:true});
      }
    }finally{reader.releaseLock();}
    return {text:text+decoder.decode(),truncated};
  };
  let path;
  switch(key){
    case 'agentsam_github_pr_diff':{
      const response=await fetchImpl(API+base+'/pulls/'+numericId(args.pull_number),{redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{authorization:'Bearer '+grant.accessToken,accept:'application/vnd.github.diff','user-agent':'agentsam-local-studio'}});
      return {ok:true,...await boundedText(response)};}
    case 'agentsam_github_job_logs_get':{
      const response=await fetchImpl(API+base+'/actions/jobs/'+numericId(args.job_id)+'/logs',{redirect:'manual',signal:AbortSignal.timeout(15000),
        headers:{authorization:'Bearer '+grant.accessToken,accept:'application/vnd.github+json','user-agent':'agentsam-local-studio'}});
      if(response.status>=300&&response.status<400){
        let target;try{target=new URL(response.headers.get('location'));}catch{throw ghError('github_logs_redirect_invalid');}
        if(target.protocol!=='https:'||target.username||target.password||!/(?:^|\.)(?:actions\.githubusercontent\.com|blob\.core\.windows\.net)$/.test(target.hostname))throw ghError('github_logs_redirect_untrusted');
        // The provider returns an expiring signed URL: never forward the OAuth token to it.
        const logs=await fetchImpl(target,{redirect:'error',signal:AbortSignal.timeout(15000)});
        return {ok:true,...await boundedText(logs)};
      }
      return {ok:true,...await boundedText(response)};}
    case 'agentsam_github_grep':{
      if(args.regex===true)throw ghError('github_regex_search_unavailable_use_literal');
      const pattern=String(args.pattern||'');
      if(!pattern||pattern.length>500)throw ghError('github_search_pattern_invalid');
      const ref=args.branch||(await read(base))?.default_branch;
      const tree=await read(base+'/git/trees/'+encodedRef(ref)+'?recursive=1');
      const prefix=args.path||'';
      if(prefix&&!safePath(prefix))throw ghError('github_path_invalid');
      const maxFiles=boundedLimit(args.max_files,15,25),limit=boundedLimit(args.limit,30,100);
      const candidates=(tree?.tree||[]).filter(f=>f.type==='blob'&&Number(f.size||0)<=65536&&safePath(f.path)&&(!prefix||f.path===prefix||f.path.startsWith(prefix+'/')));
      const matches=[];let scanned=0,skipped=0;
      for(const file of candidates.slice(0,maxFiles)){
        if(matches.length>=limit)break;
        try{
          const current=await readFile(file.path,ref);
          scanned++;
          for(const [i,line] of current.content.split('\n').entries()){
            if(line.includes(pattern))matches.push({path:file.path,line:i+1,text:line.slice(0,500)});
            if(matches.length>=limit)break;
          }
          if(current.next_byte_offset!==null)skipped++;
        }catch(error){
          if(error.code==='github_file_not_text'||error.message==='file_too_large'||error instanceof TypeError){skipped++;continue;}
          throw error;
        }
      }
      return {ok:true,matches,scanned,skipped,truncated:Boolean(tree?.truncated)||scanned+skipped<candidates.length||matches.length>=limit||skipped>0};}

    case 'agentsam_github_check_permission': {const r=await read(base);return {ok:true,repo:args.repo,permissions:r?.permissions||null};}
    case 'agentsam_github_repo_get':path=base;break;
    case 'agentsam_github_commit_get':path=base+'/commits/'+encodedRef(args.sha);break;
    case 'agentsam_github_commit_status_get':path=base+'/commits/'+encodedRef(args.sha)+'/status';break;
    case 'agentsam_github_compare':path=base+'/compare/'+encodedRef(args.base)+'...'+encodedRef(args.head);break;
    case 'agentsam_github_list_branches':path=base+'/branches?per_page=100';break;
    case 'agentsam_github_list_commits':{
      const sha=args.sha||args.ref||args.branch;if(sha)encodedRef(sha);
      path=base+'/commits'+queryParams({sha,per_page:boundedLimit(args.limit)});break;}
    case 'agentsam_github_pr_get':path=base+'/pulls/'+numericId(args.pull_number);break;
    case 'agentsam_github_pr_files':path=base+'/pulls/'+numericId(args.pull_number)+'/files?per_page=100';break;
    case 'agentsam_github_pr_list':
      path=base+'/pulls'+queryParams({state:args.state,head:args.head,base:args.base,per_page:100});break;
    case 'agentsam_github_read':return {ok:true,file:await readFile(args.path,args.ref||args.branch)};
    case 'agentsam_github_read_many':{
      const files=args.files||args.paths;
      if(!Array.isArray(files)||!files.length||files.length>12)throw ghError('github_batch_paths_invalid');
      const result=[];
      for(const file of files)result.push(await readFile(file,args.ref||args.branch));
      return {ok:true,files:result};}
    case 'agentsam_github_search':{
      const q=String(args.q||'').trim();if(!q||q.length>500||/\brepo:/i.test(q))throw ghError('github_query_invalid');
      path='/search/code'+queryParams({q:q+' repo:'+args.repo,per_page:30});break;}
    case 'agentsam_github_tree':{
      const ref=args.ref||args.branch||(await read(base))?.default_branch;
      path=base+'/git/trees/'+encodedRef(ref)+queryParams({recursive:args.recursive===false?undefined:1});break;}
    case 'agentsam_github_workflow_jobs_list':path=base+'/actions/runs/'+numericId(args.run_id)+'/jobs?per_page=100';break;
    case 'agentsam_github_workflow_run_get':path=base+'/actions/runs/'+numericId(args.run_id);break;
    case 'agentsam_github_workflow_runs_list':{
      const workflow=String(args.workflow_id||'');
      if(workflow&&!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,160}$/.test(workflow))throw ghError('github_workflow_id_invalid');
      const suffix=workflow?'/workflows/'+encodeURIComponent(workflow)+'/runs':'/runs';
      path=base+'/actions'+suffix+queryParams({branch:args.branch,status:args.status,event:args.event,per_page:100});break;}
    default:throw ghError('github_registered_handler_unavailable');
  }
  return {ok:true,result:await read(path)};
}

export async function executeRegisteredGithubRead(env,owner,tool,args,options={}) {
  if(!isRegisteredGithubRead(tool))throw ghError('github_registered_handler_unavailable');
  return executeRegisteredGithubTool(env,owner,tool,args,{...options,allowWrites:false});
}

// Mutations stay behind the registry's action approval and the same OAuth
// grant. No guessed repository/branch, platform token or forced ref updates.
async function executeGithubRegistryMutation(fetchImpl,token,key,args){
  const call=async(path,method='GET',body)=>{
    const result=await requestProvider(fetchImpl,token,path,method,body);
    if(!result.ok)throw ghError(result.code);
    return result.data;
  };
  const required=(value,name,max=20000)=>{
    if(typeof value!=='string'||!value.trim()||value.length>max)throw ghError('github_'+name+'_invalid');
    return value;
  };
  const optional=(names)=>Object.fromEntries(names.filter(k=>args[k]!==undefined).map(k=>[k,args[k]]));
  if(key==='agentsam_github_create_repo'){
    if(args.workspace_id)throw ghError('github_workspace_link_requires_workspace_route');
    const name=required(args.name,'repository_name',100);
    if(!/^[A-Za-z0-9_.-]+$/.test(name)||name==='.'||name==='..')throw ghError('github_repository_name_invalid');
    const org=args.org;
    if(org&&!/^[A-Za-z0-9-]{1,39}$/.test(org))throw ghError('github_org_invalid');
    const result=await call(org?'/orgs/'+org+'/repos':'/user/repos','POST',{name,private:args.private!==false,...optional(['description','auto_init','homepage'])});
    return {ok:true,result};
  }
  if(!safeRepo(args.repo))throw ghError('github_repository_required');
  const base='/repos/'+args.repo;
  const branch=()=>{encodedRef(args.branch);return args.branch;};
  const filePath=()=>{if(!safePath(args.path))throw ghError('github_path_invalid');return base+'/contents/'+toPath(args.path);};
  let result;
  switch(key){
    case 'agentsam_github_comment_create':
      result=await call(base+'/issues/'+numericId(args.issue_number)+'/comments','POST',{body:required(args.body,'comment')});break;
    case 'agentsam_github_commit_status_set':
      if(!['error','failure','pending','success'].includes(args.state))throw ghError('github_commit_status_invalid');
      result=await call(base+'/statuses/'+encodedRef(args.sha),'POST',{state:args.state,context:args.context||'agentsam',...optional(['description','target_url'])});break;
    case 'agentsam_github_create_branch':{
      encodedRef(args.name);encodedRef(args.base);
      const sha=/^[a-f0-9]{40}$/i.test(args.base)?args.base:(await call(base+'/git/ref/heads/'+toPath(args.base)))?.object?.sha;
      if(!/^[a-f0-9]{40}$/i.test(sha||''))throw ghError('github_base_sha_invalid');
      result=await call(base+'/git/refs','POST',{ref:'refs/heads/'+args.name,sha});break;}
    case 'agentsam_github_delete_branch':
      await call(base+'/git/refs/heads/'+toPath(branch()),'DELETE');return {ok:true,deleted:true,branch:args.branch};
    case 'agentsam_github_issue':{
      const op=args.operation;
      if(op==='create')result=await call(base+'/issues','POST',{title:required(args.title,'issue_title',240),...optional(['body','labels'])});
      else if(op==='list')result=await call(base+'/issues'+queryParams({state:args.state,per_page:100}));
      else if(op==='get')result=await call(base+'/issues/'+numericId(args.issue_number));
      else if(op==='close'||op==='update')result=await call(base+'/issues/'+numericId(args.issue_number),'PATCH',op==='close'?{state:'closed'}:optional(['title','body','labels','state']));
      else throw ghError('github_issue_operation_invalid');
      break;}
    case 'agentsam_github_pr':
    case 'agentsam_github_pr_create':{
      encodedRef(args.base);
      const head=required(args.head,'head_branch',180);
      if(!safeBranch(head.includes(':')?head.split(':').at(-1):head))throw ghError('github_head_branch_invalid');
      result=await call(base+'/pulls','POST',{title:required(args.title,'pr_title',240),head,base:args.base,...optional(['body','draft','maintainer_can_modify'])});break;}
    case 'agentsam_github_pr_update':
      if(args.base!==undefined)encodedRef(args.base);
      result=await call(base+'/pulls/'+numericId(args.pull_number),'PATCH',optional(['title','body','state','base']));break;
    case 'agentsam_github_pr_merge':{
      const method=args.merge_method||'merge';
      if(!['merge','squash','rebase'].includes(method)||! /^[a-f0-9]{40}$/i.test(args.expected_head_sha||''))throw ghError('github_pr_merge_requires_expected_head_sha');
      result=await call(base+'/pulls/'+numericId(args.pull_number)+'/merge','PUT',{merge_method:method,sha:args.expected_head_sha,...optional(['commit_title','commit_message'])});
      if(result?.merged!==true)throw ghError('github_pr_not_merged');break;}
    case 'agentsam_github_write':
    case 'agentsam_github_patch':
    case 'agentsam_github_delete':{
      const target=branch(),path=filePath();
      const current=await requestProvider(fetchImpl,token,path+queryParams({ref:target}));
      if(!current.ok&&current.status!==404)throw ghError(current.code);
      const existing=current.ok?current.data:null;
      if(existing&&existing.type!=='file')throw ghError('github_not_regular_file');
      if(args.sha&&args.sha!==existing?.sha)throw ghError('version_conflict');
      if(key==='agentsam_github_delete'){
        if(!existing?.sha)throw ghError('github_resource_not_found');
        result=await call(path,'DELETE',{sha:existing.sha,branch:target,message:required(args.message,'commit_message',500)});break;
      }
      let content=args.content;
      if(key==='agentsam_github_patch'){
        if(!existing||existing.encoding!=='base64')throw ghError('github_file_not_text');
        const original=decodeText(existing.content||'');
        const find=required(args.find,'patch_find',MAX_BYTES);
        if(typeof args.replace!=='string')throw ghError('github_patch_replace_invalid');
        const pieces=original.split(find);
        if(pieces.length<2||(pieces.length!==2&&args.replace_all!==true))throw ghError('github_patch_match_not_unique');
        content=pieces.join(args.replace);
      }else{
        const op=args.operation||'upsert';
        if(!['create','update','upsert'].includes(op)||(op==='create'&&existing)||(op==='update'&&!existing))throw ghError('github_write_operation_conflict');
      }
      if(typeof content!=='string')throw ghError('github_content_invalid');
      result=await call(path,'PUT',{branch:target,message:required(args.message||(key==='agentsam_github_patch'?'patch: '+args.path:''),'commit_message',500),
        content:encodeText(content),...(existing?.sha?{sha:existing.sha}:{})});break;}
    case 'agentsam_github_commit_tree':{
      const target=branch(),files=args.files;
      if(!Array.isArray(files)||!files.length||files.length>50||new Set(files.map(f=>f.path)).size!==files.length||
        files.some(f=>!safePath(f.path)||typeof f.content!=='string'||new TextEncoder().encode(f.content).length>MAX_BYTES))throw ghError('github_commit_files_invalid');
      const parent=(await call(base+'/git/ref/heads/'+toPath(target)))?.object?.sha;
      if(!/^[a-f0-9]{40}$/i.test(parent||''))throw ghError('github_base_sha_invalid');
      const tree=(await call(base+'/git/commits/'+parent))?.tree?.sha;
      if(!/^[a-f0-9]{40}$/i.test(tree||''))throw ghError('github_tree_sha_invalid');
      const previous=await call(base+'/git/trees/'+tree+'?recursive=1');
      if(!Array.isArray(previous?.tree)||previous.truncated)throw ghError('github_commit_base_tree_incomplete');
      if(files.reduce((n,f)=>n+new TextEncoder().encode(f.content).length,0)>2*MAX_BYTES)throw ghError('github_commit_content_too_large');
      const modes=new Map(previous.tree.map(f=>[f.path,f.mode]));
      if(files.some(f=>modes.has(f.path)&&!['100644','100755'].includes(modes.get(f.path))))throw ghError('github_commit_non_regular_file');
      const next=await call(base+'/git/trees','POST',{base_tree:tree,tree:files.map(f=>({path:f.path,mode:modes.get(f.path)||'100644',type:'blob',content:f.content}))});
      if(!/^[a-f0-9]{40}$/i.test(next?.sha||''))throw ghError('github_tree_sha_invalid');
      const commit=await call(base+'/git/commits','POST',{message:required(args.message,'commit_message',500),tree:next.sha,parents:[parent]});
      if(!/^[a-f0-9]{40}$/i.test(commit?.sha||''))throw ghError('github_commit_sha_invalid');
      await call(base+'/git/refs/heads/'+toPath(target),'PATCH',{sha:commit.sha,force:false});
      return {ok:true,commit_sha:commit.sha,branch:target};}
    default:throw ghError('github_registered_handler_unavailable');
  }
  return {ok:true,result};
}
