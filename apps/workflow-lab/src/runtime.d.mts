import type { WorkflowGraph, WorkflowRunStep, WorkflowRunSummary, WorkflowValidationResult } from "../../../packages/agentsam-workbench/dist/workflows/types.js";
export function slugifyWorkflowKey(value: string): string;
export function createBlankWorkflow(name?: string): WorkflowGraph;
export function validateLocalWorkflow(graph: WorkflowGraph, options?: { forActivation?: boolean }): WorkflowValidationResult;
export function simulateWorkflow(graph: WorkflowGraph, input?: Record<string, unknown>): {
  summary: WorkflowRunSummary;
  steps: WorkflowRunStep[];
  trace: Array<{ nodeKey: string; kind: string; title: string }>;
  note: string;
};
