/**
 * Reusable virtualized explorer row view, derived from the existing
 * InnerAnimalMedia VirtualizedFileTree windowing behavior.
 * Host adapters own files, permissions, versions and menu actions.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { WorkspaceEntry } from '../workspace/files.js';
import { workspaceParents } from '../workspace/tree.js';
import { mediaKindForPath } from '../workspace/media.js';
import { workspaceTreeWindow } from '../workspace/tree-window.js';

const ROW_HEIGHT=34;
const BADGES:Record<string,string>={ts:'TS',tsx:'TSX',js:'JS',mjs:'JS',cjs:'JS',jsx:'JSX',json:'{}',md:'MD',mdx:'MD',css:'CSS',html:'<>',py:'PY',rs:'RS',go:'GO',sql:'SQL',yml:'YML',yaml:'YML',toml:'TML',sh:'SH'};
const ACCENTED=new Set(['ts','tsx','js','mjs','cjs','jsx']);
const iconProps={viewBox:'0 0 20 20',width:16,height:16,fill:'none',stroke:'currentColor',strokeWidth:1.5,strokeLinecap:'round' as const,strokeLinejoin:'round' as const,'aria-hidden':true};
function Chevron({open}:{open:boolean}){
  return <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" className="asi-chevron" data-open={open||undefined}><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>;
}
function FolderGlyph({open}:{open:boolean}){
  return open
    ? <svg {...iconProps}><path d="M2.5 6.2V5a1.5 1.5 0 0 1 1.5-1.5h3l1.6 1.8H15A1.5 1.5 0 0 1 16.5 6.8v.9"/><path d="M3.2 16.5h11.6a1.3 1.3 0 0 0 1.25-.95l1.2-4.3a1.3 1.3 0 0 0-1.25-1.65H5.1a1.3 1.3 0 0 0-1.25.95L2.5 15"/></svg>
    : <svg {...iconProps}><path d="M2.5 5.2A1.7 1.7 0 0 1 4.2 3.5h3.1l1.7 1.9h6.8a1.7 1.7 0 0 1 1.7 1.7v7.2a1.7 1.7 0 0 1-1.7 1.7H4.2a1.7 1.7 0 0 1-1.7-1.7z"/></svg>;
}
function FileGlyph({path,preview}:{path:string;preview:string|null}){
  const name=(path.split('/').pop()||'').toLowerCase();
  const ext=name.includes('.')?name.split('.').pop()!:'';
  if(preview==='image')return <svg {...iconProps}><rect x="3" y="3.5" width="14" height="13" rx="2"/><circle cx="7.5" cy="8" r="1.3"/><path d="m4 15 4.2-4.2 3 3 2-2L16 15"/></svg>;
  if(preview==='video')return <svg {...iconProps}><rect x="3" y="4" width="14" height="12" rx="2"/><path d="m8.5 7.8 4 2.2-4 2.2z"/></svg>;
  if(preview==='audio')return <svg {...iconProps}><path d="M8 14.5V5l7-1.5v9.5"/><circle cx="6.2" cy="14.5" r="1.8"/><circle cx="13.2" cy="13" r="1.8"/></svg>;
  if(/^(tsconfig|jsconfig|\.|vite\.config|.*\.config\.)/.test(name)&&ext!=='md')return <svg {...iconProps}><circle cx="10" cy="10" r="2.4"/><path d="M10 2.8v2m0 10.4v2M2.8 10h2m10.4 0h2M4.9 4.9l1.4 1.4m7.4 7.4 1.4 1.4m0-10.2-1.4 1.4m-7.4 7.4-1.4 1.4"/></svg>;
  const badge=BADGES[ext];
  if(badge)return <span className="asi-badge" data-accent={ACCENTED.has(ext)||undefined}>{badge}</span>;
  return <svg {...iconProps}><path d="M5.5 2.8h5.6L15 6.7v9.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V3.8a1 1 0 0 1 1-1z"/><path d="M11 2.9V6.8h3.9"/></svg>;
}
export function WorkspaceTreeView({entries,expanded,active,onFile,onFolder,onMenu}:{
  entries:WorkspaceEntry[];
  expanded:ReadonlySet<string>;
  active:string;
  onFile:(path:string)=>void;
  onFolder:(path:string)=>void;
  onMenu:(entry:WorkspaceEntry,point:{x:number;y:number})=>void;
}) {
  const scrollRef=useRef<HTMLDivElement>(null);
  const [scrollTop,setScrollTop]=useState(0);
  const [viewportHeight,setViewportHeight]=useState(320);
  const onScroll=useCallback(()=>{
    const element=scrollRef.current;
    if(element)setScrollTop(element.scrollTop);
  },[]);
  useEffect(()=>{
    const element=scrollRef.current;
    if(!element)return;
    const update=()=>setViewportHeight(Math.max(1,element.clientHeight||320));
    update();
    if(typeof ResizeObserver!=='undefined'){
      const observer=new ResizeObserver(update);
      observer.observe(element);
      return ()=>observer.disconnect();
    }
    window.addEventListener('resize',update);
    return ()=>window.removeEventListener('resize',update);
  },[]);
  const visible=useMemo(()=>workspaceTreeWindow(entries.length,scrollTop,viewportHeight,ROW_HEIGHT),[entries.length,scrollTop,viewportHeight]);
  return <div ref={scrollRef} className="asi-tree-viewport" role="tree" aria-label="Workspace files"
    onScroll={onScroll} aria-rowcount={entries.length}>
    <div className="asi-tree" style={{'--asi-tree-height': `${visible.total}px`} as CSSProperties}>
      {entries.slice(visible.start,visible.end).map((entry,i)=>{
        const folder=entry.kind==='folder';
        const opened=expanded.has(entry.path);
        const previewKind=folder?null:mediaKindForPath(entry.path);
        const depth=workspaceParents(entry.path).length;
        return <button key={entry.path} type="button" role="treeitem" data-kind={entry.kind} data-preview-kind={previewKind||undefined}
          aria-level={workspaceParents(entry.path).length+1}
          aria-posinset={visible.start+i+1} aria-setsize={entries.length}
          aria-current={!folder&&active===entry.path} aria-expanded={folder?opened:undefined}
          style={{
            '--asi-tree-row-height': `${ROW_HEIGHT}px`,
            '--asi-tree-row-top': `${(visible.start+i)*ROW_HEIGHT}px`,
            '--asi-tree-row-indent': `${12+depth*14}px`,
            '--asi-tree-depth': depth,
          } as CSSProperties}
          onClick={()=>folder?onFolder(entry.path):onFile(entry.path)}
          onContextMenu={event=>{event.preventDefault();onMenu(entry,{x:event.clientX,y:event.clientY});}}
          title={entry.path}>
          <span className="asi-tree-chevron" aria-hidden="true">{folder?<Chevron open={opened}/>:null}</span>
          <span className="asi-tree-icon" aria-hidden="true">{folder?<FolderGlyph open={opened}/>:<FileGlyph path={entry.path} preview={previewKind}/>}</span>
          <span>{entry.displayName||entry.path.split('/').pop()}</span>
        </button>;
      })}
    </div>
  </div>;
}
