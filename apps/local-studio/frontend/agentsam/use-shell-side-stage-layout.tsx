import { useEffect, useRef, useState } from 'react';
import { SplitHandle } from '@/components/shell/split-handle';
import { useWorkStore } from '@/lib/work/store';

type SideDock = 'left' | 'right';

/** Owns desktop Side Stage sizing, focus, persistence, and compact-mode rules. */
export function useShellSideStageLayout(compactViewport: boolean) {
  const sideOpen = useWorkStore(state => state.sideOpen);
  const sideFocused = useWorkStore(state => state.sideFocused);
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

  const stageRef = useRef<HTMLDivElement>(null);
  const requestedStageWidth = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (compactViewport && sideOpen) setSideOpen(false);
    if (compactViewport && sideFocused) setSideFocused(false);
  }, [compactViewport, sideOpen, sideFocused, setSideOpen, setSideFocused]);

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

  const splitMax = () => Math.max(260, (stageRef.current?.clientWidth ?? 900) - 344);

  const resizeSideStage = (delta: number) => {
    const max = splitMax();
    if (useWorkStore.getState().sideFocused) {
      if (delta >= 0) return;
      useWorkStore.getState().setSideFocused(false);
      requestedStageWidth.current = max;
    }
    const requested = Math.max(
      260,
      (requestedStageWidth.current ?? Math.min(globalAssistantWidth, max)) + delta,
    );
    requestedStageWidth.current = requested;
    setGlobalAssistantWidth(Math.min(max, requested));
  };

  const finishSideStageResize = () => {
    const requested = requestedStageWidth.current;
    requestedStageWidth.current = undefined;
    if (requested !== undefined && requested > splitMax() + 36) setSideFocused(true);
  };

  const toggleSideStageFocus = () => {
    requestedStageWidth.current = undefined;
    if (sideFocused) setGlobalAssistantWidth(width => Math.min(width, splitMax()));
    setSideFocused(!sideFocused);
  };

  const stageSeparator = (dock: SideDock) => (
    <SplitHandle
      label={sideFocused ? 'Restore layout' : 'Resize Side Stage'}
      value={sideFocused ? undefined : globalAssistantWidth}
      min={260}
      max={splitMax()}
      onDrag={delta => resizeSideStage(dock === 'left' ? delta : -delta)}
      onDragEnd={finishSideStageResize}
      onDoubleClick={toggleSideStageFocus}
    />
  );

  return {
    stageRef,
    globalAssistantWidth,
    globalAssistantFocused: sideFocused,
    stageSeparator,
    toggleSideStageFocus,
  };
}
