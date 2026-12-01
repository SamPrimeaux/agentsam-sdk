import { useSyncExternalStore } from 'react';

/**
 * Run state for the on-canvas agent cursor. Any host (or the app itself) drives it with
 * start / point / touch / end, or with a window event so no import is needed:
 *   window.dispatchEvent(new CustomEvent('primetech:agent', { detail: { type: 'start' | 'point' | 'touch' | 'end', target?, label? } }))
 * A run with no heartbeat for WATCHDOG_MS ends itself, so a dropped host can never leave the cursor stuck.
 */
export type AgentActivity = { phase: 'idle' | 'working'; label: string; target: string | null; runId: number };

const WATCHDOG_MS = 60_000;
let state: AgentActivity = { phase: 'idle', label: '', target: null, runId: 0 };
let beat = 0;
let dog: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();
const set = (next: Partial<AgentActivity>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()); };
const stopDog = () => { if (dog) { clearInterval(dog); dog = null; } };

export const agentActivity = {
  get: () => state,
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  start(label = 'AgentSam is working…') {
    beat = Date.now();
    set({ phase: 'working', label, target: null, runId: state.runId + 1 });
    stopDog();
    dog = setInterval(() => { if (Date.now() - beat > WATCHDOG_MS) agentActivity.end(); }, 5000);
  },
  /** Move the cursor to the control marked data-agent-target="<id>" and say what it is doing there. */
  point(target: string | null, label?: string) { beat = Date.now(); set({ target, label: label ?? state.label }); },
  touch() { beat = Date.now(); },
  end() { stopDog(); set({ phase: 'idle', target: null, label: '' }); },
};

export function useAgentActivity(): AgentActivity { return useSyncExternalStore(agentActivity.subscribe, agentActivity.get, agentActivity.get); }

type AgentEventDetail = { type?: string; target?: string | null; label?: string };
if (typeof window !== 'undefined' && !(window as unknown as { __ptAgentBridge?: boolean }).__ptAgentBridge) {
  (window as unknown as { __ptAgentBridge?: boolean }).__ptAgentBridge = true;
  window.addEventListener('primetech:agent', event => {
    const detail = ((event as CustomEvent<AgentEventDetail>).detail || {}) as AgentEventDetail;
    if (detail.type === 'start') agentActivity.start(detail.label);
    else if (detail.type === 'point') agentActivity.point(detail.target ?? null, detail.label);
    else if (detail.type === 'touch') agentActivity.touch();
    else if (detail.type === 'end') agentActivity.end();
  });
}
