import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const settingsDir = fileURLToPath(new URL("../frontend/src/components/settings/", import.meta.url));
const contracts = fileURLToPath(new URL("../../../packages/agentsam-settings/src/contracts/index.ts", import.meta.url));
const artifact = await build({
  stdin: {
    contents: 'export * from "./localStudioSettingsManifest"; export * from "./settingsPaneLabel";',
    resolveDir: settingsDir,
    loader: "ts",
  },
  alias: { "@inneranimalmedia/agentsam-settings/contracts": contracts },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const {
  localStudioSettingsManifest,
  normalizeSettingsUnit,
  normalizeSettingsView,
  settingsPaneLabel,
} = await import("data:text/javascript;base64," + Buffer.from(artifact.outputFiles[0].contents).toString("base64"));

test("the settings rail groups existing capabilities by responsibility without dropping routes", () => {
  const groups = Object.groupBy(localStudioSettingsManifest.units, (unit) => unit.group);
  assert.deepEqual(
    Object.fromEntries(Object.entries(groups).map(([name, units]) => [name, units.map((unit) => unit.id)])),
    {
      Account: ["general", "usage", "notifications", "connections"],
      Workspace: ["design", "themes", "storage"],
      AgentSam: ["customize", "agents"],
      "Trust & credentials": ["keys"],
      Developer: ["codebase", "docs"],
      "Infrastructure & operations": ["network", "runtime", "operations"],
    },
  );
  for (const unit of localStudioSettingsManifest.units) {
    assert.equal(normalizeSettingsUnit(unit.id), unit.id);
    for (const view of unit.views ?? []) {
      assert.equal(normalizeSettingsView(unit.id, view.id), view.id);
      assert.equal(settingsPaneLabel(unit.id, view.id), view.label);
    }
  }
});

test("historical integration and panels links resolve to the same labels and views as canonical links", () => {
  assert.equal(normalizeSettingsUnit("integrations"), "customize");
  assert.equal(normalizeSettingsUnit("git-prs"), "customize");
  assert.equal(normalizeSettingsUnit("connections"), "connections");
  assert.equal(normalizeSettingsView("connections", "computers"), "computers");
  assert.equal(normalizeSettingsView("integrations"), "plugins");
  assert.equal(settingsPaneLabel("integrations"), "Plugins");
  assert.equal(normalizeSettingsView("customize", "panels"), "apps");
  assert.equal(settingsPaneLabel("customize", "panels"), "Apps");
});

test("unrecognized settings and views never create new capabilities", () => {
  assert.equal(normalizeSettingsUnit("does-not-exist"), "general");
  assert.equal(normalizeSettingsView("keys", "plugins"), undefined);
  assert.equal(normalizeSettingsView("runtime", "email"), undefined);
  assert.equal(settingsPaneLabel("keys", "plugins"), "Keys & Secrets");
  assert.equal(settingsPaneLabel("does-not-exist"), "Settings");
});
