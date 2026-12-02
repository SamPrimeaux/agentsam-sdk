/** Source-owned actions for the Ask AgentSam launcher widget. Destinations stay host-owned. */
export const ASK_AGENTSAM_LAUNCH_EVENT = 'agentsam:composer-launch';

export type AskAgentSamActionId = 'camera' | 'voice' | 'code' | 'photos';
export type AskAgentSamTarget = 'chat' | AskAgentSamActionId;

export interface AskAgentSamAction {
  readonly id: AskAgentSamActionId;
  readonly label: string;
  readonly icon: 'camera' | 'audio-lines' | 'code' | 'image';
}

export const ASK_AGENTSAM_ACTIONS: readonly AskAgentSamAction[] = Object.freeze([
  Object.freeze({ id: 'camera', label: 'Take a photo', icon: 'camera' } as const),
  Object.freeze({ id: 'voice', label: 'Start voice', icon: 'audio-lines' } as const),
  Object.freeze({ id: 'code', label: 'Open Code', icon: 'code' } as const),
  Object.freeze({ id: 'photos', label: 'Choose photos', icon: 'image' } as const),
]);

export interface AskAgentSamHost {
  /** Open the full AgentSam experience already set up for the chosen input. */
  launch(target: AskAgentSamTarget): void;
  /** URL of the AgentSam mark; tinted from the surrounding theme color via CSS mask. */
  markSrc?: string;
}
