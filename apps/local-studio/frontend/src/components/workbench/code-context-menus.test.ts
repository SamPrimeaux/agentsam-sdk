import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Regression (live 2026-12-22): the three Code composer menus did not
// communicate. "This computer" was a static, unclickable chip; the branch
// menu dead-ended with "Connect this browser to your computer first" and no
// repair, even with a workspace selected (selection is a saved record;
// pairing is per-browser). Create-branch stayed visible while it would fail
// the same way.
const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

test("machine chip is a real menu with live pairing status and repair", () => {
  const workspace = read("./code-workspace.tsx");
  assert.match(workspace, /<CodeMachinePicker/);
  assert.doesNotMatch(workspace, /code-workspace__runtime-chip" title="AgentSam local host/);
  const picker = read("./code-machine-picker.tsx");
  assert.match(picker, /probeAgentsamd\(\)/);
  assert.match(picker, /requestAgentsamdPairing\(\)/);
  assert.match(picker, /listMachines\(\)/);
  // No fake remote switch for a local folder.
  assert.match(picker, /connect a workspace on\s*\n?\s*that machine to run Code there/);
});

test("branch menu repairs pairing inline instead of dead-ending", () => {
  const branch = read("./code-branch-picker.tsx");
  assert.match(branch, /agentsamd_pairing_required/);
  assert.match(branch, /Pair this browser with this computer/);
  assert.match(branch, /pairAndReload/);
  assert.match(branch, /not inside a Git repository/);
  assert.match(branch, /canQuery && !error/);
});
