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
import { File, FileAudio, FileCode2, FileImage, FileText, FileVideo, Folder, FolderOpen } from 'lucide-react';

const ROW_HEIGHT=30;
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
        const Icon=folder?(opened?FolderOpen:Folder):previewKind==='image'?FileImage:previewKind==='video'?FileVideo:previewKind==='audio'?FileAudio:previewKind==='pdf'?FileText:entry.language&&entry.language!=='text'?FileCode2:File;
        return <button key={entry.path} type="button" role="treeitem" data-kind={entry.kind} data-preview-kind={previewKind||undefined}
          aria-level={workspaceParents(entry.path).length+1}
          aria-posinset={visible.start+i+1} aria-setsize={entries.length}
          aria-current={!folder&&active===entry.path} aria-expanded={folder?opened:undefined}
          style={{
            '--asi-tree-row-height': `${ROW_HEIGHT}px`,
            '--asi-tree-row-top': `${(visible.start+i)*ROW_HEIGHT}px`,
            '--asi-tree-row-indent': `${12+workspaceParents(entry.path).length*14}px`,
          } as CSSProperties}
          onClick={()=>folder?onFolder(entry.path):onFile(entry.path)}
          onContextMenu={event=>{event.preventDefault();onMenu(entry,{x:event.clientX,y:event.clientY});}}
          title={entry.path}>
          <span className="asi-tree-icon" aria-hidden="true"><Icon size={14} strokeWidth={1.7}/></span>
          <span className="asi-tree-name">{entry.displayName||entry.path.split('/').pop()}</span>
        </button>;
      })}
    </div>
  </div>;
}
