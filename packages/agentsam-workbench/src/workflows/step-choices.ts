import type { WorkflowCapabilityOption, WorkflowGraphNode, WorkflowNodeKind, WorkflowToolOption } from './types';

export type WorkflowStepChoice = {
  id: string;
  kind: WorkflowNodeKind;
  label: string;
  hint: string;
  group: 'Common steps' | 'Logic' | 'Connected actions';
  bind?: Partial<Pick<WorkflowGraphNode, 'resolutionMode' | 'capabilityKey' | 'pinnedToolId' | 'config'>>;
  disabled?: boolean;
};

const common: WorkflowStepChoice[] = [
  { id: 'ask', kind: 'agent', label: 'Ask AgentSam', hint: 'Summarize, compare, or prepare something for review.', group: 'Common steps' },
  { id: 'email-draft', kind: 'agent', label: 'Draft an email', hint: 'Write an email for review. Does not send it.', group: 'Common steps' },
  { id: 'approval', kind: 'approval', label: 'Request approval', hint: 'Wait for someone to review and approve the next action.', group: 'Common steps' },
  { id: 'output', kind: 'output', label: 'Return a result', hint: 'Choose what this workflow should hand back.', group: 'Common steps' },
  { id: 'branch', kind: 'branch', label: 'Choose a path', hint: 'Continue in different ways depending on a condition.', group: 'Logic' },
  { id: 'parallel', kind: 'parallel', label: 'Do steps in parallel', hint: 'Parallel execution is not available in the hosted runner yet.', group: 'Logic', disabled: true },
  { id: 'join', kind: 'join', label: 'Wait for all paths', hint: 'Join steps are not available in the hosted runner yet.', group: 'Logic', disabled: true },
];

export function workflowStepChoices(capabilities: WorkflowCapabilityOption[], tools: WorkflowToolOption[]): WorkflowStepChoice[] {
  const actions: WorkflowStepChoice[] = [
    ...capabilities.map(option => ({
      id: 'capability:' + option.key,
      kind: 'action' as const,
      label: option.label,
      hint: option.ready === false ? 'Not available in this workspace.' : option.description || 'Use a connected action.',
      group: 'Connected actions' as const,
      disabled: option.ready === false,
      bind: { resolutionMode: 'routed' as const, capabilityKey: option.key, pinnedToolId: null },
    })),
    ...tools.map(option => ({
      id: 'tool:' + option.id,
      kind: 'action' as const,
      label: option.label,
      hint: option.ready === false || !option.capabilityKey ? 'Not available in this workspace.' : option.description || 'Use a connected app to complete this step.',
      group: 'Connected actions' as const,
      disabled: option.ready === false || !option.capabilityKey,
      bind: { resolutionMode: 'pinned' as const, capabilityKey: option.capabilityKey, pinnedToolId: option.id,
        ...(option.requiresApproval === true ? { config: { requires_approval: true } } : {}) },
    })),
  ];
  return [...common, ...actions];
}
