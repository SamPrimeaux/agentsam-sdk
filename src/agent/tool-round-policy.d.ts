export const RUN_MODE_BUDGETS: Readonly<{
  quick: 8;
  interactive: 32;
  agent: 128;
  long: 512;
}>;
export const DEFAULT_NO_PROGRESS_LIMIT: 4;
export interface ToolRoundBudgetOptions {
  runMode?: string;
  maxToolRounds?: number;
  maxNoProgressRounds?: number;
}
export interface ToolRoundBudget {
  readonly maxToolRounds: number;
  readonly maxNoProgressRounds: number;
}
export interface ToolRoundGuard extends ToolRoundBudget {
  readonly rounds: number;
  beginRound(): number;
  observeRoundSignature(signature: string): void;
}
export function resolveToolRoundBudget(options?: ToolRoundBudgetOptions): ToolRoundBudget;
export function createToolRoundGuard(options?: ToolRoundBudgetOptions): ToolRoundGuard;
