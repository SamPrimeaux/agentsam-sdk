import type {Annotation} from './components/CanvasAnnotations';
type Board={id:string;filename:string;family:string;title:string;category:string;page:string;width:number;height:number;x:number;y:number;interactive:boolean;flex?:boolean};
type Draft={content:string;updatedAt:string;width?:number;height?:number};
type State={drafts:Record<string,Draft>;notes:Record<string,string>;annotations:Record<string,Annotation[]>;localBoards:Board[]};
const record=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const str=(x:unknown,max=250000):x is string=>typeof x==='string'&&x.length<=max;
const num=(x:unknown,min=-100000,max=100000):x is number=>typeof x==='number'&&Number.isFinite(x)&&x>=min&&x<=max;
const id=(x:unknown):x is string=>str(x,256)&&x.length>0&&!['__proto__','constructor','prototype'].includes(x);
function validBoard(v:unknown):v is Board{return record(v)&&id(v.id)&&v.id.startsWith('local:')&&str(v.filename,256)&&/^[\w-]+\.html$/.test(v.filename)&&str(v.family,256)&&str(v.title,500)&&str(v.category,500)&&str(v.page,500)&&num(v.width,100,10000)&&num(v.height,100,10000)&&num(v.x)&&num(v.y)&&v.interactive===false;}
function validAnnotation(v:unknown):v is Annotation{return record(v)&&id(v.id)&&['text','note','pen','rect','ellipse','comment'].includes(String(v.kind))&&num(v.x)&&num(v.y)&&num(v.w,1)&&num(v.h,1)&&(v.text===undefined||str(v.text,20000))&&(v.resolved===undefined||typeof v.resolved==='boolean')&&(v.points===undefined||(Array.isArray(v.points)&&v.points.length<=20000&&v.points.every(p=>record(p)&&num(p.x)&&num(p.y))))&&(v.replies===undefined||(Array.isArray(v.replies)&&v.replies.length<=500&&v.replies.every(r=>record(r)&&id(r.id)&&str(r.text,20000)&&str(r.createdAt,80)&&Number.isFinite(Date.parse(r.createdAt)))));}
export function mergeCanvasExport(data:unknown,current:State,bundled:Board[],viewports:{id:string}[]){
 if(!record(data)||data.schema!=='agentsam.design-canvas.drafts.v1'||!record(data.drafts))throw Error('Unsupported canvas export.');
 const next:State={drafts:{...current.drafts},notes:{...current.notes},annotations:{...current.annotations},localBoards:[...current.localBoards]};
 let added=0,conflicts=0;
 const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
 if(data.localBoards!==undefined){if(!Array.isArray(data.localBoards)||data.localBoards.length>1000||!data.localBoards.every(validBoard))throw Error('Invalid local artboards.');for(const b of data.localBoards){const old=[...bundled,...next.localBoards].find(v=>v.id===b.id);if(old){if(!equal(old,b))conflicts++;}else{next.localBoards.push(b);added++;}}}
 const all=[...bundled,...next.localBoards],keys=new Set(all.map(b=>b.id)),frameKeys=new Set(all.flatMap(b=>[b.id,...(b.flex?viewports.map(v=>b.id+':'+v.id):[])]));
 function merge<T>(dest:Record<string,T>,key:string,value:T){if(Object.hasOwn(dest,key)){if(!equal(dest[key],value))conflicts++;}else{dest[key]=value;added++;}}
 for(const [key,v] of Object.entries(data.drafts)){if(!keys.has(key)||!record(v)||!str(v.content)||!str(v.updatedAt,80)||(v.width!==undefined&&!num(v.width,100,10000))||(v.height!==undefined&&!num(v.height,100,10000)))throw Error('Invalid or unknown artboard draft: '+key);merge(next.drafts,key,v as Draft);}
 if(data.notes!==undefined){if(!record(data.notes))throw Error('Invalid notes.');for(const [key,v] of Object.entries(data.notes)){if(!id(key)||!str(v,50000))throw Error('Invalid note.');merge(next.notes,key,v);}}
 if(data.annotations!==undefined){if(!record(data.annotations))throw Error('Invalid annotations.');for(const [key,list] of Object.entries(data.annotations)){if(!frameKeys.has(key)||!Array.isArray(list)||list.length>5000||!list.every(validAnnotation))throw Error('Invalid annotations for '+key);const merged=[...(next.annotations[key]||[])];for(const item of list){const old=merged.find(v=>v.id===item.id);if(old){if(!equal(old,item))conflicts++;}else{merged.push(item);added++;}}next.annotations[key]=merged;}}
 return {...next,added,conflicts};
}
