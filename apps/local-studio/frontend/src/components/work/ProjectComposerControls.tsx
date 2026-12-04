import { ModelSelect } from "@/components/workbench/model-select";
import { RunModeSelect } from "@/components/workbench/run-mode-select";
import { defaultRunModeForTarget, useWorkStore } from "@/lib/work/store";

/**
 * Reuse Local Studio's real, account-aware model inventory and run-mode
 * controls inside the portable Work project composer.
 */
export function ProjectComposerControls() {
  const runModes = useWorkStore((state) => state.runModes);
  const setRunMode = useWorkStore((state) => state.setRunMode);
  const targetId = "__project_composer__";
  const runMode = runModes[targetId] ?? defaultRunModeForTarget("chat");

  return (
    <div className="aw-project-host-composer-controls" aria-label="Session settings">
      <ModelSelect gauge workStyle />
      <RunModeSelect value={runMode} onChange={(next) => setRunMode(targetId, next)} />
    </div>
  );
}
