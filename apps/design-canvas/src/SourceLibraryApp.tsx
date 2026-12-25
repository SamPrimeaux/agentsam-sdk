import {AgentSamMark} from './components/AgentSamMark';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeft, ArrowRight, Box, Hash, Scan, Type, StickyNote, Pencil, Circle, Undo2, Trash2, ChevronDown, Code2, Download, Grid2X2, Hand, LayoutGrid, Maximize2, MessageSquare, MoreHorizontal, MousePointer2, PanelRight, Play, Square, RotateCcw, Save, Search, Upload, X } from 'lucide-react';
import manifest from '../public/sources/manifest.json';
import { cachedSourceDocument, isPackagedSource, loadSourceDocument, packagedSourceKeys } from './source-documents';
import './source-library.css';
import type { DesignCanvasAgentContext } from './creative-model';
import { mergeCanvasExport } from './annotation-transfer';
import { CanvasAnnotations, type Annotation, type AnnotationTool } from './components/CanvasAnnotations';

type Board = { id:string;filename:string;family:string;title:string;category:string;page:string;width:number;height:number;x:number;y:number;interactive:boolean;stock_asset_id?:string;flex?:boolean };
type Viewport = { id:string;label:string;width:number;height:number };
export type SourceTemplateDraft = { title:string; html:string; notes:Record<string,string>; annotations:Record<string,Annotation[]>; sourceBoardId?:string };
export type SourceTemplateRecord = SourceTemplateDraft & { id:string; version:number; payloadHash:string };
type Props = { assetsBase?:string; onNativeCanvas?:()=>void; onExit?:()=>void; initialBoardId?:string; initialTemplate?:SourceTemplateRecord; onSaveTemplate?:(draft:SourceTemplateDraft & {id:string})=>Promise<SourceTemplateRecord>; onCreateTemplate?:(draft:SourceTemplateDraft)=>Promise<SourceTemplateRecord>; onAsk?: (context:DesignCanvasAgentContext)=>void };
type Draft = { content:string; updatedAt:string; width?:number; height?:number };
type Adjustment = { name:string; value:string; start:number; end:number };
function sourceAdjustments(html:string):Adjustment[]{
 const style = /<style\b[^>]*\bdata-dc-design-system-vars\b[^>]*>([\s\S]*?)<\/style>/i.exec(html);
 if (!style) return [];
 const offset = style.index + style[0].indexOf('>') + 1;
 return Array.from(style[1].matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g), match => {
  const start = offset + match.index + match[0].indexOf(match[2]);
  return { name:match[1], value:match[2], start, end:start + match[2].length };
 });
}
const boards = manifest.boards as Board[];
const viewports = ((manifest as {viewports?:Viewport[]}).viewports||[]);
const preferredGroups = ['Desktop GPT shell','Design canvas','Side Assistant','miniAgentSam','Apps & embeds','Canvas & library','Onboarding & offers','Design system','Light & responsive','Browser & control','Media & motion','Platform stock'];
// Collections come from the manifest; the preferred order only sorts the ones it knows.
const groups = [...preferredGroups.filter(name=>boards.some(b=>b.category===name)),...Array.from(new Set(boards.map(b=>b.category))).filter(name=>!preferredGroups.includes(name))];
const groupLabels:Record<string,string> = {'Video editor':'Video editor','Desktop GPT shell':'Workspace shell','Side Assistant':'Assistant','miniAgentSam':'Assistant widget','Canvas & library':'Canvas references','Light & responsive':'Responsive layouts','Browser & control':'Browser tools','Platform stock':'Platform templates'};
const familyLabels:Record<string,string> = {agentsam:'AgentSam designs',onboarding:'Onboarding', 'onboarding-exports':'Onboarding templates',reference:'References',media:'Media',stock:'Platform templates','uploaded-artboards':'AgentSam artboards'};
for (const collection of (manifest as {collections?:Array<{id:string;title:string}>}).collections || []) familyLabels[collection.id] = collection.title;
const persistKey = 'iam.design-canvas.app.v1';
const blankSource='<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:Canvas;color:CanvasText"></body></html>';
function readLocal<T>(key:string,fallback:T):T{try{return JSON.parse(localStorage.getItem(persistKey+'.'+key)||'null')??fallback}catch{return fallback}}
function readDrafts():Record<string,Draft>{try{return JSON.parse(localStorage.getItem(persistKey)||'{}')||{};}catch{return {};}}
function download(name:string,body:string,type:string){const blob=new Blob([body],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);}
type Frame = { key:string; board:Board; width:number; height:number; label:string };
/** A flex board is one source shown at every viewport (or just the chosen one); other boards keep their fixed artboard size. */
function framesOf(board:Board,viewport:string):Frame[]{
 if(!board.flex||!viewports.length)return [{key:board.id,board,width:board.width,height:board.height,label:''}];
 const chosen=viewports.filter(v=>viewport==='all'||v.id===viewport);
 return (chosen.length?chosen:viewports).map(v=>({key:board.id+':'+v.id,board,width:v.width,height:v.height,label:v.label}));
}
function safeFile(name:string){return name.replace(/[^a-z0-9_.-]+/gi,'-');}
/** Keyboard- and focus-visible explanations for icon-only controls. */
function Tooltip({label,children}:{label:string;children:ReactNode}){
 return <span className="dca-help-wrap">{children}<span className="dca-help-tip" role="tooltip">{label}</span></span>;
}
type SourceLayer={start:number;end:number;label:string;component?:string};
function getSourceLayers(html:string):SourceLayer[]{
 const pattern=/<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>|<[a-zA-Z][\w:-]*(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
 return Array.from(html.matchAll(pattern)).flatMap(m=>{if(m[1]||m[0].startsWith('<!--'))return [];const tag=m[0].match(/^<([\w:-]+)/)?.[1];if(!tag||/^(html|head|body|meta|link|base)$/i.test(tag))return [];const name=m[0].match(/\b(?:id|class)\s*=\s*["']([^"']*)["']/)?.[1];const component=tag==='dc-import'?m[0].match(/\bname\s*=\s*["']([\w-]+)["']/)?.[1]:undefined;return [{start:m.index!,end:m.index!+m[0].length,label:component||tag+(name?' · '+name:''),component}];});
}
function styleOf(tag:string){const element=document.createElement('span');element.style.cssText=tag.match(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find(v=>v!==undefined)||'';return element.style;}
function changeStyle(html:string,layer:SourceLayer,property:string,value:string){
 const raw=html.slice(layer.start,layer.end);const style=styleOf(raw);if(value){style.setProperty(property,value);if(!style.getPropertyValue(property))throw Error('Invalid CSS value');}else style.removeProperty(property);
 const attr=' style="'+style.cssText.replace(/&/g,'&amp;').replace(/"/g,'&quot;')+'"';
 const re=/\sstyle\s*=\s*(?:"[^"]*"|'[^']*')/i;
 const tag=re.test(raw)?raw.replace(re,()=>attr):raw.replace(/(\/?>)$/,()=>attr+(raw.endsWith('/>')?'/>':'>'));
 return html.slice(0,layer.start)+tag+html.slice(layer.end);
}
export function SourceLibraryApp({assetsBase='./sources',onNativeCanvas,onExit,initialBoardId,initialTemplate,onSaveTemplate,onCreateTemplate,onAsk}:Props){
 const [templateRecord,setTemplateRecord]=useState<SourceTemplateRecord|null>(initialTemplate||null);
 const templateBoardId=templateRecord?(templateRecord.sourceBoardId||'studio-template:'+templateRecord.id):null;
 const templateBoard:Board|null=templateRecord?{id:templateBoardId!,filename:'index.html',family:'studio-templates',title:templateRecord.title,category:'Design canvas',page:'',width:1440,height:900,x:0,y:0,interactive:true}:null;
 const [localBoards,setLocalBoards]=useState<Board[]>(()=>readLocal('boards',[]));
 const catalog=useMemo(()=>[...boards.filter(board=>!templateBoard||board.id!==templateBoard.id),...localBoards,...(templateBoard?[templateBoard]:[])],[localBoards,templateRecord?.id,templateRecord?.title,templateRecord?.sourceBoardId]);
 const [annotations,setAnnotations]=useState<Record<string,Annotation[]>>(()=>initialTemplate?.annotations||readLocal('annotations',{}));
 const [annotationTool,setAnnotationTool]=useState<AnnotationTool>('select');
 const [annotationIds,setAnnotationIds]=useState<string[]>([]);
 const annotationId=annotationIds.at(-1)||null;
 const setAnnotationId=(id:string|null)=>setAnnotationIds(id?[id]:[]);
 const [askOpen,setAskOpen]=useState(false);
 const [askText,setAskText]=useState('');
 const history=useRef<Record<string,Annotation[]>[]>([]);
 function updateAnnotations(key:string,next:Annotation[]){setAnnotations(old=>{history.current=[...history.current.slice(-39),old];return {...old,[key]:next}})}
 function undoAnnotations(){const previous=history.current.pop();if(previous){setAnnotations(previous);setAnnotationId(null)}}
 const initialBoard=catalog.find(board=>board.id===initialBoardId);
 const [group,setGroup]=useState(initialTemplate?'Design canvas':initialBoard?.category||groups[0]);
 const [family,setFamily]=useState<string>(initialTemplate?'studio-templates':initialBoard?.family || 'all');
 const [query,setQuery]=useState('');
 const previousFilter=useRef(JSON.stringify([group,family]));
 const [selected,setSelected]=useState(initialTemplate?(initialTemplate.sourceBoardId||'studio-template:'+initialTemplate.id):initialBoard?.id||'agentsam:Shell.dc.html');
 const [zoom,setZoom]=useState(()=>typeof window!=='undefined'&&window.innerWidth<=480?.24:.48);
 const [viewport,setViewport]=useState<string>('all');
 const [focus,setFocus]=useState(Boolean(initialBoard||initialTemplate));
 const [interact,setInteract]=useState(false);
 const [left,setLeft]=useState(false);
 const [right,setRight]=useState(false);
 const [commentsOpen,setCommentsOpen]=useState(false);
 const [menu,setMenu]=useState<'actions'|'zoom'|null>(null);
 const [tokenQuery,setTokenQuery]=useState('');
 const [tokenScope,setTokenScope]=useState<'theme'|'all'>('theme');
 const [autoFit,setAutoFit]=useState(Boolean(initialBoard||initialTemplate));
 const pickerRef=useRef<HTMLButtonElement>(null);
 const searchRef=useRef<HTMLInputElement>(null);
 const [compact,setCompact]=useState(true);
 const rootRef=useRef<HTMLDivElement>(null);
 const [inspector,setInspector]=useState<'details'|'source'|'adjustments'>('details');
 const [layerIndex,setLayerIndex]=useState(-1);
 const [split,setSplit]=useState(false);
 const [layerQuery,setLayerQuery]=useState('');
 const codeRef=useRef<HTMLTextAreaElement>(null);
 const [drafts,setDrafts]=useState<Record<string,Draft>>(()=>{const saved=readDrafts();if(initialTemplate)saved[initialTemplate.sourceBoardId||'studio-template:'+initialTemplate.id]={content:initialTemplate.html,updatedAt:new Date().toISOString()};return saved;});
 const [persistent] = useState(()=>{try{const k=persistKey+'.probe';localStorage.setItem(k,'1');localStorage.removeItem(k);return true;}catch{return false;}});
 const [source,setSource]=useState('');
 const [editing,setEditing]=useState('');
 const pendingEdits=useRef(new Map<string,string>());
 const layers=useMemo(()=>getSourceLayers(editing),[editing]);
 const layer=layers[layerIndex];
 const tokens=useMemo(()=>sourceAdjustments(editing),[editing]);
 const filteredTokens=tokens.filter(token=>(tokenScope==='all'||/^--(?:bg|canvas|surface|line|text|brand|on-brand|action|focus|link|space|radius|font|semantic)(?:-|$)/.test(token.name))&&token.name.includes(tokenQuery.toLowerCase()));
 const [sourcePosition,setSourcePosition]=useState<number|null>(null);
 const inlineStyle=useMemo(()=>styleOf(layer?editing.slice(layer.start,layer.end):''),[editing,layer]);
 useEffect(()=>{
  if(sourcePosition===null || !codeRef.current) return;
  const textarea=codeRef.current;
  textarea.setSelectionRange(sourcePosition,sourcePosition);
  textarea.scrollTop=(editing.slice(0,sourcePosition).split('\n').length-1)*18;
  setSourcePosition(null);
 },[sourcePosition,inspector,split]);

 const [message,setMessage]=useState('');
 const [notes,setNotes]=useState<Record<string,string>>(()=>initialTemplate?.notes||readLocal('notes',{}));
 const [createTemplateOpen,setCreateTemplateOpen]=useState(false);
 const [createTemplateTitle,setCreateTemplateTitle]=useState('');
 const [templateBusy,setTemplateBusy]=useState(false);
 const [panning,setPanning]=useState(false);
 const scrollRef=useRef<HTMLDivElement>(null);
 const fileInput=useRef<HTMLInputElement>(null);
 const pan=useRef<{x:number;y:number;left:number;top:number}|null>(null);
 const visible=useMemo(()=>catalog.filter(b=>b.category===group&&(family==='all'||b.family===family)&&(!query||((b.title+' '+b.filename).toLowerCase().includes(query.toLowerCase())))).sort((a,b)=>a.y-b.y||a.x-b.x||a.title.localeCompare(b.title)),[catalog,group,family,query]);
 const active=catalog.find(b=>b.id===selected)||visible[0];
 function editSource(value:string){
  if(active)pendingEdits.current.set(active.id,value);
  setEditing(value);
 }
 function previewFrames(board:Board) {
  const draft=drafts[board.id];
  const size=(value:number|undefined,original:number)=>typeof value==='number'&&Number.isInteger(value)&&value>=100&&value<=10000?value:original;
  return framesOf({...board,width:size(draft?.width,board.width),height:size(draft?.height,board.height)},viewport);
 }
 const shown=(focus&&active?[active]:visible).flatMap(previewFrames);
 const activeFrames=active?previewFrames(active):[];
 const fitWidth=activeFrames.reduce((n,f)=>n+f.width,0);
 // Side-by-side frames also need the board gutters and gaps, or they wrap onto a second row.
 const fitExtra=activeFrames.length>1?90+(activeFrames.length-1)*28+activeFrames.length*4:0;
 const fitHeight=Math.max(0,...activeFrames.map(f=>f.height));
 const base=assetsBase.replace(/\/$/,'');
 useEffect(()=>{
  const root=rootRef.current;
  if(!root)return;
  let previous:boolean|undefined;
  const adapt=()=>{
   const narrow=root.clientWidth<=840;
   if(previous===narrow)return;
   previous=narrow;
   setCompact(narrow);
  };
  adapt();
  const observer=new ResizeObserver(adapt);
  observer.observe(root);
  return()=>observer.disconnect();
 },[]);
 useEffect(()=>{
  if(!compact)return;
  if(left){setRight(false);setCommentsOpen(false);}
  else if(right&&commentsOpen)setCommentsOpen(false);
 },[compact,left,right,commentsOpen]);
 const currentDraft=active?drafts[active.id]:undefined;
 useEffect(()=>{const handler=(event:MessageEvent)=>{const data=event.data;if(!active||!data||data.__primetech_layer!==1||data.board!==active.id||!Number.isInteger(data.index)||data.index<0||data.index>=layers.length||editing!==(currentDraft?.content||source))return;const frame=Array.from(rootRef.current?.querySelectorAll('iframe')||[]).find(f=>f.contentWindow===event.source&&f.dataset.board===active.id);if(!frame)return;setAnnotationId(null);setLayerIndex(data.index);if(inspector==='source')setSourcePosition(layers[data.index]?.start ?? null);if(!compact&&!commentsOpen)setRight(true);};window.addEventListener('message',handler);return()=>window.removeEventListener('message',handler)},[active?.id,layers.length,editing,currentDraft?.content,source,compact,commentsOpen,layers,inspector]);

 useEffect(()=>{try{localStorage.setItem(persistKey+'.annotations',JSON.stringify(annotations));localStorage.setItem(persistKey+'.boards',JSON.stringify(localBoards));}catch{setMessage('Could not save canvas objects locally. Export changes to retain them.')}},[annotations,localBoards]);
 useEffect(()=>{if(!persistent)return;try{localStorage.setItem(persistKey,JSON.stringify(drafts));}catch{setMessage('Could not save changes. Export a copy to keep them.');}},[drafts,persistent]);
 useEffect(()=>{if(!persistent)return;try{localStorage.setItem(persistKey+'.notes',JSON.stringify(notes));}catch{}},[notes,persistent]);
 useEffect(()=>{const key=JSON.stringify([group,family]);if(previousFilter.current===key)return;previousFilter.current=key;setFocus(false);setInteract(false);setSelected(visible[0]?.id||'');if(scrollRef.current)scrollRef.current.scrollTo({left:0,top:0});},[group,family]);
 useEffect(()=>{
  if(!active){setSource('');setEditing('');return;}
  let live=true;
  const apply=(body:string|undefined)=>{
   if(!live)return;
   const content=templateRecord&&active.id===templateBoardId?templateRecord.html:body||blankSource;
   setSource(content);setEditing(pendingEdits.current.get(active.id)??drafts[active.id]?.content??content);setLayerIndex(-1);setLayerQuery('');setTokenQuery('');
  };
  const key=active.family+'/'+active.filename;
  if(templateRecord&&active.id===templateBoardId)apply(undefined);
  else{const hit=cachedSourceDocument(key);if(hit!==undefined||!isPackagedSource(key))apply(hit);else void loadSourceDocument(base,key).then(apply);}
  return()=>{live=false;};
 },[active?.id,templateRecord?.id,templateRecord?.html,base]);
 // Designs are fetched as they become visible, not bundled into app.js.
 const [,setDocTick]=useState(0);
 const failedDocs=useRef(new Set<string>());
 useEffect(()=>{
  let live=true,scheduled=false;
  const bump=()=>{if(scheduled||!live)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;if(live)setDocTick(t=>t+1);});};
  for(const b of visible){
   const key=b.family+'/'+b.filename;
   if(!isPackagedSource(key)||cachedSourceDocument(key)!==undefined)continue;
   void loadSourceDocument(base,key).then(body=>{if(body===undefined)failedDocs.current.add(key);bump();});
  }
  return()=>{live=false;};
 },[visible,base]);
 // Sandboxed frames can request only packaged design documents, never host APIs.
 useEffect(()=>{
  const handler=(event:MessageEvent)=>{
   const data=event.data;
   if(!data||data.__agentsam_canvas_need!==1||!Number.isInteger(data.id)||typeof data.path!=='string')return;
   const frames=document.querySelectorAll<HTMLIFrameElement>('.dca-app iframe');
   if(!Array.from(frames).some(frame=>frame.contentWindow===event.source))return;
   if(!isPackagedSource(data.path))return;
   const target=event.source as Window;
   void loadSourceDocument(base,data.path).then(content=>{
    if(typeof content!=='string')return;
    target.postMessage({__agentsam_canvas_document:1,id:data.id,body:content},'*');
   });
  };
  window.addEventListener('message',handler);
  return()=>window.removeEventListener('message',handler);
 },[base]);

 function createArtboard(){
  const id='local:'+crypto.randomUUID(),name='Artboard '+(localBoards.length+1);
  const board:Board={id,filename:id.slice(6)+'.html',family:active?.family||'agentsam',title:name,category:group,page:active?.page||group,width:800,height:600,x:0,y:localBoards.length*660,interactive:false};
  setLocalBoards(old=>[...old,board]);setDrafts(old=>({...old,[id]:{content:blankSource,updatedAt:new Date().toISOString()}}));setFamily(board.family);previousFilter.current=JSON.stringify([group,board.family]);select(board);
 }
 function activateTool(tool:AnnotationTool){setAnnotationTool(tool);setPanning(false);setInteract(false);if(active&&!focus)setFocus(true);}
 function closePicker(){setLeft(false);pickerRef.current?.focus();}
 function select(board:Board){
  setSelected(board.id);setAnnotationId(null);setAnnotationTool('select');
  setFocus(true);
  setInteract(false);
  setAutoFit(true);
  setLayerIndex(-1);
  if(left) closePicker();
 }
 function resizeArtboard(axis:'width'|'height', value:string){
  if(!active)return;
  const size=Number(value);
  if(!Number.isInteger(size)||size<100||size>10000){setMessage('Enter a size from 100 to 10,000 pixels.');return;}
  if(size===(currentDraft?.[axis]||active[axis]))return;
  const id=active.id;
  setDrafts(old=>({...old,[id]:{...old[id],content:old[id]?.content||source,[axis]:size,updatedAt:new Date().toISOString()}}));
 }
 function changeAdjustment(token:Adjustment,value:string){
  if(!value.trim()||value===token.value)return;
  if(/[;{}<>]/.test(value)){setMessage('Enter a single CSS value.');return;}
  editSource(editing.slice(0,token.start)+value.trim()+editing.slice(token.end));
 }
 function toggleInspector(){
  setRight(!right);
  if(compact){setLeft(false);setCommentsOpen(false);}
 }
 function toggleComments(){
  setCommentsOpen(!commentsOpen);
  if(compact){setLeft(false);setRight(false);}
 }
 useEffect(()=>{
  if(left)searchRef.current?.focus();
  const onKey=(event:KeyboardEvent)=>{
   if(event.key!=='Escape')return;
   if(left)closePicker();
   else if(menu)setMenu(null);
   else if(interact)setInteract(false);
   else if(commentsOpen)setCommentsOpen(false);
   else if(right)setRight(false);
  };
  const root=rootRef.current;
  root?.addEventListener('keydown',onKey);
  return()=>root?.removeEventListener('keydown',onKey);
 },[left,menu,interact,commentsOpen,right]);
 async function saveSource(){
  if(!active||!editing.trim())return;
  pendingEdits.current.delete(active.id);
  if(templateRecord&&active.id===templateBoardId&&onSaveTemplate){
   setTemplateBusy(true);
   try{const saved=await onSaveTemplate({id:templateRecord.id,title:active.title,html:editing,notes,annotations,sourceBoardId:templateRecord.sourceBoardId});setTemplateRecord(saved);setDrafts(d=>({...d,[active.id]:{...d[active.id],content:editing,updatedAt:new Date().toISOString()}}));setMessage('Template revision saved to Studio Templates.');}
   catch(error){setMessage(error instanceof Error?error.message:'The template revision could not be saved.');}
   finally{setTemplateBusy(false);}
   return;
  }
  setDrafts(d=>({...d,[active.id]:{...d[active.id],content:editing,updatedAt:new Date().toISOString()}}));
  setMessage(persistent?'Changes saved in this browser. Save as template to share it across AgentSam.':'Changes saved for this session. Save as template to store it in Studio Templates.');
 }
 function revertSource(){if(!active)return;pendingEdits.current.delete(active.id);if(templateRecord&&active.id===templateBoardId){setDrafts(d=>({...d,[active.id]:{...d[active.id],content:templateRecord.html,updatedAt:new Date().toISOString()}}));setEditing(templateRecord.html);setMessage('Restored the last saved template revision.');return;}const next={...drafts};delete next[active.id];setDrafts(next);setEditing(source);setMessage('Restored the bundled original.');}
 async function createTemplateFromSource(){
  if(!active||!onCreateTemplate)return;
  setTemplateBusy(true);
  try{
   const saved=await onCreateTemplate({title:createTemplateTitle.trim()||active.title,html:editing,notes,annotations,sourceBoardId:active.id});
   setTemplateRecord(saved);
   const id=saved.sourceBoardId||'studio-template:'+saved.id;
   setDrafts(d=>({...d,[id]:{content:saved.html,updatedAt:new Date().toISOString()}}));
   setSelected(id);setGroup('Design canvas');setFamily('studio-templates');setFocus(true);setSource(saved.html);setEditing(saved.html);
   setCreateTemplateOpen(false);setMessage('Template saved to the shared Studio Templates catalog.');
  }catch(error){setMessage(error instanceof Error?error.message:'The template could not be created.');}
  finally{setTemplateBusy(false);}
 }
 function exportAll(){const payload={schema:'agentsam.design-canvas.drafts.v1',title:'Design Canvas edits',exportedAt:new Date().toISOString(),drafts:{...drafts,...Object.fromEntries([...pendingEdits.current].map(([id,content])=>[id,{...drafts[id],content,updatedAt:new Date().toISOString()}]))},notes,annotations,localBoards};download('agentsam-design-canvas-edits.json',JSON.stringify(payload,null,2),'application/json');}
 async function importAll(file?:File){if(!file)return;try{
  if(file.size>20*1024*1024)throw Error('Export exceeds 20 MB.');
  const result=mergeCanvasExport(JSON.parse(await file.text()),{drafts:{...drafts,...Object.fromEntries([...pendingEdits.current].map(([id,content])=>[id,{...drafts[id],content,updatedAt:new Date().toISOString()}]))},notes,annotations,localBoards},boards,viewports);
  for(const id of pendingEdits.current.keys()){if(drafts[id])result.drafts[id]=drafts[id];else delete result.drafts[id];}
  setDrafts(result.drafts);setNotes(result.notes);setAnnotations(result.annotations);setLocalBoards(result.localBoards);
  if(active&&result.drafts[active.id]&&!pendingEdits.current.has(active.id))setEditing(result.drafts[active.id].content);
  setMessage('Imported '+result.added+' records. '+result.conflicts+' existing records preserved.');
 }catch(err){setMessage('Import failed: '+(err instanceof Error?err.message:'Invalid design export'));}}

 function srcDoc(board:Board){
  const docKey=board.family+'/'+board.filename;
  let content=drafts[board.id]?.content||cachedSourceDocument(docKey)||(board.id.startsWith('local:')?blankSource:'');
  const selecting=focus&&!interact&&board.id===active?.id;
  if(content&&selecting){const nodes=getSourceLayers(content);for(let i=nodes.length-1;i>=0;i--){const n=nodes[i];const raw=content.slice(n.start,n.end);content=content.slice(0,n.start)+raw.replace(/(\/?>)$/,' data-pt-layer="'+i+'"$1')+content.slice(n.end);}}
  if(!content)return isPackagedSource(docKey)&&!failedDocs.current.has(docKey)?'<p>Loading design…</p>':'<p>This reference could not be opened.</p>';
  const folder=board.filename.includes('/')?board.filename.slice(0,board.filename.lastIndexOf('/')+1):'';
  const root=new URL(base+'/'+board.family+'/'+folder,location.href).href;
  const own=JSON.stringify(board.family+'/'+board.filename);
  const bridge=[
    '<script>(function(){',
    'var originalFetch=window.fetch.bind(window),counter=0,waiting=new Map(),own='+own+',packaged='+JSON.stringify(packagedSourceKeys)+';',
    'window.addEventListener("message",function(e){var d=e.data;if(e.source!==window.parent||!d||d.__agentsam_canvas_document!==1)return;var r=waiting.get(d.id);if(!r)return;waiting.delete(d.id);r.resolve(new Response(d.body,{status:200,headers:{"content-type":"text/html"}}));});',
    'window.fetch=function(input,init){var raw=typeof input==="string"?input:(input&&input.url)||"",path="";',
    'if(raw==="about:srcdoc"||raw===location.href){path=own;}else{try{var u=new URL(raw,document.baseURI),p=u.pathname.split("/").filter(Boolean),i=p.lastIndexOf("sources"),q=p.slice(i+1).join("/");if(i>=0&&packaged.indexOf(q)>=0)path=q;}catch(e){}}',
    'if(!path)return originalFetch(input,init);',
    'return new Promise(function(resolve,reject){var id=++counter;waiting.set(id,{resolve:resolve,reject:reject});window.parent.postMessage({__agentsam_canvas_need:1,id:id,path:path},"*");setTimeout(function(){var p=waiting.get(id);if(p){waiting.delete(id);reject(Error("Reference could not be loaded."));}},4000);});};',
    '})();</scr'+'ipt>'
  ].join('');
  const selectionColor=rootRef.current?getComputedStyle(rootRef.current).getPropertyValue('--dca-accent').trim():'Highlight';
  const imports=selecting?getSourceLayers(drafts[board.id]?.content||cachedSourceDocument(docKey)||'').map((node,index)=>node.component?index:-1).filter(index=>index>=0):[];
  const componentIndex=imports.length===1?imports[0]:-1;
  const selectionBridge=selecting?'<script>(function(){document.addEventListener("click",function(e){var n=e.target.closest&&e.target.closest("[data-pt-layer]");if(!n&&'+componentIndex+'<0)return;e.preventDefault();e.stopImmediatePropagation();document.querySelectorAll("[data-pt-selected]").forEach(function(x){x.removeAttribute("data-pt-selected")});(n||document.body).setAttribute("data-pt-selected","");parent.postMessage({__primetech_layer:1,board:'+JSON.stringify(board.id)+',index:n?Number(n.getAttribute("data-pt-layer")):'+componentIndex+'},"*")},true)})();</scr'+'ipt><style>[data-pt-selected]{outline:2px solid '+(selectionColor||'Highlight')+'!important;outline-offset:-2px!important}</style>':'';
  const injected='<base href="'+root.replace(/"/g,'%22')+'">'+bridge+selectionBridge;
  if(/<head(?:\s|>)/i.test(content))return content.replace(/<head([^>]*)>/i,match=>match+injected);
  // Many authentic .dc.html exports omit an explicit head. Their relative
  // vendor scripts and nested document imports still need the sandbox base.
  if(/^\s*<!doctype[^>]*>/i.test(content))return content.replace(/^(\s*<!doctype[^>]*>)/i,'$1<head>'+injected+'</head>');
  return '<head>'+injected+'</head>'+content;
 }

 function setFixedZoom(value:number){setAutoFit(false);setZoom(value);setMenu(null);}
 function fitReference(){
  const area=scrollRef.current;
  if(!area||!active)return;
  const next=Math.max(.04,Math.min(1.5,(area.clientWidth-32-fitExtra)/(fitWidth||active.width),(area.clientHeight-96)/(fitHeight||active.height)));
  setZoom(Math.floor(next*100)/100);
  area.scrollTo({left:0,top:0});
 }
 function fitSelected(){setMenu(null);setFocus(true);setAutoFit(true);fitReference();}
 useEffect(()=>{
  const area=scrollRef.current;
  if(!area||!focus||!autoFit)return;
  fitReference();
  const observer=new ResizeObserver(fitReference);
  observer.observe(area);
  return()=>observer.disconnect();
 },[focus,autoFit,active?.id,fitWidth,fitHeight]);
 const componentBoard=layer?.component&&active?catalog.find(board=>board.family===active.family&&board.filename===layer.component+'.dc.html'):undefined;
 function openBoard(board:Board){
  previousFilter.current=JSON.stringify([board.category,family]);
  setGroup(board.category);setQuery('');select(board);
 }
 const selectedFrame=activeFrames.find(f=>(annotations[f.key]||[]).some(a=>a.id===annotationId));
 const selectedAnnotation=selectedFrame?(annotations[selectedFrame.key]||[]).find(a=>a.id===annotationId):undefined;
 function editAnnotation(patch:Partial<Annotation>){if(selectedFrame&&selectedAnnotation)updateAnnotations(selectedFrame.key,(annotations[selectedFrame.key]||[]).map(a=>a.id===selectedAnnotation.id?{...a,...patch}:a))}
 function askSelection(){if(!active||!onAsk||!askText.trim())return;onAsk({artifactType:'design',title:active.title,selection:selectedAnnotation?{id:selectedAnnotation.id,kind:annotationIds.length>1?"annotation-group":selectedAnnotation.kind,label:annotationIds.length>1?annotationIds.length+" selected objects":selectedAnnotation.text||selectedAnnotation.kind,source:JSON.stringify((annotations[selectedFrame!.key]||[]).filter(a=>annotationIds.includes(a.id)))}:layer?{id:String(layerIndex),kind:'html',label:layer.label,source:editing.slice(layer.start,layer.end)}:{id:active.id,kind:'artboard',label:active.title},comment:askText.trim()});setAskOpen(false);setAskText('')}
 const noteKey=active ? active.id+(layer?':layer:'+layerIndex:'') : '';
 async function saveTemplateReview(){
  if(!templateRecord||!active||!onSaveTemplate)return;
  setTemplateBusy(true);
  try{const saved=await onSaveTemplate({id:templateRecord.id,title:active.title,html:editing||templateRecord.html,notes,annotations,sourceBoardId:templateRecord.sourceBoardId});setTemplateRecord(saved);setDrafts(d=>({...d,[active.id]:{...d[active.id],content:editing||templateRecord.html,updatedAt:new Date().toISOString()}}));setMessage('Template review and annotations saved.');}
  catch(error){setMessage(error instanceof Error?error.message:'The template review could not be saved.');}
  finally{setTemplateBusy(false);}
 }
 const exportHTML=()=>{if(active)download(safeFile(active.filename),editing,'text/html');};
 const projectName=familyLabels[family]||'PrimeTech';
 const fullScreen=()=>{
  if(document.fullscreenElement===rootRef.current){void document.exitFullscreen();return;}
  void rootRef.current?.requestFullscreen().catch(()=>setMessage('Full screen is unavailable here.'));
 };
 return <div ref={rootRef} data-focused-creative={onExit ? 'true' : undefined} className={"dca-app"+(compact?" is-compact":"")}>
  <header className="dca-topbar">
   {onExit&&<button className="dca-icon" aria-label="Back to templates" title="Back to templates" onClick={onExit}><ArrowLeft size={17}/></button>}
   <div className="dca-location">
    <span className="dca-project">{projectName}</span>
    <button ref={pickerRef} className="dca-picker-trigger" aria-label="Switch artboard" aria-expanded={left} onClick={()=>{setMenu(null);setLeft(!left);if(compact){setRight(false);setCommentsOpen(false);}}}>
     <span>{focus?active?.title:groupLabels[group]||group.replace(projectName+' / ','')}</span><ChevronDown size={14}/>
    </button>
   </div>
   <div className="dca-view-switch" aria-label="Canvas view" role="group">
    <button className="dca-icon" aria-label="Page overview" title="Page overview" aria-pressed={!focus} onClick={()=>{setFocus(false);setInteract(false);setZoom(compact?.22:.35);}}><Grid2X2 size={16}/></button>
    <button className="dca-icon" aria-label="Focus artboard" title="Focus artboard" aria-pressed={focus} onClick={fitSelected}><Square size={16}/></button>
   </div>
   <div className="dca-top-actions">
    <button className="dca-icon" aria-label={interact?'Exit preview':'Play preview'} title={interact?'Exit preview':'Play preview'} aria-pressed={interact} onClick={()=>{setInteract(!interact);setPanning(false);fitSelected();if(!interact){setRight(false);setCommentsOpen(false);setLeft(false);}}}>{interact?<Square size={15}/>:<Play size={16}/>}</button>
    <button className="dca-icon" aria-label="Artboard inspector" title="Artboard inspector" aria-pressed={right} onClick={toggleInspector}><PanelRight size={17}/></button>
    <button className="dca-icon dca-header-comments" aria-label="Comments" title="Comments" aria-pressed={commentsOpen} onClick={toggleComments}><MessageSquare size={16}/></button>
    <button className="dca-icon" aria-label="Canvas actions" title="Canvas actions" aria-expanded={menu==='actions'} onClick={()=>{setLeft(false);setMenu(menu==='actions'?null:'actions');}}><MoreHorizontal size={19}/></button>
   </div>
   <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={e=>{void importAll(e.target.files?.[0]);e.target.value='';}}/>
  </header>
  {menu==='actions'&&<div className="dca-popover dca-actions" aria-label="Canvas actions">
   <button onClick={()=>{setMenu(null);fullScreen();}}><Maximize2 size={16}/> Toggle full screen</button>
   <button onClick={()=>{setMenu(null);toggleComments();}}><MessageSquare size={16}/> Comments</button>
   <button disabled={!active} onClick={()=>{setMenu(null);exportHTML();}}><Download size={16}/> Export artboard HTML</button>
   {templateRecord&&onSaveTemplate?<button disabled={templateBusy} onClick={()=>{setMenu(null);void saveTemplateReview();}}><Save size={16}/> Save template revision</button>:null}
   {!templateRecord&&onCreateTemplate?<button disabled={!editing.trim()||templateBusy} onClick={()=>{setMenu(null);setCreateTemplateTitle(active?.title||'');setCreateTemplateOpen(true);}}><Save size={16}/> Save as template</button>:null}
   <button onClick={()=>{setMenu(null);exportAll();}}><Download size={16}/> Export changes</button>
   <button onClick={()=>{setMenu(null);fileInput.current?.click();}}><Upload size={16}/> Import changes</button>
   {onNativeCanvas&&<button onClick={onNativeCanvas}><Grid2X2 size={16}/> Native Canvas</button>}
  </div>}
  {left&&<>
   <button className="dca-dismiss" tabIndex={-1} aria-label="Dismiss artboard picker" onClick={closePicker}/>
   <section className="dca-popover dca-picker" aria-label="Artboard picker">
    <div className="dca-picker-head">
     <label className="dca-search"><Search size={16}/><input ref={searchRef} aria-label="Search artboards" placeholder="Find an artboard" value={query} onChange={e=>setQuery(e.target.value)}/></label>
     <button className="dca-icon" aria-label="Close artboard picker" onClick={closePicker}><X size={16}/></button>
    </div>
    <div className="dca-picker-filters">
     <select aria-label="Collection" value={family} onChange={e=>{const next=e.target.value;setFamily(next);setQuery('');const first=catalog.find(b=>next==='all'||b.family===next);if(first)setGroup(first.category);}}><option value="all">All collections</option>{manifest.sets.map(id=><option key={id} value={id}>{familyLabels[id]||id}</option>)}</select>
     <select aria-label="Page" value={group} onChange={e=>{setGroup(e.target.value);setQuery('');}}>{groups.filter(name=>catalog.some(b=>b.category===name&&(family==='all'||b.family===family))).map(name=><option key={name} value={name}>{groupLabels[name]||name.replace(projectName+' / ','')}</option>)}</select>
    </div>
    <div className="dca-picker-results">
     {(query.trim()?catalog.filter(board=>(family==='all'||board.family===family)&&[board.title,board.filename,board.category].some(value=>value.toLowerCase().includes(query.trim().toLowerCase()))):visible).map(board=><button key={board.id} aria-current={active?.id===board.id?'true':undefined} onClick={()=>{openBoard(board);}}><Square size={14}/><span>{board.title}</span>{drafts[board.id]&&<i aria-label="Edited"/>}</button>)}
     {query.trim()&&!catalog.some(board=>(family==='all'||board.family===family)&&[board.title,board.filename,board.category].some(value=>value.toLowerCase().includes(query.trim().toLowerCase())))&&<p className="dca-muted">No matching artboards.</p>}
    </div>
   </section>
  </>}
  <div className="dca-main">
   {compact&&(right||commentsOpen)&&<button className="dca-sheet-backdrop" aria-label="Close panel" onClick={()=>{setRight(false);setCommentsOpen(false);}}/>}
   <section className="dca-workspace" aria-label="Spatial design board">
    <div className="dca-canvas-scroll" ref={scrollRef} onPointerDown={e=>{if(e.button===1||panning){pan.current={x:e.clientX,y:e.clientY,left:e.currentTarget.scrollLeft,top:e.currentTarget.scrollTop};e.currentTarget.setPointerCapture(e.pointerId);}}} onPointerMove={e=>{if(!pan.current)return;e.currentTarget.scrollLeft=pan.current.left-(e.clientX-pan.current.x);e.currentTarget.scrollTop=pan.current.top-(e.clientY-pan.current.y);}} onPointerUp={()=>pan.current=null} onPointerCancel={()=>pan.current=null} data-panning={panning}>
     <div className={'dca-board-space'+(focus?' dca-focus':'')} style={{'--board-zoom':zoom} as CSSProperties}>
      {shown.length===0?<div className="dca-empty">No references found.</div>:null}
      {shown.map(f=>{
       const b=f.board;
       const selectedBoard=active?.id===b.id;
       return <article className={'dca-board'+(selectedBoard?' selected':'')} key={f.key} style={{'--dca-board-width':(f.width*zoom+4)+'px'} as CSSProperties}>
        <div className="dca-board-head"><span>{b.title}{f.label?' · '+f.label:''}</span><span>{f.width} × {f.height}</span></div>
        <div className="dca-frame-wrap" style={{'--dca-frame-width':f.width*zoom+'px','--dca-frame-height':f.height*zoom+'px'} as CSSProperties}>
         <iframe title={b.title+(f.label?' ('+f.label+')':'')} srcDoc={srcDoc(b)} loading={focus?'eager':'lazy'} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" data-board={b.id} className="dca-source-iframe" style={{'--dca-natural-width':f.width+'px','--dca-natural-height':f.height+'px','--dca-scale':String(zoom),'--dca-events':focus&&selectedBoard&&!panning&&annotationTool==='select'?'auto':'none'} as CSSProperties}/>
         <CanvasAnnotations frameKey={f.key} width={f.width} height={f.height} objects={annotations[f.key]||[]} tool={focus&&selectedBoard&&!interact&&!panning?annotationTool:'select'} selectedId={selectedBoard?annotationId:null} selectedIds={selectedBoard?annotationIds.filter(id=>(annotations[f.key]||[]).some(a=>a.id===id)):[]} onMultiSelect={ids=>{setAnnotationIds(ids);if(ids.length){setLayerIndex(-1);setInspector("details");if(!compact)setRight(true)}}} editable={focus&&selectedBoard&&!interact&&!panning} onSelect={id=>{setAnnotationId(id);if(id){setLayerIndex(-1);setInspector('details');if(!compact)setRight(true)}}} onChange={next=>updateAnnotations(f.key,next)} onToolDone={()=>setAnnotationTool('select')}/>
         {!(focus&&selectedBoard)?<button className="dca-frame-select" aria-label={'Open '+b.title} onClick={()=>select(b)}><span>Open artboard <ArrowRight size={13}/></span></button>:null}
        </div>
       </article>;
      })}
     </div>
    </div>
    <div className="dca-floating-tools" role="toolbar" aria-label="Canvas tools">
     <Tooltip label="Select"><button className="dca-icon" aria-label="Select" aria-pressed={!panning&&!interact&&annotationTool==='select'} onClick={()=>activateTool('select')}><MousePointer2 size={17}/></button></Tooltip>
     <Tooltip label="Pan with pointer"><button className="dca-icon" aria-label="Pan with pointer" aria-pressed={panning} onClick={()=>{setPanning(!panning);setAnnotationTool('select');setInteract(false);}}><Hand size={17}/></button></Tooltip>
     <span className="dca-tool-divider"/>
     <Tooltip label="Marquee selection"><button className="dca-icon" aria-label="Marquee selection" aria-pressed={annotationTool==='marquee'} onClick={()=>activateTool('marquee')}><Scan size={17}/></button></Tooltip>
     <Tooltip label="Text"><button className="dca-icon" aria-label="Text" aria-pressed={annotationTool==='text'} onClick={()=>activateTool('text')}><Type size={17}/></button></Tooltip>
     <Tooltip label="Add artboard"><button className="dca-icon" aria-label="Add artboard" onClick={createArtboard}><Hash size={17}/></button></Tooltip>
     <Tooltip label="Sticky note"><button className="dca-icon" aria-label="Sticky note" aria-pressed={annotationTool==='note'} onClick={()=>activateTool('note')}><StickyNote size={17}/></button></Tooltip>
     <Tooltip label="Sketch"><button className="dca-icon" aria-label="Sketch" aria-pressed={annotationTool==='pen'} onClick={()=>activateTool('pen')}><Pencil size={17}/></button></Tooltip>
     <Tooltip label="Rectangle"><button className="dca-icon" aria-label="Rectangle" aria-pressed={annotationTool==='rect'} onClick={()=>activateTool('rect')}><Square size={17}/></button></Tooltip>
     <Tooltip label="Ellipse"><button className="dca-icon" aria-label="Ellipse" aria-pressed={annotationTool==='ellipse'} onClick={()=>activateTool('ellipse')}><Circle size={17}/></button></Tooltip>
     <Tooltip label="Add comment"><button className="dca-icon" aria-label="Add comment" aria-pressed={annotationTool==='comment'} onClick={()=>activateTool('comment')}><MessageSquare size={16}/></button></Tooltip>
     <Tooltip label="Undo annotation"><button className="dca-icon" aria-label="Undo annotation" onClick={undoAnnotations}><Undo2 size={16}/></button></Tooltip>
     <span className="dca-tool-divider"/>
     <button className="dca-ask-trigger" aria-label="Ask AgentSam" disabled={!onAsk||!active} title={onAsk?'Ask AgentSam about the selection':'Open this canvas inside AgentSam to attach a selection'} onClick={()=>setAskOpen(!askOpen)}><AgentSamMark size={15}/><span>Ask AgentSam</span></button>
    </div>
    {askOpen&&<form className="dca-ask-popover" onSubmit={e=>{e.preventDefault();askSelection()}}><strong>Ask AgentSam</strong><small>{selectedAnnotation?.text||layer?.label||active?.title}</small><textarea aria-label="Ask AgentSam request" value={askText} onChange={e=>setAskText(e.target.value)} placeholder="Describe the change…"/><button className="dca-save" disabled={!askText.trim()}>Attach to conversation</button><button type="button" onClick={()=>setAskOpen(false)}>Cancel</button></form>}
    <div className="dca-zoom">
     {menu==='zoom'&&<div className="dca-popover dca-zoom-options" aria-label="Zoom options">
      <button onClick={fitSelected}>Fit artboard</button>
      {[.25,.5,.75,1,1.25,1.5].map(value=><button key={value} aria-pressed={zoom===value} onClick={()=>setFixedZoom(value)}>{value*100}%</button>)}
     </div>}
     <button aria-label="Zoom level" aria-expanded={menu==='zoom'} onClick={()=>setMenu(menu==='zoom'?null:'zoom')}>{Math.round(zoom*100)}% <ChevronDown size={13}/></button>
    </div>
   </section>
   {right&&annotationIds.length>1&&selectedFrame&&<aside className="dca-inspector dca-side-panel"><div className="dca-panel-heading"><strong>{annotationIds.length} objects selected</strong><button className="dca-icon" aria-label="Clear selection" onClick={()=>setAnnotationIds([])}><X size={16}/></button></div><div className="dca-inspector-body"><p>Drag any selected object to move the group.</p><button onClick={()=>{const copies=(annotations[selectedFrame.key]||[]).filter(a=>annotationIds.includes(a.id)).map(a=>({...a,id:crypto.randomUUID(),x:a.x+16,y:a.y+16}));updateAnnotations(selectedFrame.key,[...(annotations[selectedFrame.key]||[]),...copies]);setAnnotationIds(copies.map(a=>a.id))}}>Duplicate selection</button><button onClick={()=>{updateAnnotations(selectedFrame.key,(annotations[selectedFrame.key]||[]).filter(a=>!annotationIds.includes(a.id)));setAnnotationIds([])}}><Trash2 size={15}/> Delete selection</button></div></aside>}
   {right&&annotationIds.length===1&&selectedAnnotation&&<aside className="dca-inspector dca-side-panel" aria-label="Annotation properties"><div className="dca-panel-heading"><strong>{selectedAnnotation.kind==='note'?'Sticky note':selectedAnnotation.kind}</strong><button className="dca-icon" aria-label="Close annotation properties" onClick={()=>setRight(false)}><X size={16}/></button></div><div className="dca-inspector-body">{['text','note','comment'].includes(selectedAnnotation.kind)&&<textarea aria-label="Annotation text" key={selectedAnnotation.id} defaultValue={selectedAnnotation.text||''} onBlur={e=>editAnnotation({text:e.target.value})}/>}<section className="dca-property-section">{(['x','y','w','h'] as const).map(key=><label key={key}><span>{key}</span><input type="number" aria-label={'Annotation '+key} key={selectedAnnotation.id+key+selectedAnnotation[key]} defaultValue={Math.round(selectedAnnotation[key])} onBlur={e=>{const value=Number(e.target.value);if(Number.isFinite(value))editAnnotation({[key]:key==='w'||key==='h'?Math.max(8,value):value})}}/></label>)}</section><button onClick={()=>{if(selectedFrame)updateAnnotations(selectedFrame.key,(annotations[selectedFrame.key]||[]).filter(a=>a.id!==annotationId));setAnnotationId(null)}}><Trash2 size={15}/> Delete object</button></div></aside>}
   {right&&!selectedAnnotation&&<aside className="dca-inspector dca-side-panel" aria-label="Artboard inspector">
      <div className="dca-inspector-tabs">
       {([['details','Properties'],['source','Code'],['adjustments','Adjustments']] as const).map(([tab,label])=><button key={tab} aria-pressed={inspector===tab} onClick={()=>setInspector(tab)}>{label}</button>)}
       <button className="dca-icon" aria-label="Close inspector" onClick={()=>setRight(false)}><X size={16}/></button>
      </div>
      {active&&inspector!=='adjustments'&&<details className="dca-layer-panel" open={inspector==='source'||!!layer ? true : undefined}>
       <summary>Layers <span>{layers.length}</span></summary>
       {layers.length>8&&<input aria-label="Search layers" placeholder="Filter layers" value={layerQuery} onChange={e=>setLayerQuery(e.target.value)}/>}
       <div className="dca-layer-list">
        <button aria-current={layerIndex<0?'true':undefined} onClick={()=>setLayerIndex(-1)}><Square size={14}/><span>{active.title}</span></button>
        {layers.map((item,i)=>({item,i})).filter(({item})=>item.label.toLowerCase().includes(layerQuery.toLowerCase())).slice(0,800).map(({item,i})=><button key={i} aria-current={i===layerIndex?'true':undefined} onClick={()=>{setLayerIndex(i);if(inspector==='source')setSourcePosition(item.start);}} title={item.label}>{item.component?<Box size={13}/>:<Code2 size={13}/>}<span>{item.label}</span></button>)}
       </div>
      </details>}
      {!active?<div className="dca-inspector-body">Select an artboard.</div>:<>
       {(inspector==='details'||(inspector==='source'&&split))&&<div className="dca-inspector-body dca-properties"><h3>{layer?.label||active.title}</h3>
       {layer?.component?<><p className="dca-muted">Shared component</p>{componentBoard&&<button className="dca-open-component" onClick={()=>openBoard(componentBoard)}><Box size={15}/> Open {layer.component} source</button>}</>:layer?<><p className="dca-muted">Inline styling</p>{[{name:'Typography',fields:['color','font-family','font-size','font-weight','line-height','letter-spacing','text-align']},{name:'Layout',fields:['width','height','display','flex-direction','gap','padding','position']},{name:'Appearance',fields:['background-color','opacity','border-radius','border','box-shadow']}].map(section=><section className="dca-property-section" key={section.name}><b>{section.name}</b>{section.fields.map(property=><label key={property}><span>{property.replaceAll('-',' ')}</span><input key={layerIndex+property+inlineStyle.getPropertyValue(property)} defaultValue={inlineStyle.getPropertyValue(property)} placeholder="Inherited" onBlur={e=>{const v=e.target.value.trim();if(v===inlineStyle.getPropertyValue(property))return;try{editSource(changeStyle(editing,layer,property,v))}catch(err){setMessage(String(err))}}} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/></label>)}</section>)}</>:<dl><dt>File</dt><dd>{active.filename}</dd><dt>Canvas size</dt><dd>{currentDraft?.width||active.width} × {currentDraft?.height||active.height}</dd><dt>Changes</dt><dd>{currentDraft?'Saved':'Original'}</dd></dl>}
       {!layer&&!active.flex&&<section className="dca-property-section"><b>Artboard dimensions</b>
        {(['width','height'] as const).map(axis=><label key={axis}><span>{axis==='width'?'Width':'Height'}</span><input aria-label={axis==='width'?'Artboard width':'Artboard height'} type="number" min={100} max={10000} key={active.id+axis+(currentDraft?.[axis]||active[axis])} defaultValue={currentDraft?.[axis]||active[axis]} onBlur={e=>resizeArtboard(axis,e.currentTarget.value)} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>)}
       </section>}
       {active.flex&&<section className="dca-property-section"><b>Viewport</b><select aria-label="Viewport" value={viewport} onChange={e=>{setViewport(e.target.value);fitSelected();}}><option value="all">All sizes</option>{viewports.map(v=><option key={v.id} value={v.id}>{v.label} · {v.width} × {v.height}</option>)}</select></section>}
       </div>}
       {inspector==='source'&&<div className="dca-inspector-body dca-code-inspector">
        <div className="dca-code-status"><span>{layer?.label||active.filename}</span><button aria-pressed={split} onClick={()=>setSplit(!split)}>{split?'Code only':'Split view'}</button></div>
        <textarea ref={codeRef} aria-label="Edit artboard HTML source" spellCheck={false} value={editing} onSelect={e=>{const pos=e.currentTarget.selectionStart;const index=layers.findIndex(n=>pos>=n.start&&pos<n.end);if(index>=0)setLayerIndex(index);}} onChange={e=>editSource(e.target.value)}/>
       </div>}
       {inspector==='adjustments'&&<div className="dca-inspector-body dca-adjustments">
        <h3>Design tokens</h3>
        {tokens.length ? <>
         <label className="dca-search"><Search size={15}/><input aria-label="Search design tokens" placeholder="Find a token" value={tokenQuery} onChange={e=>setTokenQuery(e.target.value)}/></label>
         <div className="dca-token-modes"><button aria-pressed={tokenScope==='theme'} onClick={()=>setTokenScope('theme')}>Theme</button><button aria-pressed={tokenScope==='all'} onClick={()=>setTokenScope('all')}>All tokens</button></div>
         {filteredTokens.length===0&&<p className="dca-muted">No matching tokens.</p>}
         {filteredTokens.map(token=><label className="dca-token" key={token.name+token.start}><span title={token.name}>{token.name.slice(2)}</span><input aria-label={token.name.slice(2)} key={token.value} defaultValue={token.value} onBlur={e=>changeAdjustment(token,e.currentTarget.value)} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/></label>)}
        </>:<p className="dca-muted">This artboard has no exported theme tokens. Select an element to change its styling in Properties, or open its HTML in Code.</p>}
       </div>}
       <footer className="dca-inspector-footer">
        <button className="dca-save" disabled={!editing||templateBusy||editing===(currentDraft?.content||source)} onClick={()=>{void saveSource();}}><Save size={14}/> {templateRecord?'Save template and preview':'Save and preview'}</button>{!templateRecord&&onCreateTemplate?<button className="dca-save" type="button" disabled={templateBusy||!editing.trim()} onClick={()=>{setCreateTemplateTitle(active?.title||'');setCreateTemplateOpen(true);}}><Save size={14}/> Save as template</button>:null}
        <button className="dca-icon" aria-label="Restore original artboard" title="Restore original artboard" disabled={!currentDraft&&editing===source} onClick={revertSource}><RotateCcw size={15}/></button>
       </footer>
      </>}
    </aside>}
    {commentsOpen&&<aside className="dca-comments dca-side-panel" aria-label="Artboard comments">
     <div className="dca-panel-heading"><strong>Comments</strong><button className="dca-icon" aria-label="Close comments" onClick={()=>setCommentsOpen(false)}><X size={16}/></button></div>
     {active&&<div className="dca-inspector-body"><h3>{layer?.label||active.title}</h3><textarea aria-label="Review comment" placeholder="Add a local comment" value={notes[noteKey]||''} onChange={e=>setNotes(n=>({...n,[noteKey]:e.target.value}))}/><p className="dca-muted">{templateRecord?'Review notes and anchored threads are shared when you save a template revision.':'These are local review drafts. Save this source as a template to share and revise it across AgentSam.'}</p>{templateRecord&&onSaveTemplate?<button className="dca-save" type="button" disabled={templateBusy} onClick={()=>{void saveTemplateReview();}}><Save size={14}/> Save review</button>:null}<h3>Anchored threads</h3>{activeFrames.flatMap(frame=>(annotations[frame.key]||[]).filter(a=>a.kind==='comment').map(comment=><article className="dca-thread-summary" key={comment.id}><button onClick={()=>{setFocus(true);setAnnotationTool('select');setAnnotationIds([comment.id]);setLayerIndex(-1);setInteract(false);setPanning(false)}}><MessageSquare size={14}/><span>{comment.text||'Untitled comment'}</span></button>{comment.replies?.map(reply=><p key={reply.id}>{reply.text}</p>)}<small>{comment.resolved?'Resolved':'Open'} · {comment.replies?.length||0} replies</small><button onClick={()=>updateAnnotations(frame.key,(annotations[frame.key]||[]).map(a=>a.id===comment.id?{...a,resolved:!a.resolved}:a))}>{comment.resolved?'Reopen':'Resolve'}</button></article>))}{!activeFrames.some(f=>(annotations[f.key]||[]).some(a=>a.kind==='comment'))&&<p className="dca-muted">No anchored comments. Use the comment tool on the canvas.</p>}</div>}
    </aside>}
  </div>
  {createTemplateOpen&&active?<div className="dcx-modal-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setCreateTemplateOpen(false);}}><form className="dcx-modal" onSubmit={event=>{event.preventDefault();void createTemplateFromSource();}}><div className="dcx-modal-heading"><strong>Save source as template</strong><button type="button" className="dca-icon" aria-label="Close" onClick={()=>setCreateTemplateOpen(false)}><X size={16}/></button></div><label>Template name<input required maxLength={160} value={createTemplateTitle} onChange={event=>setCreateTemplateTitle(event.target.value)}/></label><p className="dca-muted">The edited HTML, review notes and anchored comments will be stored in Studio Templates using the connected Cloudflare R2 account.</p><div className="dcx-modal-actions"><button type="button" className="dcx-secondary-button" onClick={()=>setCreateTemplateOpen(false)}>Cancel</button><button className="dcx-primary-button" type="submit" disabled={templateBusy||!createTemplateTitle.trim()}>{templateBusy?'Saving…':'Save template'}</button></div></form></div>:null}
  {message?<div className="dca-message" role="status">{message}<Tooltip label="Dismiss notification"><button aria-label="Dismiss notification" onClick={()=>setMessage('')}><X size={14}/></button></Tooltip></div>:null}
 </div>;
}
