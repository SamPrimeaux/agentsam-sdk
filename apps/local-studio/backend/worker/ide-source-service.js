/**
 * Authorized remote IDE source browse/read adapters.
 *
 * OAuth/token material stays on the Worker. No backend-key or workspace-root
 * parameters are accepted from clients. Multi-account selection is explicit.
 * Provider remote files are READ-ONLY until an atomic conditional-write contract
 * is validated for that provider; never call an unchecked PUT from Monaco.
 */
import { resolveConnectorAccess, connectorStatus } from './connector-oauth.js';
import { handleGithubIdeSourceRequest, isGithubIdeSourceRequest } from './github-ide-service.js';
import { CloudflareApiClient } from '@inneranimalmedia/agentsam-connector-cloudflare/api-client';
import { listCloudflareR2Buckets, listCloudflareR2Objects } from '@inneranimalmedia/agentsam-connector-cloudflare/families/media';
import {
  listCloudflareConnectionRecords,
  resolveCloudflareCredential,
} from '@inneranimalmedia/agentsam-connector-cloudflare/credential';

const CF_API = 'https://api.cloudflare.com/client/v4';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_PREVIEW_BYTES = 512 * 1024 * 1024;
const DRIVE_WRITE_SCOPE = ['https://www.googleapis.com/auth/drive.file','https://www.googleapis.com/auth/drive'];
const DRIVE_SCOPE = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.readonly',
];

