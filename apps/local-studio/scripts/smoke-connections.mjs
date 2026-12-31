// Isolated UI smoke: no live account, network, credentials or device mutations.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const settings = fileURLToPath(new URL("../../../packages/agentsam-settings/", import.meta.url));
const bundle = await build({
  stdin: { resolveDir: settings, loader: "tsx", contents: `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { SettingsConnectionsPanel } from "./src/frontend/connections.tsx";
    const connection = { connectionId: "conn_fixture", name: "Fixture connection", runtimeAdapter: "agentsamd", transport: "direct_https", endpointUrl: "https://fixture.invalid", executionLane: "local", isDefault: true, isActive: true, priority: 10, health: "healthy", healthCheckedAt: Math.floor(Date.now()/1000), activeCredentials: 1, credentialLastUsed: null, tunnel: null };
    const machine = { ...connection, instanceId: "tinst_fixture", name: "Older enrollment", hostname: "Fixture Mac", platform: "macos", arch: "arm64", substrate: "host", status: "ready", lastSeenAt: null, connections: [connection] };
    const link = { accountId: "fixture-account", instanceId: machine.instanceId, connectionId: connection.connectionId, name: machine.hostname };
    const fixture = Object.assign(window, { inviteState: "waiting", accepted: 0, checks: 0, opened: null, setups: 0 });
    const host = {
      listComputers: async () => [machine],
      listDevices: async () => [],
      updateComputer: async () => {},
      createInvite: async (id) => { if (id !== connection.connectionId) throw Error("Wrong target"); return { ...link, code: "00001234", expiresAt: Math.floor(Date.now()/1000)+300, verificationUrl: "https://fixture.invalid/admin/settings/connections?code=00001234" }; },
      inviteStatus: async () => ({ status: fixture.inviteState, device: "Fixture phone" }),
      acceptInvite: async code => { if(code !== "00001234") throw Error("Invalid code"); fixture.accepted++; return link; },
      checkComputer: async (_m, c) => { if (c.connectionId !== connection.connectionId) throw Error("Wrong check"); fixture.checks++; },
      signOutDevice: async () => {},
      openComputerSetup: () => { fixture.setups++; },
      openWorkspace: () => { throw Error("Unexpected automatic workspace"); },
      openTerminal: (linked, route) => { fixture.opened = { linked, route: route.connectionId }; }
    };
    const root = createRoot(document.getElementById("root"));
    fixture.setView = view => root.render(<SettingsConnectionsPanel host={host} view={view}/>);
    fixture.setView("devices");
  ` },
  bundle: true, platform: "browser", format: "iife", write: false, jsx: "automatic",
});
const css = await readFile(new URL("../../../packages/agentsam-settings/dist/frontend/index.css", import.meta.url), "utf8");
const browser = await chromium.launch({ ...(process.env.AGENTSAM_SMOKE_BROWSER_CHANNEL ? { channel: process.env.AGENTSAM_SMOKE_BROWSER_CHANNEL } : {}), headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:12px"><div id="root"></div></body></html>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByRole("button", { name: "Setup guide" }).click();
  assert.equal(await page.getByText("1. Enroll your computer.").isVisible(), true);
  await page.getByRole("button", { name: "Set up a computer" }).first().click();
  assert.equal(await page.evaluate(() => window.setups), 1);
  await page.getByRole("button", { name: "Pair a device" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("img", { name: /QR code/ }).waitFor();
  assert.match(await dialog.getByRole("img", { name: /QR code/ }).getAttribute("src"), /^data:image\/svg\+xml/);
  assert.equal(await dialog.getByRole("link", { name: "Open pairing link" }).getAttribute("href"), "https://fixture.invalid/admin/settings/connections?code=00001234");
  await dialog.getByRole("button", { name: "Computer", exact: true }).click();
  assert.equal(await dialog.getByText("0000-1234", { exact: true }).isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.evaluate(() => { window.inviteState = "connected"; });
  await dialog.getByText("Fixture phone accepted the invitation").waitFor();
  assert.match(await dialog.innerText(), /not a working remote session/);
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.evaluate(() => window.setView("computers"));
  await page.getByRole("button", { name: "View details" }).click();
  assert.equal(await page.getByText("Fixture connection", { exact: true }).isVisible(), true);
  await page.getByRole("button", { name: "Enter a pairing code" }).click();
  await dialog.getByRole("textbox", { name: "8-digit code" }).fill("0000-1234");
  assert.equal(await page.evaluate(() => window.accepted), 0, "pasting a code must not silently redeem it");
  await dialog.getByRole("button", { name: "Connect computer" }).click();
  await dialog.getByText("Host verified by AgentSam").waitFor();
  await dialog.getByRole("button", { name: "Open terminal on this computer" }).click();
  assert.equal(await page.evaluate(() => window.opened.route), "conn_fixture");
  assert.equal(await page.evaluate(() => window.checks), 1);
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log("PASS: 360px + desktop, QR URL, PIN, invite acceptance, verification, exact terminal target, setup guide.");
} finally { await browser.close(); }
