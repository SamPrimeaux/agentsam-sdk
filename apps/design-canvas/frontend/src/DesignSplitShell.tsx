import { createContext, useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { MessageSquare, PanelLeft, PanelLeftClose, Maximize2, LayoutPanelLeft } from 'lucide-react';
import type { DesignWorkspaceSnapshot } from '@inneranimalmedia/agentsam-contracts';
import './design-split-shell.css';

/** Lets the app supply the full-canvas floating composer without threading a prop through every editor. */
export const ShellExtrasContext = createContext<{ floatingComposer?: ReactNode }>({});

export type DesignSplitShellProps = {
  /** Left side of the second row (page / artboard selector). */
  pageBar?: ReactNode;
  /** Right side of the second row (editing actions). */
  pageActions?: ReactNode;
  /** Pinned to the stage's bottom-right corner (zoom). */
  overlay?: ReactNode;
  snapshot: DesignWorkspaceSnapshot;
  children: ReactNode;
  leading?: ReactNode;
  commands?: ReactNode;
  documentActions?: ReactNode;
  explorer?: ReactNode;
  inspector?: ReactNode;
  inspectorSheetOpen?: boolean;
  onInspectorSheetDismiss?: () => void;
  /** Conversation pane. The shell always shows a chat pane when one is supplied. */
  assistant?: ReactNode;
  assistantOpen?: boolean;
  onAssistantOpenChange?: (open: boolean) => void;
  stageLabel?: string;
  className?: string;
  // Accepted for call-site compatibility with the previous frame; the split divider replaces docking.
  assistantDock?: 'left' | 'right';
  onAssistantDockChange?: (dock: 'left' | 'right') => void;
  status?: ReactNode;
};

const DEFAULT_RATIO = 0.34;
const SNAP = 0.1;
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/**
 * One fully flexible split: the divider moves anywhere from full-width chat (ratio 1)
 * to full-width canvas (ratio 0). Dragging near either edge snaps to that mode.
 */
export function DesignSplitShell({ pageBar, pageActions, overlay, snapshot, children, leading, commands, documentActions, explorer, inspector, inspectorSheetOpen = false, onInspectorSheetDismiss, assistant, assistantOpen, onAssistantOpenChange, stageLabel = 'Design workspace', className = '' }: DesignSplitShellProps) {
  const storeKey = 'dsx.split.v1.' + snapshot.resource.appId;
  const [ratio, setRatio] = useState<number>(() => {
    // Always open as chat + canvas, like Claude. Only a deliberate split position is remembered; a hidden or full-width chat never sticks.
    try { const stored = localStorage.getItem(storeKey); const raw = Number(stored); return stored !== null && Number.isFinite(raw) && raw >= 0.2 && raw <= 0.6 ? raw : DEFAULT_RATIO; } catch { return DEFAULT_RATIO; }
  });
  const [dragging, setDragging] = useState(false);
  const [mobilePane, setMobilePane] = useState<'chat' | 'canvas'>('canvas');
  const shell = useRef<HTMLElement>(null);
  const extras = useContext(ShellExtrasContext);
  const [explorerOpen, setExplorerOpen] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 1000px)').matches);
  const hasChat = Boolean(assistant);
  const effective = !hasChat ? 0 : assistantOpen === false ? 0 : ratio;

  useEffect(() => { if (ratio < 0.2 || ratio > 0.6) return; try { localStorage.setItem(storeKey, String(ratio)); } catch { /* non-fatal */ } }, [storeKey, ratio]);
  useEffect(() => { if (inspectorSheetOpen) setMobilePane('canvas'); }, [inspectorSheetOpen]);

  const set = useCallback((next: number) => { setRatio(next); onAssistantOpenChange?.(next > 0); }, [onAssistantOpenChange]);
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const box = shell.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return;
    const r = (event.clientX - box.left) / box.width;
    set(r < SNAP ? 0 : r > 1 - SNAP ? 1 : clamp(r));
  };
  const keys = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.03;
    if (event.key === 'ArrowLeft') { event.preventDefault(); set(clamp(effective - step)); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); set(clamp(effective + step)); }
    else if (event.key === 'Home') { event.preventDefault(); set(0); }
    else if (event.key === 'End') { event.preventDefault(); set(1); }
    else if (event.key === 'Enter') { event.preventDefault(); set(DEFAULT_RATIO); }
  };

  const chatOnly = hasChat && effective >= 1, canvasOnly = effective <= 0;
  const status = snapshot.status !== 'ready' ? snapshot.status : snapshot.dirty ? 'Unsaved changes' : 'Saved';

  return (
    <section ref={shell} className={'dsx-shell ' + className} data-dragging={dragging || undefined} data-mode={chatOnly ? 'chat' : canvasOnly ? 'canvas' : 'split'} data-mobile={mobilePane} aria-label={stageLabel} style={{ ['--dsx-chat' as string]: (effective * 100) + '%' }}>
      {hasChat && !canvasOnly ? (
        <aside className="dsx-chat" aria-label="AgentSam conversation">
          <header className="dsx-chat-head">
            <div className="dsx-chat-lead">{leading}</div>
            <div className="dsx-chat-tools">
              {!chatOnly ? <button type="button" className="dsx-icon" title="Chat fills the workspace" aria-label="Expand chat" onClick={() => set(1)}><Maximize2 size={15} /></button> : <button type="button" className="dsx-icon" title="Show canvas" aria-label="Show canvas" onClick={() => set(DEFAULT_RATIO)}><LayoutPanelLeft size={15} /></button>}
              <button type="button" className="dsx-icon" title="Hide chat" aria-label="Hide chat" onClick={() => set(0)}><PanelLeftClose size={15} /></button>
            </div>
          </header>
          <div className="dsx-chat-body">{assistant}</div>
        </aside>
      ) : null}

      {hasChat && !chatOnly && !canvasOnly ? (
        <div className="dsx-divider" role="separator" aria-orientation="vertical" aria-label="Resize chat and canvas" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(effective * 100)} tabIndex={0} title="Drag to resize · double-click to reset · Home/End to fill"
          onPointerDown={event => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); setDragging(true); }}
          onPointerMove={move}
          onPointerUp={() => setDragging(false)} onPointerCancel={() => setDragging(false)} onLostPointerCapture={() => setDragging(false)}
          onDoubleClick={() => set(DEFAULT_RATIO)} onKeyDown={keys}><i /></div>
      ) : null}

      {!chatOnly ? (
        <div className="dsx-canvas">
          <header className="dsx-canvas-head">
            <div className="dsx-canvas-title">
              {!hasChat ? <div className="dsx-chat-lead">{leading}</div> : null}
              {explorer ? <button type="button" className={'dsx-icon' + (explorerOpen ? ' on' : '')} aria-pressed={explorerOpen} aria-label={explorerOpen ? 'Hide structure' : 'Show structure'} title="Structure" onClick={() => setExplorerOpen(v => !v)}><PanelLeft size={16} /></button> : null}
              <strong title={snapshot.resource.title}>{snapshot.resource.title}</strong>
              <span className="dsx-status">{status}</span>
            </div>
            <div className="dsx-canvas-actions">
              {documentActions}
              {hasChat && canvasOnly ? <button type="button" className="dsx-show-chat" onClick={() => set(DEFAULT_RATIO)}><MessageSquare size={14} /> Show chat</button> : null}
            </div>
          </header>
          {pageBar || pageActions ? <div className="dsx-page-row"><div className="dsx-page-left">{pageBar}</div><div className="dsx-page-right">{pageActions}</div></div>
            : commands ? <div className="dsx-canvas-commands">{commands}</div> : null}
          <div className="dsx-canvas-main">
            {explorer && explorerOpen ? <aside className="dsx-explorer" aria-label="Document structure">{explorer}</aside> : null}
            <main className="dsx-stage" aria-label={stageLabel}>
              {children}
              {overlay ? <div className="dsx-overlay">{overlay}</div> : null}
              {hasChat && canvasOnly && extras.floatingComposer ? <div className="dsx-floating-composer">{extras.floatingComposer}</div> : null}
            </main>
            {inspector ? <aside className="dsx-inspector" aria-label="Selected object properties">
              {inspectorSheetOpen && onInspectorSheetDismiss ? <button type="button" className="dsx-sheet-close" aria-label="Close properties" onClick={onInspectorSheetDismiss}>Done</button> : null}
              {inspector}
            </aside> : null}
          </div>
        </div>
      ) : null}

      {hasChat ? <div className="dsx-mobile-switch" role="tablist" aria-label="Workspace panels">
        <button type="button" role="tab" aria-selected={mobilePane === 'chat'} onClick={() => { setMobilePane('chat'); set(1); }}>Chat</button>
        <button type="button" role="tab" aria-selected={mobilePane === 'canvas'} onClick={() => { setMobilePane('canvas'); set(0); }}>Canvas</button>
      </div> : null}
    </section>
  );
}
