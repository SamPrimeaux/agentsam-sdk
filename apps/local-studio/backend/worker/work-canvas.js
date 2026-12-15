import { ifMatches } from './http-preconditions.js';
import { renderCanvasThumbnailSvg } from './work-canvas-thumbnail.js';
/**
 * Independent, private Canvas documents. Storage authority: agentsam_artifacts
 * plus immutable ARTIFACTS objects. Generation authority: existing executions
 * and execution_steps. Caller supplies a verified auth_users.id, never a site.
 */
const BASE = /^\/api\/work\/canvases(?:\/(canvas_[a-z0-9-]{12,80})(?:\/(directions|events|history|restore|runs)(?:\/(run_[a-z0-9-]{12,80})(?:\/(execute|cancel|retry))?)?)?)?$/;
const KIND = 'design-canvas';
const CREATIVE_SCHEMA = 'agentsam.creative-workspace.v1';
const EXECUTION = 'canvas-generation';
const MAX_BYTES = 2_000_000;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const SLUG = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;
const PROFILE_KEY = /^[a-z][a-z0-9_.-]{0,95}$/i;
const RUN_ID = /^run_[a-z0-9-]{12,80}$/;
const TYPES = new Set(['frame', 'text', 'button', 'image', 'input', 'link', 'html']);
const STYLE = new Set(['color','background','backgroundColor','fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','textAlign','textDecoration','border','borderColor','borderWidth','borderStyle','borderRadius','boxShadow','opacity','padding','paddingTop','paddingRight','paddingBottom','paddingLeft','display','alignItems','justifyContent','flexDirection','gap','overflow','objectFit','whiteSpace']);
const clean = v => typeof v === 'string' ? v.trim() : '';
const obj = v => v && typeof v === 'object' && !Array.isArray(v);
const meta = row => { try { const v=JSON.parse(row.metadata_json || '{}'); return obj(v)?v:{}; } catch { return {}; } };
const number = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 100000;
const encode = v => new TextEncoder().encode(JSON.stringify(v));
const sha = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
const respond = (body,status=200,headers={}) => Response.json(body,{status,headers:{'cache-control':'private, no-store',...headers}});
const now = () => Math.floor(Date.now()/1000);
const rowQuery = "SELECT * FROM agentsam_artifacts WHERE id=? AND account_id=? AND artifact_type='design-canvas' AND archived_at IS NULL";
const runQuery = "SELECT * FROM agentsam_executions WHERE id=? AND account_id=? AND execution_key=? AND execution_type='canvas-generation'";
export class CanvasError extends Error { constructor(code,status=400){super(code);this.status=status;} }
export const isCanvasRequest = path => BASE.test(path);
export const blankCanvasDocument = () => ({version:1,name:'Untitled Canvas',host:'design',brief:'',artboards:[],tokens:{},components:[],assets:[],dataRequirements:[],provenance:{}});
export const canvasSummary = row => ({
 id:row.id,name:row.name,revision:Number(meta(row).revision)||1,contentHash:row.content_hash,
 updatedAt:new Date(Number(row.updated_at)*1000).toISOString(),artboardCount:meta(row).artboardCount||0,
 creativeSchema:meta(row).creativeSchema||null,creativeType:meta(row).creativeType||null,
 archived:!!row.archived_at
});
const runSummary = row => row ? {id:row.id,status:row.status,canvasId:row.execution_key,...meta(row),startedAt:new Date(row.started_at_unix*1000).toISOString(),completedAt:row.completed_at_unix?new Date(row.completed_at_unix*1000).toISOString():null} : null;