function json(payload, status=200) {
  return Response.json(payload, { status, headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}
function error(code, status=400) { return json({ok:false,error:code},status); }
const sanitize = v => String(v || '').trim();
const accountOk = v => /^[a-f0-9]{32}$/i.test(sanitize(v));
const driveIdOk = v => /^[A-Za-z0-9_-]{1,180}$/.test(sanitize(v));
const bucketOk = v => /^[A-Za-z0-9][A-Za-z0-9._-]{2,62}$/.test(sanitize(v));
const sourcePathOk = v => typeof v === 'string' && !v.includes('\0') && v.length < 1024 && !v.startsWith('/') && !v.split('/').some(part => part === '..');
function textType(mime, name='') {
  const type = sanitize(mime).toLowerCase().split(';')[0];
  return /^(text\/|application\/(json|javascript|xml|x-yaml|yaml)|image\/svg\+xml)/.test(type)
    || /\.(css|html?|jsx?|tsx?|json|md|mdx|txt|py|go|rs|sql|yaml|yml|toml|svg|sh|xml|conf)$/i.test(name);
}
function safeId(v) { return driveIdOk(v) ? v : null; }
function encodeObjectKey(key) {
  // Cloudflare's object REST endpoint requires literal "/" in keys.
  return key.split('/').map(encodeURIComponent).join('/');
}
async function boundedText(response) {
  if (Number(response.headers.get('content-length') || 0) > MAX_TEXT_BYTES) throw Error('file_too_large');
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks=[]; let length=0;
  try {
    while(true) {
      const {value,done}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>MAX_TEXT_BYTES) { await reader.cancel(); throw Error('file_too_large'); }
      chunks.push(value);
    }
    const all=new Uint8Array(length);let offset=0;
    for(const chunk of chunks) {all.set(chunk,offset);offset+=chunk.byteLength;}
    // Reject malformed UTF-8 instead of corrupting a binary artifact.
    return new TextDecoder('utf-8',{fatal:true}).decode(all);
  } finally {reader.releaseLock();}
}

export function isIdeSourceRequest(path) {
  return isGithubIdeSourceRequest(path) || /^\/api\/work\/ide\/(sources|drive\/(files|file)|r2\/(buckets|objects|file)|containers\/applications)$/.test(path);
}

async function googleAccess(env, owner, account, fetchImpl) {
  if (!account || !account.includes('@') || account.length>320) return {error:'drive_account_selection_required',status:400};
  const auth=await resolveConnectorAccess(env,owner,'google_drive',account,{anyOfScopes:DRIVE_SCOPE,fetchImpl});
  if(!auth.ok) return {error:auth.code,status:auth.code==='oauth_insufficient_scope'?403:401};
  return {token:auth.accessToken,writable:DRIVE_WRITE_SCOPE.some(scope=>auth.grantedScopes?.includes(scope))};
}

async function cfAccess(env, owner, account, required, fetchImpl) {
  if(!accountOk(account))return {error:'cloudflare_account_selection_required',status:400};
  const credential=await resolveCloudflareCredential({
    env,ownerId:owner,authMode:'oauth',explicitAccountId:account,fetchImpl
  });
  if(credential.status!=='ready' || !credential.bearerToken || credential.accountId!==account)
    return {error:credential.error||'cloudflare_oauth_required',status:401};
  const granted = credential.grantedScopes || [];
  if (!required.some(scope=>granted.includes(scope))) return {error:'cloudflare_permission_missing',status:403};
  return {token:credential.bearerToken,grantedScopes:granted};
}
function cloudflareR2Client(cf, account, fetchImpl) {
  return new CloudflareApiClient({
    apiToken: cf.token,
    accountId: account,
    authSource: 'oauth',
    grantedScopes: cf.grantedScopes,
    capabilityId: 'cloudflare.r2',
    fetchImpl,
    env: {},
  });
}

async function providerJson(fetchImpl,url,token,extraHeaders={}) {
  const response=await fetchImpl(url,{headers:{authorization:'Bearer '+token,accept:'application/json',...extraHeaders}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok || data.error || data.success===false) {
    // Do not expose upstream provider response bodies or credential-bearing URLs.
    return {error:response.status===401?'provider_reconnect_required':response.status===403?'provider_permission_denied':'provider_request_failed',
      status:response.status>=400&&response.status<500?response.status:502};
  }
  return {data};
}

/**
 * Legacy AgentSamFilesystem partitionR2Listing semantics: flattening a provider
 * response must not turn nested keys into root files. R2 APIs sometimes return
 * flat keys even when delimiter prefixes are missing.
 */
export function normalizeR2Listing(page, currentPrefix='') {
  const objects=Array.isArray(page.objects) ? page.objects : Array.isArray(page.result) ? page.result : [];
  const prefixes=Array.isArray(page.prefixes) ? page.prefixes
    : Array.isArray(page.result_info?.delimited) ? page.result_info.delimited : [];
  const prefix=currentPrefix ? currentPrefix.replace(/\/+$/, '')+'/' : '';
  const folders=new Set();
  const files=[];
  for(const candidate of prefixes) {
    if(typeof candidate!=='string'||!sourcePathOk(candidate)||!candidate.startsWith(prefix))continue;
    const rest=candidate.slice(prefix.length);
    if(!rest)continue;
    const slash=rest.indexOf('/');
    folders.add(prefix+(slash>=0?rest.slice(0,slash+1):rest+'/'));
  }
  for(const item of objects) {
    if(!sourcePathOk(item?.key)||!item.key.startsWith(prefix))continue;
    const rest=item.key.slice(prefix.length);
    if(!rest)continue;
    const slash=rest.indexOf('/');
    if(slash>=0){folders.add(prefix+rest.slice(0,slash+1));continue;}
    files.push({id:item.key,name:rest,kind:'file',path:item.key,size:Number(item.size||0),
      version:item.etag||null,mimeType:item.http_metadata?.contentType||null});
  }
  return {
    entries:[
      ...[...folders].sort().map(p=>({id:p,name:p.replace(/\/$/,'').split('/').at(-1),kind:'folder',path:p})),
      ...files.sort((a,b)=>a.name.localeCompare(b.name)),
    ],
    cursor:page.cursor||page.result_info?.cursor||null,
    truncated:Boolean(page.truncated ?? page.result_info?.is_truncated),
  };
}

export async function handleIdeSourceRequest(request, env, owner, opts={}) {
  if(!owner) return error('unauthorized',401);
  const url=new URL(request.url);
  if(!isIdeSourceRequest(url.pathname)) return error('not_found',404);
  if(isGithubIdeSourceRequest(url.pathname))return handleGithubIdeSourceRequest(request,env,owner,opts);
  if(request.method!=='GET'&&!(request.method==='PUT'&&url.pathname==='/api/work/ide/drive/file')) return error('method_not_allowed',405);
  const f=opts.fetchImpl||fetch;
  const sp=url.searchParams;
  const account=sanitize(sp.get('account'));
  try {
    if(url.pathname.endsWith('/sources')) {
      const [drive,github,cf,registered]=await Promise.all([
        connectorStatus(env,owner,'google_drive'),
        connectorStatus(env,owner,'github'),
        listCloudflareConnectionRecords(env,owner),
        env.DB.prepare("SELECT id,plugin_key,provider_key,auth_type FROM agentsam_plugins " +
          "WHERE plugin_kind='oauth' AND provider_key IN ('google_drive','github','cloudflare')").all()
          .then(value=>value.results||[],()=>[]),
      ]);
      // Plugin IDs originate in the shared registry; neither Monaco nor Files
      // invents connection destinations or embeds provider-specific OAuth URLs.
      const pick=provider=>registered.find(row=>{
        if(row.provider_key!==provider)return false;
        if(provider!=='cloudflare')return true;
        return row.plugin_key==='cloudflare' && row.auth_type==='oauth';
      })?.id||null;
      return json({ok:true,googleDrive:drive.map(x=>({account:x.accountIdentifier,label:x.accountLabel})),
        github:github.map(x=>({account:x.accountIdentifier,label:x.accountLabel})),
        cloudflare:cf.filter(x=>x.status==='connected'&&accountOk(x.cloudflareAccountId))
          .map(x=>({account:x.cloudflareAccountId,label:x.accountLabel,scopes:x.scopes})),
        connectionPlugins:{
          googleDrive:pick('google_drive'),
          github:pick('github'),
          cloudflare:pick('cloudflare'),
        }});
    }
    if(url.pathname.includes('/drive/')) {
      const auth=await googleAccess(env,owner,account,f);
      if(auth.error)return error(auth.error,auth.status);
      if(url.pathname.endsWith('/files')) {
        const folder=sanitize(sp.get('folder')||'root');
        if(folder!=='root'&&!safeId(folder))return error('drive_folder_invalid');
        const page=sp.get('page')||'';
        if(page&&(!/^[A-Za-z0-9_./=+\-]{1,1024}$/.test(page)))return error('drive_page_invalid');
        const query=new URL(DRIVE_API+'/files');
        query.searchParams.set('q', "'"+folder+"' in parents and trashed = false");
        query.searchParams.set('fields','nextPageToken,files(id,name,mimeType,size,version,modifiedTime,capabilities(canEdit,canDownload))');
        query.searchParams.set('pageSize','100');
        query.searchParams.set('orderBy','folder,name');
        if(page)query.searchParams.set('pageToken',page);
        const response=await providerJson(f,query,auth.token);
        if(response.error)return error(response.error,response.status);
        const files=Array.isArray(response.data.files)?response.data.files:[];
        return json({ok:true,entries:files.map(x=>({
          id:x.id,name:x.name,kind:x.mimeType==='application/vnd.google-apps.folder'?'folder':'file',
          mimeType:x.mimeType,size:Number(x.size||0),version:x.version?String(x.version):null,
          readonly:x.mimeType?.startsWith('application/vnd.google-apps.') || x.capabilities?.canEdit!==true || !auth.writable,canDownload:x.capabilities?.canDownload!==false,
        })),nextPageToken:response.data.nextPageToken||null});
      }
      const id=safeId(sp.get('id'));
      if(!id)return error('drive_file_invalid');
      const metadataUrl=new URL(DRIVE_API+'/files/'+encodeURIComponent(id));
      metadataUrl.searchParams.set('fields','id,name,mimeType,size,version,capabilities(canDownload,canEdit)');
      const info=await providerJson(f,metadataUrl,auth.token);
      if(info.error)return error(info.error,info.status);
      const meta=info.data;
      if(meta.capabilities?.canDownload===false)return error('drive_download_not_permitted',403);
      const previewRequested=sp.get('preview')==='1';
      const isNative=String(meta.mimeType).startsWith('application/vnd.google-apps.');
      if(request.method==='GET'&&sp.get('metadata')==='1') {
        const readonly=isNative||meta.capabilities?.canEdit!==true||!auth.writable||!meta.version;
        return json({ok:true,file:{id:meta.id||id,name:meta.name,mimeType:meta.mimeType,
          size:Number(meta.size||0),version:meta.version?String(meta.version):null,readonly}});
      }
      if(isNative && !['application/vnd.google-apps.document'].includes(meta.mimeType))
        return error('drive_native_format_requires_specialized_editor',415);
      if(!previewRequested){
        if(!textType(meta.mimeType,meta.name) && !isNative)return error('binary_file_not_editable',415);
        if(Number(meta.size||0)>MAX_TEXT_BYTES)return error('file_too_large',413);
      }else if(Number(meta.size||0)>MAX_PREVIEW_BYTES)return error('file_too_large',413);
      if(request.method==='PUT') {
        if(!auth.writable || meta.capabilities?.canEdit!==true)return error('drive_write_not_permitted',403);
        if(isNative)return error('drive_native_document_requires_docs_editor',415);
        let body;
        try{body=await request.json();}catch{return error('invalid_json');}
        if(body?.id!==id || typeof body?.content!=='string' || !body.expectedVersion || !/^[0-9]+$/.test(String(body.expectedVersion)))
          return error('drive_version_required');
        if(String(meta.version)!==String(body.expectedVersion))return error('version_conflict',409);
        const encoded=new TextEncoder().encode(body.content);
        if(encoded.byteLength>MAX_TEXT_BYTES)return error('file_too_large',413);
        // Drive v3 doesn't document an atomic compare-and-swap on media updates.
        // Save is explicit/manual in the IDE; reject a known stale version first.
        const upload=await f('https://www.googleapis.com/upload/drive/v3/files/'+encodeURIComponent(id)+'?uploadType=media&fields=id,name,mimeType,version',{
          method:'PATCH',headers:{authorization:'Bearer '+auth.token,accept:'application/json',
            'content-type':meta.mimeType||'text/plain; charset=utf-8'},body:encoded,
        });
        if(!upload.ok)return error(upload.status===403?'drive_write_not_permitted':upload.status===409?'version_conflict':'drive_write_failed',
          upload.status===403?403:upload.status===409?409:502);
        const updated=await upload.json().catch(()=>({}));
        if(!updated.version||String(updated.version)===String(meta.version))return error('drive_version_unverified',502);
        return json({ok:true,file:{id,name:meta.name,mimeType:meta.mimeType,content:body.content,version:String(updated.version),readonly:false}});
      }
      const contentUrl=isNative
        ? DRIVE_API+'/files/'+encodeURIComponent(id)+'/export?mimeType='+encodeURIComponent(previewRequested?'application/pdf':'text/plain')
        : DRIVE_API+'/files/'+encodeURIComponent(id)+'?alt=media';
      const response=await f(contentUrl,{headers:{authorization:'Bearer '+auth.token,accept:previewRequested?'*/*':'text/plain'}});
      if(!response.ok)return error(response.status===403?'drive_download_not_permitted':'drive_download_failed',response.status===403?403:502);
      if(previewRequested){
        const mime=response.headers.get('content-type')||meta.mimeType||'application/octet-stream';
        const length=response.headers.get('content-length')||'';
        if(Number(length)>MAX_PREVIEW_BYTES)return error('file_too_large',413);
        const headers=new Headers({'content-type':mime,'cache-control':'private, no-store',
          'content-disposition':'inline','x-content-type-options':'nosniff'});
        if(length)headers.set('content-length',length);
        if(meta.version)headers.set('x-file-version',String(meta.version));
        return new Response(response.body,{status:200,headers});
      }
      const content=await boundedText(response);
      return json({ok:true,file:{id,name:meta.name,content,mimeType:meta.mimeType,
        version:String(meta.version||'unversioned'),readonly:isNative||meta.capabilities?.canEdit!==true||!auth.writable||!meta.version,
        note:isNative?'Google Docs export (read-only text projection)':'Plain-text Drive file; manual save performs a preflight version check (not atomic)'}});
    }
    const cf=await cfAccess(env,owner,account,
      url.pathname.includes('/containers')?['containers.read']:['workers-r2.read','workers-r2-bucket-item.read'],f);
    if(cf.error)return error(cf.error,cf.status);
    const base=CF_API+'/accounts/'+account;
    if(url.pathname.endsWith('/containers/applications')) {
      const response=await providerJson(f,base+'/containers/applications',cf.token);
      if(response.error)return error(response.error,response.status);
      const apps=Array.isArray(response.data.result)?response.data.result:[];
      return json({ok:true,applications:apps.map(app=>({id:app.id,name:app.name,instances:app.instances||null})),
        filesystemAvailable:false,note:'Container management permissions do not grant a file mount. Connect a scoped container filesystem runtime.'});
    }
    if(url.pathname.endsWith('/r2/buckets')) {
      try {
        const page = await listCloudflareR2Buckets(cloudflareR2Client(cf, account, f), {
          perPage: 50,
          cursor: sp.get('cursor')?.slice(0, 1024),
        });
        return json({ok:true,buckets:page.buckets.map(b=>({name:b.name,jurisdiction:b.jurisdiction||'default'})),
          cursor:page.cursor||null,truncated:Boolean(page.truncated)});
      } catch (providerError) {
        const status = Number(providerError?.httpStatus || 0);
        return error(providerError?.code || 'provider_request_failed', status >= 400 && status < 500 ? status : 502);
      }
    }
    const bucket=sanitize(sp.get('bucket'));
    const jurisdiction=sanitize(sp.get('jurisdiction')||'default');
    if(!['default','us','eu','fedramp','fedramp-high'].includes(jurisdiction))return error('r2_jurisdiction_invalid');
    if(!bucketOk(bucket))return error('r2_bucket_invalid');
    const bucketBase=base+'/r2/buckets/'+encodeURIComponent(bucket)+'/objects';
    if(url.pathname.endsWith('/r2/objects')) {
      const prefix=sp.get('prefix')||'';
      if(prefix&&!sourcePathOk(prefix))return error('r2_prefix_invalid');
      const api = cloudflareR2Client(cf, account, f);
      let page;
      try {
        page = await listCloudflareR2Objects(api, bucket, {
          prefix,
          delimiter: '/',
          jurisdiction,
          perPage: 100,
          cursor: sp.get('cursor') ? sp.get('cursor').slice(0, 1024) : undefined,
        });
      } catch (providerError) {
        const status = Number(providerError?.httpStatus || 0);
        return error(providerError?.code || 'provider_request_failed', status >= 400 && status < 500 ? status : 502);
      }
      return json({ok:true,...normalizeR2Listing(page,prefix)});
    }

    const key=sp.get('key')||'';
    if(!key||!sourcePathOk(key))return error('r2_key_invalid');
    const response=await f(bucketBase+'/'+encodeObjectKey(key),{
      headers:{authorization:'Bearer '+cf.token,...(jurisdiction==='default'?{}:{'cf-r2-jurisdiction':jurisdiction})},
    });
    if(!response.ok)return error(response.status===404?'r2_object_not_found':'r2_read_failed',response.status===404?404:502);
    const mime=response.headers.get('content-type')||'application/octet-stream';
    const previewRequested=sp.get('preview')==='1';
    const version=String(response.headers.get('etag')||'').replace(/^"|"$/g,'');
    if(previewRequested){
      const length=response.headers.get('content-length')||'';
      if(Number(length)>MAX_PREVIEW_BYTES)return error('file_too_large',413);
      const headers=new Headers({'content-type':mime,'cache-control':'private, no-store',
        'content-disposition':'inline','x-content-type-options':'nosniff'});
      if(length)headers.set('content-length',length);
      if(version)headers.set('x-file-version',version);
      return new Response(response.body,{status:200,headers});
    }
    if(!textType(mime,key))return error('binary_file_not_editable',415);
    const content=await boundedText(response);
    if(!version)return error('r2_version_unavailable',409);
    return json({ok:true,file:{id:key,name:key.split('/').at(-1),content,mimeType:mime,
      version,readonly:true,note:'Cloudflare OAuth R2 text object; editing is read-only until conditional writes are proven.'}});
  } catch (e) {
    return error(['file_too_large','r2_version_unavailable'].includes(e?.message)?e.message:'ide_provider_unavailable',
      e?.message==='file_too_large'?413:502);
  }
}
