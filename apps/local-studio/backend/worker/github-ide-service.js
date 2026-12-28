/**
 * GitHub IDE files use the account-owned GitHub App installation first, with
 * the existing OAuth grant as a fallback. Tokens remain server-side and every
 * operation is scoped to an explicitly selected account, repository and path.
 */
import { resolveGithubConnectorAccess } from './connector-oauth.js';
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
    method,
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
        canPush:Boolean(repo.permissions?.push || repo.permissions?.admin),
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
