import {useRef,useState,useEffect,type PointerEvent as PE,type CSSProperties} from 'react';
import {MessageSquare} from 'lucide-react';
export type AnnotationTool='select'|'marquee'|'text'|'note'|'pen'|'rect'|'ellipse'|'comment';
export type Annotation={id:string;kind:Exclude<AnnotationTool,'select'|'marquee'>;x:number;y:number;w:number;h:number;text?:string;replies?:{id:string;text:string;createdAt:string}[];resolved?:boolean;points?:{x:number;y:number}[]};
type Props={frameKey:string;width:number;height:number;objects:Annotation[];tool:AnnotationTool;selectedId:string|null;selectedIds?:string[];onMultiSelect?:(ids:string[])=>void;editable:boolean;onSelect:(id:string|null)=>void;onChange:(objects:Annotation[])=>void;onToolDone:()=>void};
export function CanvasAnnotations({width,height,objects,tool,selectedId,selectedIds,onMultiSelect,editable,onSelect,onChange,onToolDone}:Props){
 const ids=selectedIds??(selectedId?[selectedId]:[]);
 const [menu,setMenu]=useState<{x:number;y:number}|null>(null);
 const [marquee,setMarquee]=useState<{x:number;y:number;w:number;h:number}|null>(null);
 const boxStart=useRef<{x:number;y:number;pointer:number}|null>(null);
 const moving=useRef<Annotation[]>([]);
 const [groupPreview,setGroupPreview]=useState<Annotation[]>([]);
 const groupRef=useRef<Annotation[]>([]);
 const [reply,setReply]=useState('');
 function choose(next:string[]){if(onMultiSelect)onMultiSelect(next);else onSelect(next.at(-1)||null);}
 function action(kind:'delete'|'duplicate'|'all'){setMenu(null);if(kind==='all'){choose(objects.map(o=>o.id));return;}if(kind==='delete'){onChange(objects.filter(o=>!ids.includes(o.id)));choose([]);return;}const copies=objects.filter(o=>ids.includes(o.id)).map(o=>({...o,id:crypto.randomUUID(),x:o.x+16,y:o.y+16,...(o.replies?{replies:o.replies.map(r=>({...r,id:crypto.randomUUID()}))}:{})}));onChange([...objects,...copies]);choose(copies.map(o=>o.id));}
 useEffect(()=>{if(!editable)return;function key(e:KeyboardEvent){if(e.target instanceof HTMLElement&&(e.target.closest('input,textarea,[contenteditable=true]')||e.defaultPrevented))return;if(e.key==='Escape'){choose([]);setMenu(null);}else if(ids.length&&(e.key==='Delete'||e.key==='Backspace')){e.preventDefault();action('delete')}else if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='d'&&ids.length){e.preventDefault();action('duplicate')}else if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='a'&&root.current?.contains(document.activeElement)){e.preventDefault();action('all')}}window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[editable,ids,objects]);
 const root=useRef<HTMLDivElement>(null);
 const drag=useRef<{start:{x:number;y:number};object:Annotation;kind:'draw'|'move'|'resize';pointer:number}|null>(null);
 const [preview,setPreview]=useState<Annotation|null>(null);
 const previewRef=useRef<Annotation|null>(null);
 const [editing,setEditing]=useState<string|null>(null);
 function position(e:PE){const r=root.current!.getBoundingClientRect();return{x:Math.max(0,Math.min(width,(e.clientX-r.left)/r.width*width)),y:Math.max(0,Math.min(height,(e.clientY-r.top)/r.height*height))}}
 function start(e:PE,id?:string,resize=false){if(!editable||e.button!==0)return;e.stopPropagation();if(e.target instanceof HTMLTextAreaElement)return;root.current?.focus({preventScroll:true});const point=position(e);
  if(tool==='marquee'){boxStart.current={...point,pointer:e.pointerId};setMarquee({...point,w:0,h:0});root.current?.setPointerCapture(e.pointerId);return;}
  if(id&&tool==='select'){const object=objects.find(o=>o.id===id);if(!object)return;const toggle=e.shiftKey||e.metaKey||e.ctrlKey;const next=toggle?(ids.includes(id)?ids.filter(v=>v!==id):[...ids,id]):ids.includes(id)?ids:[id];choose(next);if(!next.includes(id))return;moving.current=resize?[object]:objects.filter(o=>next.includes(o.id));drag.current={start:point,object,kind:resize?'resize':'move',pointer:e.pointerId};}
  else if(tool!=='select'){const kind=tool;const object:Annotation={id:crypto.randomUUID(),kind,x:point.x,y:point.y,w:kind==='comment'?28:kind==='text'?180:kind==='note'?180:1,h:kind==='comment'?28:kind==='text'?48:kind==='note'?120:1,text:kind==='text'?'Your text here':kind==='note'?'New note':kind==='comment'?'':'',...(kind==='pen'?{points:[{x:0,y:0}]}:{})};drag.current={start:point,object,kind:'draw',pointer:e.pointerId};previewRef.current=object;setPreview(object);}
  else return;
  root.current?.setPointerCapture(e.pointerId);
 }
 function move(e:PE){if(boxStart.current?.pointer===e.pointerId){const a=boxStart.current,p=position(e);setMarquee({x:Math.min(a.x,p.x),y:Math.min(a.y,p.y),w:Math.abs(a.x-p.x),h:Math.abs(a.y-p.y)});return;}const d=drag.current;if(!d||d.pointer!==e.pointerId)return;const p=position(e),dx=p.x-d.start.x,dy=p.y-d.start.y,o=d.object;let next:Annotation;
  if(d.kind==='move'){const mx=Math.max(-Math.min(...moving.current.map(v=>v.x)),dx),my=Math.max(-Math.min(...moving.current.map(v=>v.y)),dy);const nextGroup=moving.current.map(v=>({...v,x:v.x+mx,y:v.y+my}));groupRef.current=nextGroup;setGroupPreview(nextGroup);return;}
  else if(d.kind==='resize')next={...o,w:Math.max(12,o.w+dx),h:Math.max(12,o.h+dy),...(o.points?{points:o.points.map(pt=>({x:pt.x*Math.max(12,o.w+dx)/o.w,y:pt.y*Math.max(12,o.h+dy)/o.h}))}:{})};
  else if(o.kind==='pen'){const pts=[...(previewRef.current?.points||[]),{x:dx,y:dy}];next={...o,points:pts,w:1,h:1};}
  else if(o.kind==='comment')next=o;
  else next={...o,x:Math.min(d.start.x,p.x),y:Math.min(d.start.y,p.y),w:Math.max(8,Math.abs(dx)),h:Math.max(8,Math.abs(dy))};
  previewRef.current=next;setPreview(next);
 }
 function end(e:PE){if(boxStart.current?.pointer===e.pointerId){const a=boxStart.current,p=position(e);const x=Math.min(a.x,p.x),y=Math.min(a.y,p.y),w=Math.abs(a.x-p.x),h=Math.abs(a.y-p.y);const found=objects.filter(o=>o.x<=x+w&&o.x+o.w>=x&&o.y<=y+h&&o.y+o.h>=y).map(o=>o.id);choose(e.shiftKey?[...new Set([...ids,...found])]:found);boxStart.current=null;setMarquee(null);onToolDone();return;}const d=drag.current;if(!d||d.pointer!==e.pointerId)return;let next=previewRef.current||d.object;
  if(d.kind==='draw'&&next.kind==='pen'){const pts=next.points||[];const minX=Math.min(0,...pts.map(p=>p.x)),minY=Math.min(0,...pts.map(p=>p.y));next={...next,x:next.x+minX,y:next.y+minY,w:Math.max(1,...pts.map(p=>p.x-minX)),h:Math.max(1,...pts.map(p=>p.y-minY)),points:pts.map(p=>({x:p.x-minX,y:p.y-minY}))};}
  if(d.kind==='draw'&&next.kind!=='pen'&&next.w<=8&&next.h<=8)next={...next,w:140,h:80};
  if(d.kind==='draw'){onChange([...objects,next]);choose([next.id]);onToolDone();if(['text','note','comment'].includes(next.kind))setEditing(next.id);}
  else if(groupRef.current.length)onChange(objects.map(o=>groupRef.current.find(v=>v.id===o.id)||o));
  else if(previewRef.current)onChange(objects.map(o=>o.id===next.id?next:o));
  drag.current=null;previewRef.current=null;setPreview(null);groupRef.current=[];setGroupPreview([]);if(root.current?.hasPointerCapture(e.pointerId))root.current.releasePointerCapture(e.pointerId);
 }
 const display=preview?([...objects.filter(o=>o.id!==preview.id),preview]):objects.map(o=>groupPreview.find(v=>v.id===o.id)||o);
 return <div ref={root} className="dca-annotation-layer" data-drawing={editable&&tool!=='select'} tabIndex={editable?0:-1} onPointerDown={e=>start(e)} onPointerMove={move} onPointerUp={end} onPointerCancel={()=>{drag.current=null;previewRef.current=null;setPreview(null);boxStart.current=null;setMarquee(null);groupRef.current=[];setGroupPreview([])}}>
 {display.map(o=>{const selected=editable&&ids.includes(o.id);const style={left:o.x/width*100+'%',top:o.y/height*100+'%',width:o.w/width*100+'%',height:o.h/height*100+'%'} as CSSProperties;return <div key={o.id} className={'dca-annotation-object kind-'+o.kind} data-selected={selected} data-editable={editable} style={style} onPointerDown={e=>start(e,o.id)} onContextMenu={e=>{if(!editable)return;e.preventDefault();e.stopPropagation();if(!ids.includes(o.id))choose([o.id]);setMenu({x:Math.max(4,Math.min(e.clientX,window.innerWidth-185)),y:Math.max(4,Math.min(e.clientY,window.innerHeight-140))})}} onDoubleClick={e=>{e.stopPropagation();if(editable&&['text','note','comment'].includes(o.kind))setEditing(o.id)}} aria-label={o.kind+(o.text?': '+o.text:'')}>
 {o.kind==='pen'?<svg viewBox={'0 0 '+Math.max(1,o.w)+' '+Math.max(1,o.h)} preserveAspectRatio="none"><polyline points={o.points?.map(p=>p.x+','+p.y).join(' ')} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/></svg>:o.kind==='comment'?<MessageSquare size={16}/>:null}
 {['text','note'].includes(o.kind)&&editing!==o.id&&<span>{o.text}</span>}
 {editing===o.id&&<textarea autoFocus aria-label={'Edit '+o.kind} defaultValue={o.text} onPointerDown={e=>e.stopPropagation()} onBlur={e=>{const text=e.currentTarget.value;onChange(objects.map(item=>item.id===o.id?{...item,text}:item));setEditing(null)}} onKeyDown={e=>{if(e.key==='Escape'||(e.key==='Enter'&&(e.metaKey||e.ctrlKey)))e.currentTarget.blur()}}/>}
 {o.kind==='comment'&&selected&&ids.length===1&&editing!==o.id&&<div className="dca-comment-bubble dca-comment-thread" onPointerDown={e=>e.stopPropagation()}><small>{o.resolved?'Resolved':'Local comment thread'}</small><button onClick={()=>setEditing(o.id)}>{o.text||'Add comment'}</button>{o.replies?.map(r=><div key={r.id}><small>{new Date(r.createdAt).toLocaleString()}</small><p>{r.text}</p></div>)}<form onSubmit={e=>{e.preventDefault();if(!reply.trim())return;onChange(objects.map(v=>v.id===o.id?{...v,replies:[...(v.replies||[]),{id:crypto.randomUUID(),text:reply.trim(),createdAt:new Date().toISOString()}]}:v));setReply('')}}><input aria-label="Reply to comment" value={reply} onChange={e=>setReply(e.target.value)} placeholder="Reply…"/><button disabled={!reply.trim()}>Reply</button></form><button onClick={()=>onChange(objects.map(v=>v.id===o.id?{...v,resolved:!v.resolved}:v))}>{o.resolved?'Reopen':'Resolve'}</button></div>}
 {selected&&ids.length===1&&o.kind!=='comment'&&editing!==o.id&&<button type="button" className="dca-annotation-resize" aria-label="Resize object" onPointerDown={e=>start(e,o.id,true)}/>}
 </div>})}
 {marquee&&<div className="dca-marquee" style={{left:marquee.x/width*100+'%',top:marquee.y/height*100+'%',width:marquee.w/width*100+'%',height:marquee.h/height*100+'%'}}/>}
 {menu&&<div className="dca-annotation-menu" style={{position:'fixed',left:menu.x,top:menu.y}} onPointerDown={e=>e.stopPropagation()}><small>{ids.length} selected</small><button onClick={()=>action('all')}>Select all</button><button onClick={()=>action('duplicate')}>Duplicate</button><button onClick={()=>action('delete')}>Delete</button><button onClick={()=>setMenu(null)}>Close</button></div>}
 </div>;
}
