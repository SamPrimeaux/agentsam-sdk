import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

test("Customize plugin gallery is a public, categorized directory with a personal view", async () => {
  const index = await readFile(new URL("../src/frontend/index.tsx", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/frontend/plugins/plugin-customize-view.tsx", import.meta.url), "utf8");
  const host = await readFile(new URL("../../../apps/local-studio/frontend/src/components/settings/localStudioSettingsHost.ts", import.meta.url), "utf8");
  const contracts = await readFile(new URL("../src/contracts/index.ts", import.meta.url), "utf8");
  const mobileFlow = await readFile(new URL("../src/frontend/plugin-mobile-flow.tsx", import.meta.url), "utf8");
  assert.match(index, /view === "plugins"[\s\S]*PluginCustomizeView/);
  assert.match(index, /view === "widgets"[\s\S]*WidgetCustomizeView/);
  assert.match(source, /aria-label="Plugin directory"/);
  assert.match(source, /role="tablist" aria-label="Plugin directory"/);
  assert.match(source, /"public", "personal"/);
  assert.match(source, /groupPluginGalleryEntries/);
  assert.match(source, /PluginOverflowMenu/);
  assert.match(source, /const platformDefinitions = useMemo\(\(\) => \(catalog\?\.platformPlugins \|\| \[\]\)\.filter/);
  assert.match(host, /platformPlugins: result\.platformPlugins \|\| \[\]/);
  assert.match(source, /host\.installPluginFromCatalog/);
  assert.match(source, /selectedPlatform\.connectable && host\.beginPlatformPluginSetup/);
  assert.match(source, /<PluginGalleryIcon/);
  assert.match(source, /isCloudflareWorkersMark/);
  assert.match(source, /aria-label="Connection type"/);
  assert.match(source, /Authentication/);
  assert.match(source, /function AddMcpServerDialog/);
  assert.match(source, /customMcpOpen/);
  assert.match(source, /result\.status==="requires_connection"/);
  assert.match(source, /<PluginMobileFlow/);
  assert.match(mobileFlow, /onConnection/);
  assert.doesNotMatch(mobileFlow, /not saved yet|Allow all actions|permission changes/i);
  assert.match(index, /CommandRegistryView/);
  assert.match(index, /HooksRegistryView/);
  assert.match(source, /host\.startPluginCreation/);
  assert.match(source, /riskAcknowledged:true/);
  assert.match(contracts, /SettingsMcpRegistrationResult/);
  assert.match(contracts, /startPluginCreation\?\(\): void/);
  assert.match(contracts, /catalogErrors\?: Partial<Record<SettingsCatalogKind, string>>/);
  assert.match(contracts, /authMode: "oauth" | "none" | "optional"/);
  assert.match(contracts, /connectionMode: "server_url" | "tunnel"/);
  assert.match(contracts, /riskAcknowledged: true/);
  assert.ok(contracts.includes("setCommandVisibility?(id: string, visible: boolean)"));
  const gallery = source.slice(source.indexOf('aria-label="Plugin directory"'), source.indexOf('<PluginDetailPage open={anySelected}'));
  assert.doesNotMatch(gallery, /size-2 shrink-0 rounded-full/);
  assert.doesNotMatch(gallery, /stateClasses|installedState|stateFor/);
  assert.doesNotMatch(source, /Verified publishers and real catalog entries/);
  assert.doesNotMatch(source, /Platform defaults/);
  assert.doesNotMatch(source, /No platform capabilities match this search/);
  assert.doesNotMatch(source, /Installing a catalog plugin records it in this account/);
  assert.doesNotMatch(source, /Installed · authorization required/);
  assert.doesNotMatch(source, /runnable models/);
  const pageHeader = index.slice(index.indexOf("function PageHeader("), index.indexOf("function SegmentNav("));
  assert.match(pageHeader, /unit\.id === "customize" \|\| unit\.id === "general"/);
  assert.match(index, /breadcrumbs\?: SettingsBreadcrumb\[\]/);
  assert.doesNotMatch(index, /trail\.map/);
});

test("registry failures cannot masquerade as no installed plugins or disconnected Brand", async () => {
  const index = await readFile(new URL("../src/frontend/index.tsx", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/frontend/plugins/plugin-customize-view.tsx", import.meta.url), "utf8");
  const host = await readFile(new URL("../../../apps/local-studio/frontend/src/components/settings/localStudioSettingsHost.ts", import.meta.url), "utf8");
  assert.match(source, /pluginsError \? \([\s\S]*?role="alert"[\s\S]*?Couldn't load your personal plugins/);
  assert.match(source, /\) : pluginsError \? null : \([\s\S]*?No personal plugins yet/);
  assert.match(source, /\) : catalogError \? null : \([\s\S]*?No plugins found/);
  assert.match(source, /peers\.find\(isConnected\)/);
  assert.match(source, /isConnected\(row\)/);
  assert.match(source, /row\.installationKey !== "catalog-v1" \|\| row\.toolCount > 0/);
  assert.match(index, /snapshot\.pluginsError\?\(/);
  assert.match(host, /snapshot\.pluginsError\s*=\s*pluginResult\.ok\s*\?/);
});

test("account registries open as focused pages with per-row actions, gated by host-reported access", async () => {
  const source = await readFile(new URL("../src/frontend/index.tsx", import.meta.url), "utf8");
  const registry = await readFile(new URL("../src/frontend/catalog-registry.tsx", import.meta.url), "utf8");
  const host = await readFile(new URL("../../../apps/local-studio/frontend/src/components/settings/localStudioSettingsHost.ts", import.meta.url), "utf8");
  const customize = source.slice(source.indexOf("function CustomizeView("), source.indexOf("function GeneralView("));
  assert.match(customize, /<CatalogRegistryView/);
  assert.match(customize, /snapshot\.catalogAccess\?\.\[kind\]/);
  assert.doesNotMatch(customize, /SettingsSheet/);
  assert.doesNotMatch(registry, /SettingsSheet|aria-modal|role="dialog"/);
  for (const action of ["Duplicate", "Turn off", "Turn on", "Delete"]) assert.match(registry, new RegExp(action));
  assert.match(registry, /role="menu"/);
  assert.match(registry, /granted\.create && Boolean\(host\.upsertCatalogItem\)/);
  // Host capabilities are derived from implemented operations, not a hand-kept list.
  assert.doesNotMatch(host, /const capabilities: SettingsCapabilities = \{/);
  assert.match(host, /describeHostCapabilities\(localStudioSettingsHost\)/);
  assert.match(host, /snapshot\.catalogAccess = \{/);
});


test("first-party OAuth definitions use the Local Studio account connection flow", async () => {
  const source = await readFile(new URL("../src/frontend/plugins/plugin-customize-view.tsx", import.meta.url), "utf8");
  const host = await readFile(new URL("../../../apps/local-studio/frontend/src/components/settings/localStudioSettingsHost.ts", import.meta.url), "utf8");
  const contracts = await readFile(new URL("../src/contracts/index.ts", import.meta.url), "utf8");
  assert.match(contracts, /beginPlatformPluginSetup\?\(plugin: SettingsPlatformPlugin\)/);
  assert.match(source, /selectedPlatform\.connectable && host\.beginPlatformPluginSetup/);
  assert.match(source, /entry\.platform\?\.connectable && host\.beginPlatformPluginSetup/);
  assert.doesNotMatch(source, /"google_drive", "google_calendar", "google_gmail", "github"/);
  assert.match(host, /async beginPlatformPluginSetup\(plugin: SettingsPlatformPlugin\)/);
  assert.match(host, /beginLocalStudioRegisteredPluginOAuth\(plugin\.id, returnTo\)/);
});

test("Cloudflare plugin setup carries the selected permission pack and account into PKCE", async () => {
  const host = await readFile(new URL("../../../apps/local-studio/frontend/src/components/settings/localStudioSettingsHost.ts", import.meta.url), "utf8");
  const client = await readFile(new URL("../../../apps/local-studio/frontend/src/lib/connections/client.ts", import.meta.url), "utf8");
  assert.match(host, /plugin\.pluginKey !== "cloudflare" \? \[plugin\.pluginKey\]/);
  assert.match(host, /connectionRef/);
  assert.match(host, /connectionId: accountId/);
  assert.match(host, /async beginPlatformPluginSetup[\s\S]*?packs/);
  assert.match(client, /connectionId\?: string/);
  assert.match(client, /query\.set\("connection_id", connectionId\)/);
});

test("MCP OAuth platform plugins connect through the public plugin broker, not the registered-OAuth endpoint", async () => {
  const host = await readFile(new URL("../../../apps/local-studio/frontend/src/components/settings/localStudioSettingsHost.ts", import.meta.url), "utf8");
  const start = host.indexOf("async beginPlatformPluginSetup");
  const end = host.indexOf("async disconnectPlugin", start);
  const body = host.slice(start, end);
  const mcp = body.indexOf('plugin.kind === "mcp"');
  const registered = body.indexOf("beginLocalStudioRegisteredPluginOAuth(plugin.id, returnTo)");
  assert.ok(mcp > -1 && registered > -1 && mcp < registered, "MCP branch must run before the registered-OAuth fallback");
  assert.match(body.slice(mcp, registered), /installLocalStudioPublicPlugin\(pluginKey\)/);
  assert.match(body.slice(mcp, registered), /beginLocalStudioPublicPluginOAuth\(/);
});

test("Plugin menu offers Uninstall, Download ZIP, Upload new version and Delete, with Delete and re-versioning limited to account-owned plugins", async () => {
  const source = await readFile(new URL("../src/frontend/plugins/plugin-customize-view.tsx", import.meta.url), "utf8");
  const host = await readFile(new URL("../../../apps/local-studio/frontend/src/components/settings/localStudioSettingsHost.ts", import.meta.url), "utf8");
  for (const label of ["Uninstall", "Download ZIP", "Upload new version", "Delete plugin"]) assert.ok(source.includes(label), label);
  const actions = source.slice(source.indexOf("function lifecycleActions"), source.indexOf("function lifecycleActions") + 1800);
  assert.match(actions, /onUploadVersion: owned && host\.uploadPluginVersion/);
  assert.match(actions, /onDelete: owned && host\.deletePlugin/);
  assert.doesNotMatch(actions.slice(0, actions.indexOf("onDownload")), /owned &&/, "uninstall must stay available for platform plugins");
  assert.match(source, /<PluginOverflowMenu name=\{name\} \{\.\.\.lifecycleActions\(installed\)\}\/>/, "plugin page carries the same menu");
  assert.match(host, /ownedByAccount: plugin\.owned_by_account === true/);
});

test("Plugin settings page: About facts, Manage app modals, tools list, and a ?page=settings URL", async () => {
  const source = await readFile(new URL("../src/frontend/plugins/plugin-customize-view.tsx", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/frontend/plugin-settings-page.tsx", import.meta.url), "utf8");
  for (const label of ["Connected on", "Developer", "Plugin version", "Authorization supported", "Authorization used", "Version ID", "App ID", "Review status",
    "App name", "App description", "Refresh tools", "Delete app", "Plugin logo"]) assert.ok(page.includes(label), label);
  assert.match(page, /owned && lifecycle\.onDelete/, "Delete app only for account-owned plugins");
  assert.match(page, /cannot be deleted/, "platform plugins explain they are uninstall-only");
  assert.match(source, /searchParams\.set\("page", wantPage\)/);
  assert.match(source, /<PluginSettingsPage plugin=\{installed\}/);
  assert.match(source, /<PluginToolsModal/);
});

test("Logos are uploaded with a drag-and-drop tile (no URL fields) in the logo modal and the Add custom MCP server dialog", async () => {
  const source = await readFile(new URL("../src/frontend/plugins/plugin-customize-view.tsx", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/frontend/plugin-settings-page.tsx", import.meta.url), "utf8");
  const host = await readFile(new URL("../../../apps/local-studio/frontend/src/components/settings/localStudioSettingsHost.ts", import.meta.url), "utf8");
  assert.match(page, /export function IconDropzone/);
  assert.match(page, /onDrop=/);
  assert.doesNotMatch(page, /Logo URL|https:\/\/…\/logo/, "no image-URL inputs");
  assert.match(page, /host\.uploadPluginIcon!\(plugin\.id, light, "light"\)/);
  assert.match(source, /<IconDropzone file=\{icon\} label="Icon \(optional\)"/);
  assert.match(host, /const \{ icon, \.\.\.payload \} = input/, "the File never goes into the JSON registration body");
  assert.match(host, /uploadLocalStudioPluginIcon\(result\.pluginId, icon\)\.catch/, "a failed logo upload cannot undo a registered server");
});

test("Gallery keeps AgentSam's built-in workspace tools out of the public gallery and keeps the tab in the URL", async () => {
  const source = await readFile(new URL("../src/frontend/plugins/plugin-customize-view.tsx", import.meta.url), "utf8");
  assert.match(source, /\["public", "personal", "builtin"\] as const/);
  assert.match(source, /isBuiltinEntry\(entry\) === \(directoryTab === "builtin"\)/);
  assert.match(source, /searchParams\.set\("directoryTab", wanted\)/);
  assert.match(source, /directoryTab !== "personal"/);
});

test("Built-in tab follows the plugin's built_in flag and apps stay out of the plugin gallery", async () => {
  const source = await readFile(new URL("../src/frontend/plugins/plugin-customize-view.tsx", import.meta.url), "utf8");
  assert.match(source, /entry\.platform\?\.builtIn === true/);
  assert.match(source, /entry\.platform\?\.surface !== "app"/);
  assert.doesNotMatch(source, /"AgentSam Workspace"/);
  assert.match(source, /"data analytics": "Data & Analytics"/);
});
