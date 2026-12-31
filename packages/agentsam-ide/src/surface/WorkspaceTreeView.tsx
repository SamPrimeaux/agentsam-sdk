/**
 * Reusable virtualized explorer row view.
 * Host adapters own files, permissions, versions and menu actions.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { WorkspaceEntry } from '../workspace/files.js';
import { workspaceParents } from '../workspace/tree.js';
import { mediaKindForPath } from '../workspace/media.js';
import { workspaceTreeWindow } from '../workspace/tree-window.js';
import { File, FileAudio, FileCode2, FileImage, FileText, FileVideo, Folder, FolderOpen, MoreHorizontal } from 'lucide-react';

export function WorkspaceTreeView({entries,expanded,active,openingPath='',displayPath=(path:string)=>path,onFile,onFolder,onMenu}:{
  entries:WorkspaceEntry[];
  expanded:ReadonlySet<string>;
  active:string;
  openingPath?:string;
  displayPath?:(path:string)=>string;
  onFile:(path:string)=>void;
  onFolder:(path:string)=>void;
  onMenu:(entry:WorkspaceEntry,point:{x:number;y:number})=>void;
}) {
  const scrollRef=useRef<HTMLDivElement>(null);
  const [scrollTop,setScrollTop]=useState(0);
  const [viewportHeight,setViewportHeight]=useState(320);
  const [rowHeight,setRowHeight]=useState(30);
  const onScroll=useCallback(()=>{
    const element=scrollRef.current;
    if(element)setScrollTop(element.scrollTop);
  },[]);
  useEffect(()=>{
    const element=scrollRef.current;
    if(!element)return;
    const root=element.closest('.asi-ide') as HTMLElement|null;
    const update=()=>{
      setViewportHeight(Math.max(1,element.clientHeight||320));
      setRowHeight(root&&root.clientWidth<=720?56:30);
    };
    update();
    if(typeof ResizeObserver!=='undefined'){
      const observer=new ResizeObserver(update);
      observer.observe(element);
      if(root)observer.observe(root);
      return ()=>observer.disconnect();
    }
    window.addEventListener('resize',update);
    return ()=>window.removeEventListener('resize',update);
  },[]);
  const visible=useMemo(()=>workspaceTreeWindow(entries.length,scrollTop,viewportHeight,rowHeight),[entries.length,scrollTop,viewportHeight,rowHeight]);
  return <div ref={scrollRef} className="asi-tree-viewport" role="tree" aria-label="Workspace files"
    onScroll={onScroll} aria-rowcount={entries.length}>
    <div className="asi-tree" style={{'--asi-tree-height': `${visible.total}px`} as CSSProperties}>
      {entries.slice(visible.start,visible.end).map((entry,i)=>{
        const folder=entry.kind==='folder';
        const opened=expanded.has(entry.path);
        const previewKind=folder?null:mediaKindForPath(entry.displayName||displayPath(entry.path));
        const Icon=folder?(opened?FolderOpen:Folder):previewKind==='image'?FileImage:previewKind==='video'?FileVideo:previewKind==='audio'?FileAudio:previewKind==='pdf'?FileText:entry.language&&entry.language!=='text'?FileCode2:File;
        const rowStyle={
          '--asi-tree-row-height': `${rowHeight}px`,
          '--asi-tree-row-top': `${(visible.start+i)*rowHeight}px`,
          '--asi-tree-row-indent': `${12+workspaceParents(entry.path).length*14}px`,
        } as CSSProperties;
        return <div key={entry.path} className="asi-tree-row" role="none" style={rowStyle}>
          <button className="asi-tree-open" type="button" role="treeitem" data-kind={entry.kind}
            data-preview-kind={previewKind||undefined}
            aria-level={workspaceParents(entry.path).length+1}
            aria-posinset={visible.start+i+1} aria-setsize={entries.length}
            aria-current={!folder&&active===entry.path} data-opening={!folder&&openingPath===entry.path||undefined} aria-expanded={folder?opened:undefined}
            onClick={()=>folder?onFolder(entry.path):onFile(entry.path)}
            onContextMenu={event=>{event.preventDefault();onMenu(entry,{x:event.clientX,y:event.clientY});}}
            title={displayPath(entry.path)}>
            <span className="asi-tree-icon" aria-hidden="true"><Icon size={14} strokeWidth={1.7}/></span>
            <span className="asi-tree-name">{entry.displayName?.trim() || displayPath(entry.path).split('/').filter(Boolean).pop() || displayPath(entry.path)}</span>
          </button>
          <button className="asi-tree-menu" type="button" aria-label={`Actions for ${displayPath(entry.path)}`}
            title={`Actions for ${displayPath(entry.path)}`}
            onClick={event=>{event.stopPropagation();const rect=event.currentTarget.getBoundingClientRect();onMenu(entry,{x:rect.right-8,y:rect.bottom-2});}}>
            <MoreHorizontal size={15}/>
          </button>
        </div>;
      })}
    </div>
  </div>;
}
