import { useEffect, useRef, useState } from 'react';
import { SplitHandle } from '@/components/shell/split-handle';
import { isCompactPreviewKind } from '@/lib/work/document-preview';
import { useWorkStore } from '@/lib/work/store';
import { resolveSideStageBounds } from '@/lib/work/side-stage-layout';

type SideDock = 'left' | 'right';

/** Owns desktop Side Stage sizing, focus, persistence, and compact-mode rules. */
export function useShellSideStageLayout(compactViewport: boolean, primaryTarget = 344) {
  const sideOpen = useWorkStore(state => state.sideOpen);
  const sideFocused = useWorkStore(state => state.sideFocused);
  const sideTabs = useWorkStore(state => state.sideTabs);
  const activeSideTabId = useWorkStore(state => state.activeSideTabId);
  const activeSideTab = sideTabs.find(tab => tab.id === activeSideTabId) ?? sideTabs[0];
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
  const [containerWidth, setContainerWidth] = useState(900);

  // The navigation rail, native chrome and split host can change independently
  // of window size. Re-measure the actual container on each such transition.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      if (stage.clientWidth > 0) setContainerWidth(stage.clientWidth);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(stage);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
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
  const bounds = resolveSideStageBounds(containerWidth, preferredMinimum, primaryTarget);
  const splitMax = () => resolveSideStageBounds(stageRef.current?.clientWidth || containerWidth, preferredMinimum, primaryTarget).max;
  const minimumWidth = bounds.min;
  const sideStageWidth = Math.max(minimumWidth, Math.min(requestedWidth, bounds.max));
  const setRequestedWidth = (width: number) => {
    if (filesWorkspaceActive) setFilesWorkspaceWidth(width);
    else setGlobalAssistantWidth(width);
  };

  const resizeSideStage = (delta: number) => {
    const max = splitMax();
    if (useWorkStore.getState().sideFocused) {
      if (delta >= 0) return;
      useWorkStore.getState().setSideFocused(false);
      requestedStageWidth.current = max;
    }
    const requested = Math.max(
      minimumWidth,
      (requestedStageWidth.current ?? Math.min(requestedWidth, max)) + delta,
    );
    requestedStageWidth.current = requested;
    setRequestedWidth(Math.min(max, requested));
  };

  const finishSideStageResize = () => {
    const requested = requestedStageWidth.current;
    requestedStageWidth.current = undefined;
    if (requested !== undefined && requested > splitMax() + 36) setSideFocused(true);
  };

  const toggleSideStageFocus = () => {
    requestedStageWidth.current = undefined;
    if (sideFocused) setRequestedWidth(Math.min(requestedWidth, splitMax()));
    setSideFocused(!sideFocused);
  };

  const stageSeparator = (dock: SideDock) => (
    <SplitHandle
      label={sideFocused ? 'Restore layout' : 'Resize Side Stage'}
      value={sideFocused ? undefined : sideStageWidth}
      min={minimumWidth}
      max={splitMax()}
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
