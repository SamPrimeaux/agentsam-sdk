import type { CompanionState } from './companions';

export type CompanionStatusSignal =
  | { type: 'work-started' }
  | { type: 'runtime-idle' }
  | { type: 'tests-passed'; message?: string }
  | { type: 'syntax-warning'; message?: string }
  | { type: 'blocked'; message?: string }
  | { type: 'state'; state: CompanionState; message?: string };

export type CompanionHandoffSignal = {
  fromId: string;
  toId: string;
  context?: 'strategy-to-execution' | 'review-to-repair' | 'custom';
  message?: string;
};

export function emitCompanionStatus(signal: CompanionStatusSignal): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<CompanionStatusSignal>('agentsam:companion:status', { detail: signal }));
}

export function emitCompanionHandoff(signal: CompanionHandoffSignal): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<CompanionHandoffSignal>('agentsam:companion:handoff', { detail: signal }));
}

export function motionForScene(scene: {status: string; dominantSemantic: string}, initial = false): CompanionStatusSignal | null {
  // The runtime retains terminal scenes. Reopening a thread must not replay them.
  if (initial && ['error', 'success'].includes(scene.status)) return null;
  switch (scene.status) {
    case 'error': return { type: 'blocked' };
    case 'success': return { type: 'state', state: 'success', message: 'Turn complete' };
    case 'waiting': return { type: 'state', state: 'waiting' };
    case 'running':
      if (scene.dominantSemantic === 'waiting_external') return { type: 'state', state: 'waiting' };
      if (['reading', 'context_loading', 'preflight'].includes(scene.dominantSemantic)) return { type: 'state', state: 'thinking' };
      return { type: 'work-started' };
    default: return { type: 'runtime-idle' };
  }
}

export function motionForSignal(signal: CompanionStatusSignal) {
  const defaults = {
    'work-started': 'working', 'runtime-idle': 'idle', 'tests-passed': 'success',
    'syntax-warning': 'attention', blocked: 'error',
  };
  const state = signal.type === 'state' ? signal.state : defaults[signal.type];
  const labels: Record<string,string> = {
    working: 'Working alongside you', success: 'Turn complete', attention: 'A warning needs a look',
    error: 'Something needs attention', waiting: 'Waiting for a response', thinking: 'Thinking',
  };
  const message = ('message' in signal && signal.message) ||
    (signal.type === 'tests-passed' ? 'Tests passed' : labels[state] || 'Keeping watch');
  return { state, message };
}