function safeUrl(v){return typeof v==='string' && v.length<=8192 && (/^https:\/\//i.test(v)||/^\/(?!\/)/.test(v)||/^#[A-Za-z0-9_-]+$/.test(v));}
function validStyle(style){
 if(!obj(style)||Object.keys(style).length>60)return false;
 return Object.entries(style).every(([k,v])=>STYLE.has(k)&&(typeof v==='number'?Number.isFinite(v):typeof v==='string'&&v.length<500&&!/url\s*\(|expression\s*\(|@import|javascript:/i.test(v)));
}
function validCreativeId(value, ids) {
 if(typeof value!=='string'||!ID.test(value)||ids.has(value))return false;
 ids.add(value);return true;
}
function validPageData(data){
 if(!obj(data)||!clean(data.title)||data.title.length>160||!Array.isArray(data.blocks)||data.blocks.length>1000)return false;
 if(data.subtitle!==undefined&&(typeof data.subtitle!=='string'||data.subtitle.length>2000))return false;
 const ids=new Set();
 for(const block of data.blocks){
  if(!obj(block)||!validCreativeId(block.id,ids))return false;
  if(block.type==='heading'||block.type==='paragraph') { if(typeof block.text!=='string'||block.text.length>50000)return false; }
  else if(block.type==='task_list'){
   if(typeof block.title!=='string'||block.title.length>200||!Array.isArray(block.items)||block.items.length>1000)return false;
   for(const item of block.items)if(!obj(item)||!validCreativeId(item.id,ids)||typeof item.text!=='string'||item.text.length>2000||typeof item.checked!=='boolean')return false;
  } else if(block.type==='bullet_list'){
   if(block.title!==undefined&&(typeof block.title!=='string'||block.title.length>200))return false;
   if(!Array.isArray(block.items)||block.items.length>1000||!block.items.every(item=>typeof item==='string'&&item.length<=5000))return false;
  } else if(block.type==='callout'){
   if(!['info','success','warning'].includes(block.tone)||typeof block.text!=='string'||block.text.length>12000)return false;
  } else if(block.type!=='divider')return false;
 }
 return true;
}
function validTextDocument(data){
 if(!obj(data)||!clean(data.title)||data.title.length>160||typeof data.subtitle!=='string'||data.subtitle.length>2000||!Array.isArray(data.blocks)||data.blocks.length>1000)return false;
 const ids=new Set();
 for(const block of data.blocks){
  if(!obj(block)||!validCreativeId(block.id,ids))return false;
  if(block.type==='heading'||block.type==='paragraph'){if(typeof block.text!=='string'||block.text.length>50000)return false;}
  else if(block.type==='bullet_list'){if(!Array.isArray(block.items)||block.items.length>1000||!block.items.every(item=>typeof item==='string'&&item.length<=5000))return false;}
  else if(block.type==='callout'){if(!['info','success','warning'].includes(block.tone)||typeof block.text!=='string'||block.text.length>12000)return false;}
  else if(block.type!=='divider')return false;
 }
 return true;
}
function validDocumentProfile(profile){
 if(!obj(profile)||!PROFILE_KEY.test(profile.key||'')||!clean(profile.label)||profile.label.length>160||
    !SLUG.test(profile.collection||'')||!clean(profile.collection_title)||profile.collection_title.length>160||
    !clean(profile.stage)||profile.stage.length>80||!clean(profile.stage_label)||profile.stage_label.length>160||
    !Number.isInteger(profile.sequence)||profile.sequence<1||profile.sequence>1000||
    !clean(profile.purpose)||profile.purpose.length>1200||!clean(profile.core_question)||profile.core_question.length>500||
    !Array.isArray(profile.dependencies)||profile.dependencies.length>24||
    !Array.isArray(profile.required_inputs)||profile.required_inputs.length>40||
    !profile.required_inputs.every(item=>typeof item==='string'&&item.trim()&&item.length<=240)||
    !Array.isArray(profile.outputs)||profile.outputs.length>40||
    !profile.outputs.every(item=>typeof item==='string'&&item.trim()&&item.length<=240)||
    typeof profile.approval_required!=='boolean'||!['required','optional','not_required'].includes(profile.research_policy)||
    !clean(profile.evidence_policy)||profile.evidence_policy.length>2400)return false;
 return profile.dependencies.every(item=>obj(item)&&PROFILE_KEY.test(item.key||'')&&clean(item.title)&&item.title.length<=160&&typeof item.required==='boolean');
}
function validTemplateRef(ref){
 if(!obj(ref)||!ID.test(ref.id||'')||!Number.isInteger(ref.version)||ref.version<1||ref.version>1000||
    ref.resourceKind!=='document_template')return false;
 if(ref.packSlug!==undefined&&ref.packSlug!==null&&!SLUG.test(ref.packSlug))return false;
 if(ref.packTitle!==undefined&&ref.packTitle!==null&&(typeof ref.packTitle!=='string'||ref.packTitle.length>160))return false;
 return ref.documentProfile===undefined||validDocumentProfile(ref.documentProfile);
}
function validSpreadsheetDocument(data){
 if(!obj(data)||!Array.isArray(data.sheets)||data.sheets.length<1||data.sheets.length>20||typeof data.activeSheetId!=='string')return false;
 const ids=new Set();let totalCells=0,active=false;
 for(const sheet of data.sheets){
  if(!obj(sheet)||!validCreativeId(sheet.id,ids)||!clean(sheet.name)||sheet.name.length>120||!Array.isArray(sheet.columns)||sheet.columns.length<1||sheet.columns.length>100||!Array.isArray(sheet.rows)||sheet.rows.length>10000)return false;
  if(sheet.id===data.activeSheetId)active=true;
  const columns=new Set();
  for(const column of sheet.columns){
   if(!obj(column)||!validCreativeId(column.id,ids)||!clean(column.label)||column.label.length>120)return false;
   if(column.width!==undefined&&(!number(column.width)||column.width<40||column.width>1000))return false;
   if(column.type!==undefined&&!['text','number','date','status','priority'].includes(column.type))return false;
   columns.add(column.id);
  }
  for(const row of sheet.rows){
   if(!obj(row)||!validCreativeId(row.id,ids)||!obj(row.cells)||Object.keys(row.cells).length>100)return false;
   if(row.cellStyles!==undefined){
    if(!obj(row.cellStyles)||Object.keys(row.cellStyles).length>100)return false;
    for(const [key,style] of Object.entries(row.cellStyles)){
     if(!columns.has(key)||!obj(style)||Object.keys(style).some(k=>!['bold','italic','underline','strike','align','fill','color','border'].includes(k)))return false;
     for(const k of ['bold','italic','underline','strike','border'])if(style[k]!==undefined&&typeof style[k]!=='boolean')return false;
     if(style.align!==undefined&&!['left','center','right'].includes(style.align))return false;
     for(const k of ['fill','color'])if(style[k]!==undefined&&(typeof style[k]!=='string'||!/^#[0-9a-f]{6}$/i.test(style[k])))return false;
    }
   }
   for(const [key,value] of Object.entries(row.cells)){
    if(!columns.has(key)||typeof value!=='string'||value.length>20000)return false;
    if(++totalCells>500000)return false;
   }
  }
 }
 return active;
}
export function validateCanvasDocument(doc){
 if(!obj(doc)||doc.version!==1||!clean(doc.name)||doc.name.length>160||!clean(doc.host)||doc.host.length>80||typeof doc.brief!=='string'||doc.brief.length>12000||!Array.isArray(doc.artboards)||doc.artboards.length>64)return false;
 if(!obj(doc.tokens)||!Array.isArray(doc.components)||doc.components.length>256||!Array.isArray(doc.assets)||doc.assets.length>1000||!Array.isArray(doc.dataRequirements)||doc.dataRequirements.length>200||!obj(doc.provenance))return false;
 if(doc.creativeWorkspace!==undefined){
  const workspace=doc.creativeWorkspace,artifact=workspace?.artifact;
  if(!obj(workspace)||workspace.schema!==CREATIVE_SCHEMA||!obj(artifact)||
     !ID.test(artifact.id)||!['page','document','spreadsheet','slides','design','code','system','whiteboard'].includes(artifact.type)||
     !clean(artifact.name)||artifact.name.length>160||typeof artifact.createdAt!=='string'||
     typeof artifact.updatedAt!=='string'||!obj(artifact.data))return false;
  if(artifact.templateRef!==undefined&&(!['document'].includes(artifact.type)||!validTemplateRef(artifact.templateRef)))return false;
  if(artifact.type==='page'&&!validPageData(artifact.data))return false;
  if(artifact.type==='document'&&!validTextDocument(artifact.data))return false;
  if(artifact.type==='spreadsheet'&&!validSpreadsheetDocument(artifact.data))return false;
  if(artifact.type==='slides'&&(!Array.isArray(artifact.data.slides)||artifact.data.slides.length>256))return false;
  if((artifact.type==='design'||artifact.type==='whiteboard')&&(!Array.isArray(artifact.data.artboards)||artifact.data.artboards.length>256))return false;
  if(artifact.type==='system'&&(!Array.isArray(artifact.data.colors)||!Array.isArray(artifact.data.typography)))return false;
  if(artifact.type==='code'&&(!Array.isArray(artifact.data.files)||artifact.data.files.length>256))return false;
 }
 const ids=new Set();let count=0;
 function nodes(items,depth=0){
  if(!Array.isArray(items)||depth>20)return false;
  for(const n of items){
   if(++count>5000||!obj(n)||!ID.test(n.id)||ids.has(n.id)||!TYPES.has(n.type)||!clean(n.name)||n.name.length>160||![n.x,n.y,n.width,n.height].every(number)||n.width<0||n.height<0)return false;
   ids.add(n.id);
   if(n.style!==undefined&&!validStyle(n.style))return false;
   if(n.text!==undefined&&(typeof n.text!=='string'||n.text.length>50000))return false;
   // HTML remains an explicitly sandboxed Canvas object. Never silently convert it into CMS markup.
   if(n.sourceHtml!==undefined&&(n.type!=='html'||typeof n.sourceHtml!=='string'||n.sourceHtml.length>200000||!n.sourceHtml.trim()))return false;
   if(n.type==='html'&&!n.sourceHtml)return false;
   if(n.sourceBase!==undefined&&(n.type!=='html'||typeof n.sourceBase!=='string'||!/^\/design-canvas\/sources\/[a-z0-9-]+\/$/.test(n.sourceBase)))return false;
   if(n.src!==undefined&&!safeUrl(n.src))return false;
   if(n.action!==undefined&&(!obj(n.action)||!['navigate','toggle','submit'].includes(n.action.type)||typeof n.action.target!=='string'||n.action.target.length>2048||(n.action.type==='navigate'&&!safeUrl(n.action.target))))return false;
   if(n.responsive!==undefined){
    if(!obj(n.responsive)||Object.keys(n.responsive).length>12)return false;
    for(const [key,r] of Object.entries(n.responsive)){
     if(!/^\d{2,4}$/.test(key)||!obj(r))return false;
     for(const f of ['x','y','width','height'])if(r[f]!==undefined&&!number(r[f]))return false;
     if(r.style!==undefined&&!validStyle(r.style))return false;
    }
   }
   if(n.children!==undefined&&!nodes(n.children,depth+1))return false;
  }return true;
 }
 for(const board of doc.artboards){
  if(!obj(board)||!ID.test(board.id)||ids.has(board.id)||!clean(board.name)||board.name.length>160||![board.x,board.y,board.width,board.height].every(number)||board.width<1||board.height<1)return false;
  ids.add(board.id);
  if(!nodes(board.nodes))return false;
  if(board.background!==undefined&&(typeof board.background!=='string'||board.background.length>128||/url\s*\(|expression\s*\(/i.test(board.background)))return false;
  if(board.route!==undefined&&(typeof board.route!=='string'||!/^\/(?!\/)/.test(board.route)||board.route.length>500))return false;
 }
 for(const c of doc.components){if(!obj(c)||!ID.test(c.id)||!clean(c.name)||!nodes([c.node]))return false;}
 if(doc.directions!==undefined&&(!Array.isArray(doc.directions)||doc.directions.length!==4||new Set(doc.directions.map(d=>d?.id)).size!==4||!doc.directions.every(d=>obj(d)&&ID.test(d.id)&&clean(d.title)&&clean(d.description)&&clean(d.creativeIntent))))return false;
 return encode(doc).byteLength<=MAX_BYTES;
}
async function body(request){
 if(Number(request.headers.get('content-length')||0)>MAX_BYTES+20000)throw new CanvasError('payload_too_large',413);
 const raw=await request.text();if(raw.length>MAX_BYTES+20000)throw new CanvasError('payload_too_large',413);
 try{const data=JSON.parse(raw||'{}');if(!obj(data))throw new Error();return data;}catch{throw new CanvasError('invalid_json');}
}
function requireDocument(document,id){if(!validateCanvasDocument(document))throw new CanvasError('invalid_document');if(id&&document.creativeWorkspace?.artifact?.id!==undefined&&document.creativeWorkspace.artifact.id!==id)throw new CanvasError('creative_artifact_id_mismatch');}
async function readStored(env,row,canvasId=row.id){
 const asset=await env.ARTIFACTS.get(row.r2_key);
 if(!asset)throw new CanvasError('canvas_asset_missing_or_invalid',424);
 const bytes=await asset.arrayBuffer();
 if(await sha(bytes)!==row.content_hash)throw new CanvasError('canvas_asset_missing_or_invalid',424);
 let document;try{document=JSON.parse(new TextDecoder().decode(bytes));}catch{throw new CanvasError('canvas_asset_missing_or_invalid',424);}
 requireDocument(document,canvasId);return document;
}
export async function readCanvas(env,accountId,id){
 const row=await env.DB.prepare(rowQuery).bind(id,accountId).first();
 if(!row)return null;
 return {canvas:canvasSummary(row),document:await readStored(env,row)};
}
async function putCanvasThumbnail(env,accountId,id,revision,document){
  const svg=renderCanvasThumbnailSvg(document);
  if(!svg)return null;
  const bytes=new TextEncoder().encode(svg);
  // Preview is derived: a thumbnail outage cannot lose the authoritative edit.
  if(bytes.byteLength>250_000)return null;
  const key='canvas/'+encodeURIComponent(accountId)+'/'+id+'/thumb-rev-'+revision+'-'+crypto.randomUUID()+'.svg';
  try{
    await env.ARTIFACTS.put(key,bytes,{httpMetadata:{contentType:'image/svg+xml'}});
    const check=await env.ARTIFACTS.get(key);
    if(!check||await sha(await check.arrayBuffer())!==await sha(bytes))throw new Error('thumbnail_write_unverified');
    return key;
  }catch{
    try { await env.ARTIFACTS.delete?.(key); } catch { /* best-effort derived preview cleanup */ }
    return null;
  }
}
async function putVerified(env,accountId,id,revision,document){
 requireDocument(document);
 const bytes=encode(document),hash=await sha(bytes);
 const key='canvas/'+encodeURIComponent(accountId)+'/'+id+'/rev-'+revision+'-'+crypto.randomUUID()+'.json';
 await env.ARTIFACTS.put(key,bytes,{httpMetadata:{contentType:'application/json'}});
 const check=await env.ARTIFACTS.get(key);
 if(!check||await sha(await check.arrayBuffer())!==hash){await env.ARTIFACTS.delete?.(key);throw new CanvasError('canvas_write_unverified',502);}
 return {key,hash,size:bytes.byteLength};
}
export async function saveCanvas(env,accountId,id,document,expectedHash,activeRun=null){
 const row=await env.DB.prepare(rowQuery).bind(id,accountId).first();
 if(!row)throw new CanvasError('canvas_not_found',404);
 requireDocument(document,id);
 if(!expectedHash||row.content_hash!==expectedHash)throw new CanvasError('revision_conflict',409);
 const prior=meta(row),revision=(Number(prior.revision)||1)+1;
 const asset=await putVerified(env,accountId,id,revision,document);
 const thumbnailKey=await putCanvasThumbnail(env,accountId,id,revision,document);
 const history=[...(Array.isArray(prior.history)?prior.history:[]),{revision:revision-1,r2_key:row.r2_key,content_hash:row.content_hash,name:row.name,updated_at:row.updated_at}].slice(-100);
 try{
  const guard=activeRun?" AND EXISTS (SELECT 1 FROM agentsam_executions WHERE id=? AND account_id=? AND execution_key=? AND status='running' AND json_extract(metadata_json,'$.lease')=? AND json_extract(metadata_json,'$.cancelRequested')=0)":"";
  const values=[document.name,asset.key,asset.size,asset.hash,thumbnailKey,JSON.stringify({...prior,revision,artboardCount:document.artboards.length,history,...(document.creativeWorkspace?{creativeSchema:CREATIVE_SCHEMA,creativeType:document.creativeWorkspace.artifact.type}: {})}),id,accountId,expectedHash];
  if(activeRun)values.push(activeRun.id,accountId,id,activeRun.lease);
  const result=await env.DB.prepare("UPDATE agentsam_artifacts SET name=?,r2_key=?,file_size_bytes=?,content_hash=?,thumbnail_r2_key=?,metadata_json=?,updated_at=unixepoch() WHERE id=? AND account_id=? AND artifact_type='design-canvas' AND archived_at IS NULL AND content_hash=?"+guard).bind(...values).run();
  if(result.meta?.changes!==1){
   if(activeRun){const active=await getRun(env,accountId,id,activeRun.id);if(!active||active.status!=='running'||meta(active).lease!==activeRun.lease)throw new CanvasError('generation_cancelled',409);}
   throw new CanvasError('revision_conflict',409);
  }
 }catch(error){await env.ARTIFACTS.delete?.(asset.key);if(thumbnailKey)await env.ARTIFACTS.delete?.(thumbnailKey);throw error;}
 return {canvas:canvasSummary({...row,name:document.name,content_hash:asset.hash,updated_at:now(),metadata_json:JSON.stringify({...prior,revision,artboardCount:document.artboards.length,history,...(document.creativeWorkspace?{creativeSchema:CREATIVE_SCHEMA,creativeType:document.creativeWorkspace.artifact.type}: {})})}),document};
}
async function createCanvas(env,actorId,accountId,data){
 const id=data.id;if(typeof id!=='string'||!/^canvas_[a-z0-9-]{12,80}$/.test(id))throw new CanvasError('invalid_canvas_id');
 if(!clean(accountId))throw new CanvasError('account_required',403);
 const existing=await env.DB.prepare("SELECT id,account_id,artifact_type,archived_at FROM agentsam_artifacts WHERE id=?").bind(id).first();
 if(existing){
  if(existing.account_id!==accountId||existing.artifact_type!==KIND||existing.archived_at)throw new CanvasError('canvas_id_conflict',409);
  return {...await readCanvas(env,accountId,id),created:false};
 }
 const document=data.document||blankCanvasDocument();requireDocument(document,id);
 const asset=await putVerified(env,accountId,id,1,document);
 const thumbnailKey=await putCanvasThumbnail(env,accountId,id,1,document);
 try{
  const result=await env.DB.prepare("INSERT OR IGNORE INTO agentsam_artifacts (id,user_id,tenant_id,account_id,name,artifact_type,r2_key,source,file_size_bytes,content_hash,r2_bucket,scope,visibility,artifact_status,validation_status,mime_type,thumbnail_r2_key,metadata_json) VALUES (?,?,?,?,?,'design-canvas',?,'canvas.editor',?,?,'artifacts','user','private','draft','asset-verified','application/json',?,?)")
   .bind(id,actorId,accountId,accountId,document.name,asset.key,asset.size,asset.hash,thumbnailKey,JSON.stringify({revision:1,artboardCount:document.artboards.length,history:[],...(document.creativeWorkspace?{creativeSchema:CREATIVE_SCHEMA,creativeType:document.creativeWorkspace.artifact.type}: {})})).run();
  if(result.meta?.changes!==1){await env.ARTIFACTS.delete?.(asset.key);if(thumbnailKey)await env.ARTIFACTS.delete?.(thumbnailKey);const current=await readCanvas(env,accountId,id);if(!current)throw new CanvasError('canvas_id_conflict',409);return {...current,created:false};}
 }catch(error){await env.ARTIFACTS.delete?.(asset.key);if(thumbnailKey)await env.ARTIFACTS.delete?.(thumbnailKey);throw error;}
 return {...await readCanvas(env,accountId,id),created:true};
}
async function requireProject(env,accountId,id){
 if(!id)return null;
 if(typeof id!=='string'||!ID.test(id))throw new CanvasError('invalid_project_id');
 const project=await env.DB.prepare('SELECT id,name,description,project_type FROM projects WHERE id=? AND account_id=?').bind(id,accountId).first();
 if(!project)throw new CanvasError('project_not_found',404);
 return project;
}
async function getRun(env,accountId,id,runId){return env.DB.prepare(runQuery).bind(runId,accountId,id).first();}
async function latestRun(env,accountId,id){
 return env.DB.prepare("SELECT * FROM agentsam_executions WHERE account_id=? AND execution_key=? AND execution_type='canvas-generation' ORDER BY started_at_unix DESC,rowid DESC LIMIT 1").bind(accountId,id).first();
}
async function emitEvent(env,accountId,id,runId,type,payload={},lease=null){
 const eventId='estep_'+crypto.randomUUID();
 const guard=lease?" AND status='running' AND json_extract(metadata_json,'$.lease')=?":"";
 const values=[eventId,runId,id,type,JSON.stringify({type,payload}),accountId,runId,accountId,id];
 if(lease)values.push(lease);
 const inserted=await env.DB.prepare("INSERT INTO agentsam_execution_steps (id,execution_id,node_key,node_type,step_type,status,output_json,account_id,started_at,completed_at) SELECT ?,?,?,'canvas',?,'success',?,?,unixepoch(),unixepoch() WHERE EXISTS (SELECT 1 FROM agentsam_executions WHERE id=? AND account_id=? AND execution_key=?"+guard+")").bind(...values).run();
 if(inserted.meta?.changes!==1)throw new CanvasError('generation_cancelled',409);
 const plan=type==='generation.plan'&&payload.plan;
 const updatedValues=[...(plan?[JSON.stringify(payload.plan)]:[]),runId,accountId,id,...(lease?[lease]:[])];
 const set=plan?"json_set(metadata_json,'$.checkpoint.plan',json(?),'$.heartbeat',unixepoch())":"json_set(metadata_json,'$.heartbeat',unixepoch())";
 const updated=await env.DB.prepare("UPDATE agentsam_executions SET metadata_json="+set+" WHERE id=? AND account_id=? AND execution_key=?"+guard).bind(...updatedValues).run();
 if(lease&&updated.meta?.changes!==1)throw new CanvasError('generation_cancelled',409);
 return eventId;
}
async function createRun(env,actorId,accountId,id,data){
 if(!RUN_ID.test(data.id))throw new CanvasError('invalid_run_id');
 if(!clean(accountId))throw new CanvasError('account_required',403);
 const existing=await getRun(env,accountId,id,data.id);if(existing)return {run:runSummary(existing),created:false};
 const current=await readCanvas(env,accountId,id);if(!current)throw new CanvasError('canvas_not_found',404);
 if(data.base_revision!==current.canvas.revision)throw new CanvasError('revision_conflict',409);
 const instruction=clean(data.instruction);
 if(data.skill_ids!==undefined&&(!Array.isArray(data.skill_ids)||data.skill_ids.length>16||!data.skill_ids.every(s=>typeof s==='string'&&ID.test(s))))throw new CanvasError('invalid_skill_ids');
 if(instruction.length>12000)throw new CanvasError('instruction_too_long');
 const direction=current.document.directions?.find(d=>d.id===data.direction_id);
 if(!direction&&!instruction)throw new CanvasError('direction_required');
 if(data.selection!==undefined&&(!Array.isArray(data.selection)||data.selection.length>100||!data.selection.every(x=>typeof x==='string'&&ID.test(x))))throw new CanvasError('invalid_selection');
 if(data.selection?.length){
  const ids=new Set();const visit=nodes=>nodes.forEach(n=>{ids.add(n.id);visit(n.children||[]);});current.document.artboards.forEach(a=>{ids.add(a.id);visit(a.nodes);});
  if(data.selection.some(x=>!ids.has(x)))throw new CanvasError('selection_not_found',404);
 }
 const metadata={canvasId:id,base_revision:current.canvas.revision,base_hash:current.canvas.contentHash,direction_id:direction?.id,direction,instruction,skill_ids:data.skill_ids||[],selection:data.selection||[],provider:clean(data.provider),model_id:clean(data.model_id),cancelRequested:false,checkpoint:{},heartbeat:now()};
 const result=await env.DB.prepare("INSERT OR IGNORE INTO agentsam_executions (id,tenant_id,workspace_id,user_id,execution_type,run_id,execution_key,status,started_at_unix,account_id,metadata_json) SELECT ?,?,?,?,'canvas-generation',?,?,'queued',unixepoch(),?,? WHERE NOT EXISTS (SELECT 1 FROM agentsam_executions WHERE execution_type='canvas-generation' AND execution_key=? AND account_id=? AND status IN ('queued','running'))")
  .bind(data.id,accountId,'',actorId,data.id,id,accountId,JSON.stringify(metadata),id,accountId).run();
 if(result.meta?.changes!==1){
  const retry=await getRun(env,accountId,id,data.id);if(retry)return {run:runSummary(retry),created:false};
  throw new CanvasError('generation_already_active',409);
 }
 await emitEvent(env,accountId,id,data.id,'run.queued',{canvasId:id,revision:current.canvas.revision});
 return {run:runSummary(await getRun(env,accountId,id,data.id)),created:true};
}

async function generationService(context){
 return context.canvasRuntime?.generationService || import('./work-canvas-generation.js');
}
async function setRunStatus(env,accountId,id,runId,status,error=null,lease=null){
 const sql="UPDATE agentsam_executions SET status=?,completed_at_unix=unixepoch(),metadata_json=json_set(metadata_json,'$.error',json(?),'$.heartbeat',unixepoch()) WHERE id=? AND account_id=? AND execution_key=?"+(lease?" AND json_extract(metadata_json,'$.lease')=? AND status='running'":"");
 const values=[status,JSON.stringify(error),runId,accountId,id];if(lease)values.push(lease);
 return env.DB.prepare(sql).bind(...values).run();
}
async function executeRun(request,env,actorId,accountId,id,runId,context){
 const row=await getRun(env,accountId,id,runId);if(!row)throw new CanvasError('run_not_found',404);
 if(row.status!=='queued'&&row.status!=='interrupted')throw new CanvasError('run_not_executable',409);
 const lease=crypto.randomUUID();
 const claimed=await env.DB.prepare("UPDATE agentsam_executions SET status='running',completed_at_unix=NULL,metadata_json=json_set(metadata_json,'$.lease',?,'$.heartbeat',unixepoch(),'$.cancelRequested',json('false')) WHERE id=? AND account_id=? AND execution_key=? AND status IN ('queued','interrupted') AND NOT EXISTS (SELECT 1 FROM agentsam_executions other WHERE other.execution_type='canvas-generation' AND other.execution_key=? AND other.account_id=? AND other.id<>? AND other.status IN ('queued','running'))")
  .bind(lease,runId,accountId,id,id,accountId,runId).run();
 if(claimed.meta?.changes!==1)throw new CanvasError('run_already_running',409);
 let cancelled=false;
 const disconnect=async()=>{
  cancelled=true;
  await setRunStatus(env,accountId,id,runId,'interrupted',{code:'connection_lost',recoverable:true},lease).catch(()=>{});
 };
 const signal=request.signal;
 signal?.addEventListener('abort',disconnect,{once:true});
 const stream=new ReadableStream({
  start(controller){
   const send=value=>{if(!cancelled){try{controller.enqueue(new TextEncoder().encode(JSON.stringify(value)+'\n'));}catch{cancelled=true;}}};
   const task=(async()=>{
    let current=await readCanvas(env,accountId,id);
    const initial=meta(row);
    if(!current)throw new CanvasError('canvas_not_found',404);
    if(current.canvas.contentHash!==(initial.checkpoint?.contentHash||initial.base_hash))throw new CanvasError('revision_conflict',409);
    const shouldCancel=async()=>{
     if(cancelled||signal?.aborted)return true;
     const active=await getRun(env,accountId,id,runId);
     return !active||active.status!=='running'||meta(active).lease!==lease||meta(active).cancelRequested===true;
    };
    const emit=async(type,payload={})=>{
     if(await shouldCancel())throw new CanvasError('generation_cancelled',409);
     await emitEvent(env,accountId,id,runId,type,payload,lease);
     send({type,payload,runId});
    };
    await emit('run.started',{canvasId:id,revision:current.canvas.revision});
    const service=await generationService(context);
    await service.executeCanvasGeneration({
     env,user:{id:actorId,accountId},document:current.document,run:{...runSummary(row),...initial,checkpoint:initial.checkpoint||{}},
     runtime:{...(context.canvasRuntime||{}),accountId,sessionId:runId,runId},
     shouldCancel,emit,
     apply:async(document,operation={})=>{
      if(await shouldCancel())throw new CanvasError('generation_cancelled',409);
      current=await saveCanvas(env,accountId,id,document,current.canvas.contentHash,{id:runId,lease});
      await env.DB.prepare("UPDATE agentsam_executions SET metadata_json=json_set(metadata_json,'$.checkpoint.contentHash',?,'$.checkpoint.revision',?,'$.heartbeat',unixepoch()) WHERE id=? AND account_id=? AND execution_key=? AND json_extract(metadata_json,'$.lease')=? AND status='running'")
       .bind(current.canvas.contentHash,current.canvas.revision,runId,accountId,id,lease).run();
      await emit('canvas.saved',{canvas:current.canvas,operation});
      return current;
     },
    });
    if(await shouldCancel())throw new CanvasError('generation_cancelled',409);
    const completed=await setRunStatus(env,accountId,id,runId,'completed',null,lease);
    if(completed.meta?.changes!==1)throw new CanvasError('generation_cancelled',409);
    await emitEvent(env,accountId,id,runId,'run.completed',{canvasId:id,revision:current.canvas.revision});
    send({type:'run.status',status:'completed'});
   })().catch(async error=>{
    const code=error instanceof CanvasError?error.message:clean(error?.code)||clean(error?.message)||'generation_failed';
    const current=await getRun(env,accountId,id,runId).catch(()=>null);
    if(current&&current.status==='running'&&meta(current).lease===lease){
     const status=cancelled?'interrupted':['generation_cancelled','canvas_generation_cancelled'].includes(code)?'cancelled':'failed';
     const detail={code,recoverable:true};
     await emitEvent(env,accountId,id,runId,'run.'+status,detail).catch(()=>{});
     await setRunStatus(env,accountId,id,runId,status,detail,lease);
     send({type:'run.status',status,error:detail});
    }
   }).finally(()=>{
    signal?.removeEventListener('abort',disconnect);
    try{controller.close();}catch{}
   });
   context.waitUntil?.(task);
  },
  async cancel(){await disconnect();},
 });
 return new Response(stream,{headers:{'content-type':'application/x-ndjson','cache-control':'private, no-store','x-content-type-options':'nosniff'}});
}
async function events(env,accountId,id,after){
 const rows=await env.DB.prepare("SELECT s.rowid AS sequence,s.id,s.execution_id,s.output_json,s.created_at_unix FROM agentsam_execution_steps s JOIN agentsam_executions e ON e.id=s.execution_id WHERE e.account_id=? AND e.execution_key=? AND e.execution_type='canvas-generation' AND s.rowid>? ORDER BY s.rowid LIMIT 200")
  .bind(accountId,id,after).all();
 const events=(rows.results||[]).map(r=>{
  let value;try{value=JSON.parse(r.output_json);}catch{value={type:'invalid_receipt',payload:{}};}
  return {sequence:r.sequence,id:r.id,runId:r.execution_id,type:value.type,payload:value.payload,createdAt:new Date(r.created_at_unix*1000).toISOString()};
 });
 return {events,cursor:events.length?events[events.length-1].sequence:after};
}
export async function handleCanvasRequest(request,env,owner,context={}){
 const url=new URL(request.url),match=BASE.exec(url.pathname);
 if(!match)return respond({ok:false,error:'not_found'},404);
 if(!owner)return respond({ok:false,error:'unauthorized'},401);
 const accountId=clean(context.accountId),accountRole=clean(context.accountRole);
 if(!accountId||!['owner','admin','editor','member','viewer'].includes(accountRole))return respond({ok:false,error:'account_membership_required'},403);
 const method=request.method.toUpperCase();
 if(!['GET','HEAD','OPTIONS'].includes(method)){
  if(accountRole==='viewer')return respond({ok:false,error:'canvas_write_forbidden'},403);
  const origin=request.headers.get('origin');
  if((origin&&origin!==url.origin)||request.headers.get('sec-fetch-site')==='cross-site')return respond({ok:false,error:'cross_origin_request'},403);
 }
 if(!env.DB?.prepare||!env.ARTIFACTS?.get||!env.ARTIFACTS?.put)return respond({ok:false,error:'storage_unavailable'},503);
 const [,id,section,runId,action]=match;
 try{
  if(!id&&method==='GET'){
   const archived=url.searchParams.get('archived')==='1';
   const creativeOnly=url.searchParams.get('workspace')==='creative';
   const filter=creativeOnly?" AND json_extract(metadata_json,'$.creativeSchema')=?":"";
   const query="SELECT * FROM agentsam_artifacts WHERE account_id=? AND artifact_type='design-canvas' AND archived_at IS "+(archived?'NOT NULL':'NULL')+filter+" ORDER BY updated_at DESC LIMIT 200";
   const rows=creativeOnly
    ? await env.DB.prepare(query).bind(accountId,CREATIVE_SCHEMA).all()
    : await env.DB.prepare(query).bind(accountId).all();
   return respond({ok:true,canvases:(rows.results||[]).map(canvasSummary)});
  }
  if(!id&&method==='POST'){
   const result=await createCanvas(env,owner,accountId,await body(request));
   return respond({ok:true,...result},result.created?201:200);
  }
  if(!id)throw new CanvasError('method_not_allowed',405);
  const row=await env.DB.prepare(rowQuery).bind(id,accountId).first();
  if(!row)throw new CanvasError('canvas_not_found',404);
  if(!section){
   if(method==='GET'){
    const revisions=url.searchParams.getAll('revision');
    if(revisions.length===0)return respond({ok:true,canvas:canvasSummary(row),document:await readStored(env,row)},200,{etag:'"'+row.content_hash+'"'});
    const revision=Number(revisions[0]);
    if(revisions.length!==1||!/^[1-9][0-9]*$/.test(revisions[0])||!Number.isSafeInteger(revision))throw new CanvasError('invalid_revision');
    const current=canvasSummary(row);
    if(revision===current.revision)return respond({ok:true,canvas:current,document:await readStored(env,row)},200,{etag:'"'+current.contentHash+'"'});
    const history=meta(row).history;
    const prior=Array.isArray(history)?history.find(item=>item?.revision===revision):null;
    if(!prior)throw new CanvasError('revision_not_found',404);
    const document=await readStored(env,prior,id);
    const canvas={id,name:document.name,revision,contentHash:prior.content_hash,updatedAt:new Date(Number(prior.updated_at)*1000).toISOString(),
     artboardCount:document.artboards.length,creativeSchema:document.creativeWorkspace?.schema??null,
     creativeType:document.creativeWorkspace?.artifact?.type??null,archived:false};
    return respond({ok:true,canvas,document},200,{etag:'"'+canvas.contentHash+'"'});
   }
   if(method==='PUT'){
    const data=await body(request),expected=request.headers.get('if-match');
    if(!ifMatches(expected,row.content_hash))throw new CanvasError('revision_conflict',409);
    const result=await saveCanvas(env,accountId,id,data.document,row.content_hash);
    return respond({ok:true,...result},200,{etag:'"'+result.canvas.contentHash+'"'});
   }
   if(method==='DELETE'||method==='PATCH'){
    if(method==='PATCH'&&(await body(request)).archived!==true)throw new CanvasError('invalid_archive_request');
    const active=await latestRun(env,accountId,id);
    if(active&&['queued','running'].includes(active.status))throw new CanvasError('generation_active',409);
    if(!ifMatches(request.headers.get('if-match'),row.content_hash))throw new CanvasError('revision_conflict',409);
    const result=await env.DB.prepare("UPDATE agentsam_artifacts SET archived_at=unixepoch(),updated_at=unixepoch() WHERE id=? AND account_id=? AND artifact_type='design-canvas' AND archived_at IS NULL AND content_hash=?").bind(id,accountId,row.content_hash).run();
    if(result.meta?.changes!==1)throw new CanvasError('revision_conflict',409);
    return respond({ok:true,archived:true});
   }
  }
  if(section==='history'&&method==='GET'){
   const history=meta(row).history||[];
   return respond({ok:true,canvas:canvasSummary(row),revisions:[...history,{revision:meta(row).revision||1,content_hash:row.content_hash,name:row.name,updated_at:row.updated_at}].map(r=>({revision:r.revision,contentHash:r.content_hash,name:r.name,updatedAt:new Date(r.updated_at*1000).toISOString()}))});
  }
  if(section==='restore'&&method==='POST'){
   if(!ifMatches(request.headers.get('if-match'),row.content_hash))throw new CanvasError('revision_conflict',409);
   const data=await body(request),revision=(meta(row).history||[]).find(r=>r.revision===data.revision);
   if(!revision)throw new CanvasError('revision_not_found',404);
   const document=await readStored(env,revision,id);
   return respond({ok:true,...await saveCanvas(env,accountId,id,document,row.content_hash)});
  }
  if(section==='directions'){
   const document=await readStored(env,row);
   if(method==='GET')return respond({ok:true,directions:document.directions||[],canvas:canvasSummary(row),document});
   if(method==='POST'){
    const data=await body(request),project=await requireProject(env,accountId,data.projectId);
    if(data.brief!==undefined&&(typeof data.brief!=='string'||data.brief.length>12000))throw new CanvasError('invalid_brief');
    const next={...document,brief:data.brief??document.brief,provenance:{...document.provenance,...(project?{projectId:project.id}:{})}};
    const service=await generationService(context);
    const prepared=await service.prepareCanvasDirections({env,user:{id:owner,accountId},document:next,context:{...data,host:document.host,project},runtime:{...(context.canvasRuntime||{}),accountId,sessionId:`${id}:directions:${row.content_hash}`,runId:`${id}:directions:${row.content_hash}`}});
    const directions=Array.isArray(prepared)?prepared:prepared.directions;
    next.directions=directions;
    const result=await saveCanvas(env,accountId,id,next,row.content_hash);
    return respond({ok:true,...result,directions,receipt:{provider:prepared.provider,model_id:prepared.model_id,response_id:prepared.response_id,usage:prepared.usage}});
   }
  }
  if(section==='events'&&method==='GET'){
   const after=Number(url.searchParams.get('after')||0);
   if(!Number.isSafeInteger(after)||after<0)throw new CanvasError('invalid_cursor');
   return respond({ok:true,...await events(env,accountId,id,after),canvas:canvasSummary(row),run:runSummary(await latestRun(env,accountId,id))});
  }
  if(section==='runs'){
   if(!runId&&method==='POST'){
    const result=await createRun(env,owner,accountId,id,await body(request));return respond({ok:true,...result},result.created?202:200);
   }
   if(!runId&&method==='GET'){
    const rows=await env.DB.prepare("SELECT * FROM agentsam_executions WHERE account_id=? AND execution_key=? AND execution_type='canvas-generation' ORDER BY started_at_unix DESC,rowid DESC LIMIT 100").bind(accountId,id).all();
    return respond({ok:true,runs:(rows.results||[]).map(runSummary)});
   }
   if(runId){
    const run=await getRun(env,accountId,id,runId);if(!run)throw new CanvasError('run_not_found',404);
    if(!action&&method==='GET')return respond({ok:true,run:runSummary(run)});
    if(action==='execute'&&method==='POST')return await executeRun(request,env,owner,accountId,id,runId,context);
    if(action==='cancel'&&method==='POST'){
     if(!['queued','running','interrupted'].includes(run.status))return respond({ok:true,run:runSummary(run)});
     const cancelledRun=await env.DB.prepare("UPDATE agentsam_executions SET status='cancelled',completed_at_unix=unixepoch(),metadata_json=json_set(metadata_json,'$.cancelRequested',json('true'),'$.heartbeat',unixepoch()) WHERE id=? AND account_id=? AND execution_key=? AND status IN ('queued','running','interrupted')").bind(runId,accountId,id).run();
     if(cancelledRun.meta?.changes===1)await emitEvent(env,accountId,id,runId,'run.cancelled',{requestedBy:'user'});
     return respond({ok:true,run:runSummary(await getRun(env,accountId,id,runId))});
    }
    if(action==='retry'&&method==='POST'){
     if(run.status==='running'&&Number(meta(run).heartbeat)>now()-120)throw new CanvasError('run_already_running',409);
     if(run.status==='completed')throw new CanvasError('run_already_completed',409);
     const data=await body(request);
     if(data.base_revision!==canvasSummary(row).revision)throw new CanvasError('revision_conflict',409);
     const retry=await env.DB.prepare("UPDATE agentsam_executions SET status='queued',completed_at_unix=NULL,metadata_json=json_set(metadata_json,'$.cancelRequested',json('false'),'$.error',json('null'),'$.base_hash',?,'$.base_revision',?,'$.checkpoint.contentHash',?,'$.heartbeat',unixepoch()) WHERE id=? AND account_id=? AND execution_key=? AND NOT EXISTS (SELECT 1 FROM agentsam_executions other WHERE other.execution_type='canvas-generation' AND other.execution_key=? AND other.account_id=? AND other.id<>? AND other.status IN ('queued','running'))")
      .bind(row.content_hash,canvasSummary(row).revision,row.content_hash,runId,accountId,id,id,accountId,runId).run();
     if(retry.meta?.changes!==1)throw new CanvasError('generation_already_active',409);
     await emitEvent(env,accountId,id,runId,'run.retry_requested',{revision:canvasSummary(row).revision});
     return respond({ok:true,run:runSummary(await getRun(env,accountId,id,runId))});
    }
   }
  }
  throw new CanvasError('method_not_allowed',405);
 }catch(error){
  if(error instanceof CanvasError)return respond({ok:false,error:error.message},error.status);
  const code=clean(error?.code)||clean(error?.message);
  console.error('canvas_request_failed',code);
  return respond({ok:false,error:code&&/^[a-z][a-z0-9_]{0,100}$/.test(code)?code:'canvas_request_failed'},Number(error?.status)||500);
 }
}
