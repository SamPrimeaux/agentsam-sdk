import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { localStudioRuntimeVisuals } from '@/lib/runtime-visuals/local-studio-runtime';
import { useWorkStore } from '@/lib/work/store';
import { emitTauriEvent, isPackagedDesktop } from '@/lib/desktop/tauri';
import { useActiveCompanion } from './CompanionContext';
import { motionForScene, motionForSignal, type CompanionStatusSignal } from './companion-events';
import { workstations } from './workstations.generated';

type Motion = { surface?: string; state: string; message: string };
const MotionContext = createContext<Motion | null>(null);

export function useCompanionMotion() {
  return useContext(MotionContext);
}

/** One subscription per shell. Execution and progress stay owned by the runtime scene. */
export function CompanionMotionProvider({ children }: { children: ReactNode }) {
  const surface = useWorkStore(s => (s.activeApplication === 'code' ? s.activeCodeSessionId : s.activeChatId) || undefined);
  const streaming = useWorkStore(s => !!surface && s.streamingIds.includes(surface));
  const companion = useActiveCompanion();
  const [reaction, setReaction] = useState<Motion | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    setReaction(null);
    const apply = (signal: CompanionStatusSignal) => {
      const motion = motionForSignal(signal);
      window.clearTimeout(timer);
      setReaction(motion.state === 'idle' ? null : { surface, ...motion });
      if (['error', 'success', 'attention'].includes(motion.state)) {
        const clips = workstations[companion.id]?.states || {};
        const clip = Object.values(clips).find(c => c.reactsTo === motion.state) || clips[motion.state];
        const duration = clip?.plays ? clip.durationMs.reduce((a,b) => a+b, 0) * clip.plays : 0;
        timer = window.setTimeout(() => setReaction(null), Math.max(3200, duration));
      }
    };
    const onStatus = (event: Event) => {
      const signal = (event as CustomEvent<CompanionStatusSignal>).detail;
      if (signal) apply(signal);
    };
    window.addEventListener('agentsam:companion:status', onStatus);
    let initial = true;
    const unsubscribe = surface && localStudioRuntimeVisuals.controllerFor(surface).subscribe(scene => {
      const signal = motionForScene(scene, initial);
      initial = false;
      if (signal) apply(signal);
    });
    return () => {
      if (unsubscribe) unsubscribe();
      window.clearTimeout(timer);
      window.removeEventListener('agentsam:companion:status', onStatus);
    };
  }, [surface, companion.id]);
  const motion = reaction && reaction.surface === surface ? reaction : {
    surface, state: streaming ? 'working' : 'idle', message: streaming ? 'Working alongside you' : 'Keeping watch',
  };
  useEffect(() => {
    if (isPackagedDesktop()) void emitTauriEvent('agentsam:pet:state', { state: motion.state }).catch(() => {});
  }, [motion.state]);
  return <MotionContext.Provider value={motion}>{children}</MotionContext.Provider>;
}
