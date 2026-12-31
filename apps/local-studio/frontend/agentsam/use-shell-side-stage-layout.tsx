import { useEffect, useRef, useState } from 'react';
import { SplitHandle } from '@/components/shell/split-handle';
import { isCompactPreviewKind } from '@/lib/work/document-preview';
import { useWorkStore } from '@/lib/work/store';
import { clampSideStageWidth, sideStageBounds } from '@/lib/work/side-stage-layout';

type SideDock = 'left' | 'right';

/** Owns desktop Side Stage sizing, focus, persistence, and compact-mode rules. */
export function useShellSideStageLayout(compactViewport: boolean) {
  const sideOpen = useWorkStore(state => state.sideOpen);
  const sideFocused = useWorkStore(state => state.sideFocused);
  const sideTabs = useWorkStore(state => state.sideTabs);
  const activeSideTabId = useWorkStore(state => state.activeSideTabId);
  const activeSideTab = activeSideTabId ? sideTabs.find(tab => tab.id === activeSideTabId) : sideTabs[0];
  const filesWorkspaceActive = activeSideTab?.kind === "files";
  const workSurface = useWorkStore(state => state.workSurface);
  const setSideOpen = useWorkStore(state => state.setSideOpen);
  const setSideFocused = useWorkStore(state => state.setSideFocused);
  const setWorkSurface = useWorkStore(state => state.setWorkSurface);

  const [globalAssistantWidth, setGlobalAssistantWidth] = useState(() => {
    if (typeof window === 'undefined') return 390;
    try {
      const stored = Number(localStorage.getItem('agentsam.studio.agentPanelWidth'));
      return Number.isFinite(stored) && stored >= 260 && stored <= 5120 ? stored : 390;
    } catch {
      return 390;
    }
  });

  const [filesWorkspaceWidth, setFilesWorkspaceWidth] = useState(768);
  const [filesWorkspaceWidthReady, setFilesWorkspaceWidthReady] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const requestedStageWidth = useRef<number | undefined>(undefined);
  const resizeStartWidth = useRef<number | undefined>(undefined);
  const [stageWidth, setStageWidth] = useState(() => typeof window === "undefined" ? 900 : window.innerWidth - 48);

  // The viewport may stay unchanged while the user resizes the navigation.
  // Observe the actual split container, not just the browser window.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => setStageWidth(stage.clientWidth);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(stage);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, []);

  useEffect(() => {
    if (compactViewport && sideOpen && !isCompactPreviewKind(activeSideTab?.kind)) setSideOpen(false);
    if (compactViewport && sideFocused) setSideFocused(false);
  }, [activeSideTab?.kind, compactViewport, sideOpen, sideFocused, setSideOpen, setSideFocused]);

  useEffect(() => {
    if (compactViewport && workSurface !== 'chat') setWorkSurface('chat');
  }, [compactViewport, workSurface, setWorkSurface]);

  useEffect(() => {
    try {
      localStorage.setItem('agentsam.studio.agentPanelWidth', String(globalAssistantWidth));
    } catch {
      // Layout remains usable when storage is unavailable.
    }
  }, [globalAssistantWidth]);

  useEffect(() => {
    const fallback = Math.max(420, Math.min(960, Math.round(window.innerWidth * 0.5)));
    try {
      const stored = Number(localStorage.getItem("agentsam.studio.filesPanelWidth"));
      if (Number.isFinite(stored) && stored >= 420 && stored <= 5120) setFilesWorkspaceWidth(stored);
      else setFilesWorkspaceWidth(fallback);
    } catch {
      setFilesWorkspaceWidth(fallback);
    }
    setFilesWorkspaceWidthReady(true);
  }, []);

  useEffect(() => {
    if (!filesWorkspaceWidthReady) return;
    try {
      localStorage.setItem("agentsam.studio.filesPanelWidth", String(filesWorkspaceWidth));
    } catch {
      // Layout remains usable when storage is unavailable.
    }
  }, [filesWorkspaceWidth, filesWorkspaceWidthReady]);

  const requestedWidth = filesWorkspaceActive ? filesWorkspaceWidth : globalAssistantWidth;
  const preferredMinimum = filesWorkspaceActive ? 420 : 260;
  const bounds = sideStageBounds(stageWidth, preferredMinimum);
  const currentBounds = () => sideStageBounds(stageRef.current?.clientWidth ?? stageWidth, preferredMinimum);
  const sideStageWidth = clampSideStageWidth(requestedWidth, bounds);
  const setRequestedWidth = (width: number) => {
    if (filesWorkspaceActive) setFilesWorkspaceWidth(width);
    else setGlobalAssistantWidth(width);
  };

  const resizeSideStage = (delta: number) => {
    const current = currentBounds();
    if (resizeStartWidth.current === undefined) resizeStartWidth.current = requestedWidth;
    if (useWorkStore.getState().sideFocused) {
      if (delta >= 0) return;
      useWorkStore.getState().setSideFocused(false);
      requestedStageWidth.current = current.max;
    }
    const requested = Math.max(current.min, (requestedStageWidth.current ?? clampSideStageWidth(requestedWidth, current)) + delta);
    requestedStageWidth.current = requested;
    // Temporarily narrow containers must not overwrite the user's normal
    // preferred width merely by reflowing.
    setRequestedWidth(Math.max(preferredMinimum, clampSideStageWidth(requested, current)));
  };

  const finishSideStageResize = () => {
    const requested = requestedStageWidth.current;
    const start = resizeStartWidth.current;
    requestedStageWidth.current = undefined;
    resizeStartWidth.current = undefined;
    if (requested !== undefined && requested > currentBounds().max + 36) {
      // A drag into fullscreen is a view transition, not a permanent width
      // change. Restore the last split width when fullscreen is exited.
      if (start !== undefined) setRequestedWidth(start);
      setSideFocused(true);
    }
  };

  const toggleSideStageFocus = () => {
    requestedStageWidth.current = undefined;
    resizeStartWidth.current = undefined;
    setSideFocused(!sideFocused);
  };

  const stageSeparator = (dock: SideDock) => (
    <SplitHandle
      label={sideFocused ? 'Restore layout' : 'Resize Side Stage'}
      value={sideFocused ? undefined : sideStageWidth}
      min={bounds.min}
      max={bounds.max}
      onDrag={delta => resizeSideStage(dock === 'left' ? delta : -delta)}
      onDragEnd={finishSideStageResize}
      onDoubleClick={toggleSideStageFocus}
    />
  );

  return {
    stageRef,
    sideStageWidth,
    globalAssistantFocused: sideFocused,
    stageSeparator,
    toggleSideStageFocus,
  };
}
