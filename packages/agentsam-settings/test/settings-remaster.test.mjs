import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8");

test("shared settings navigation is grouped and does not render breadcrumb or health chrome", async () => {
  const source = await read("../src/frontend/index.tsx");
  const shell = source.slice(source.indexOf("export function SettingsShell("), source.indexOf("export function SettingsSheet("));
  const layout = await read("../../../apps/local-studio/frontend/src/components/settings/SettingsLayout.tsx");
  assert.match(shell, /manifest\.units\.reduce/);
  assert.match(shell, /unit\.group/);
  assert.match(shell, /Settings sections/);
  assert.match(shell, /Close settings navigation/);
  assert.doesNotMatch(shell, /trail\.map/);
  assert.doesNotMatch(layout, /breadcrumbs|settings-breadcrumb-change/);
  assert.doesNotMatch(shell, /railStatus\.title|status\.detail/);
});

test("General settings is a navigable home, not a product-context status log", async () => {
  const source = await read("../src/frontend/index.tsx");
  const manifest = await read("../../../apps/local-studio/frontend/src/components/settings/localStudioSettingsManifest.ts");
  const general = source.slice(source.indexOf("function GeneralView("), source.indexOf("export { readShellAppearancePreference"));
  assert.match(manifest, /group: "Account"/);
  assert.match(manifest, /\{ id: "overview", label: "Overview" \}/);
  assert.match(manifest, /\{ id: "account", label: "Account" \}/);
  assert.match(manifest, /\{ id: "preferences", label: "Preferences" \}/);
  assert.match(general, /view === "account"/);
  assert.match(general, /view === "preferences"/);
  assert.match(general, /host\.account\.readAccount\(\)/);
  assert.match(general, /<SettingsAccountPanel host=\{host\.account\}/);
  assert.match(general, /SettingsHomeRow/);
  assert.match(general, /onViewChange\("overview"\)/);
  assert.doesNotMatch(general, /Product context|Current authenticated account and runtime/);
  assert.doesNotMatch(general, /Dark\/light accents no longer override/);
});

test("agent identity keeps companion preview and simple selection inside the profile", async () => {
  const profile = await read("../src/frontend/agent-identity-surface.tsx");
  const settingsHost = await read("../../../apps/local-studio/frontend/src/components/settings/LocalStudioSettingsPage.tsx");
  const contract = await read("../src/contracts/index.ts");
  const hero = await read("../src/frontend/agent-profile-hero.tsx");
  assert.match(profile, /<AgentProfileHero/);
  assert.match(hero, /agent-identity-avatar/);
  assert.match(profile, /agent-companion-picker/);
  assert.match(profile, /companions\.map/);
  assert.match(profile, /saveAgentAppearance/);
  assert.doesNotMatch(profile, /Manage companion library and habitats|openCompanionStudio/);
  assert.doesNotMatch(settingsHost, /InnerAnimalCompanionsPage|openCompanionStudio|view: "companions"/);
  assert.doesNotMatch(contract, /openCompanionStudio/);
});


test("account-owned companion and general preferences resolve the default account, not the login user", async () => {
  const worker = await read("../../../apps/local-studio/backend/worker/index.js");
  const companions = worker.slice(worker.indexOf("if(isStudioCompanions)"), worker.indexOf("if (url.pathname === \"/api/studio/living-plan\""));
  const preferences = worker.slice(worker.indexOf("if(isStudioPreferences)"), worker.indexOf("if(isStudioNotifications)"));
  assert.match(companions, /handleStudioCompanionSettings\(request,env,await sessionAccount\(\)\)/);
  assert.match(preferences, /handleStudioUserPreferences\(request,env,await sessionAccount\(\)\)/);
  const notifications = worker.slice(worker.indexOf("if(isStudioNotifications)"), worker.indexOf("if (isStudioAgentSettings)"));
  assert.match(notifications, /handleStudioNotificationSettings\(request,env,await sessionAccount\(\)\)/);
});


test("agent template and profile cards adapt to the available pane, not the window", async () => {
  const css = await read("../src/frontend/agent-profiles.css");
  const source = await read("../src/frontend/index.tsx");
  assert.match(css, /grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, 230px\), 1fr\)\)/);
  assert.doesNotMatch(css, /agent-profile-grid\s*\{\s*grid-template-columns: repeat\(3,/);
  assert.match(css, /agent-profile-card \{ overflow-wrap: anywhere; \}/);
  assert.match(css, /agent-profile-actions \{ flex-wrap: wrap; \}/);
  assert.match(css, /settings-section-header \{ flex-wrap: wrap; \}/);
  assert.match(source, /className="settings-section-header /);
  assert.match(source, /className="agent-profile-actions /);
});
