import assert from "node:assert/strict";
import test from "node:test";
import { captureInstallPrompt, offersMacDownload, promptInstall, subscribeCanInstall } from "./install.ts";

// The default detection must use the same runtime authority as the composer,
// not rely on one of the Tauri internals that a host could omit.
test("installed native shell does not offer itself or browser installation", async () => {
  const beforeWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const beforeNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const listeners: string[] = [];
  const window = { __AGENTSAM_DESKTOP__: true, addEventListener: (name: string) => listeners.push(name) };
  Object.defineProperty(globalThis, "window", {configurable: true, value: window});
  Object.defineProperty(globalThis, "navigator", {configurable: true, value: {userAgent: "Macintosh", maxTouchPoints: 0}});
  try {
    assert.equal(offersMacDownload(), false);
    captureInstallPrompt();
    assert.deepEqual(listeners, []);
    let possible: boolean | undefined;
    const unsubscribe = subscribeCanInstall(value => { possible = value; });
    unsubscribe();
    assert.equal(possible, false);
    assert.equal(await promptInstall(), "unavailable");
    window.__AGENTSAM_DESKTOP__ = false;
    // A Chromium installed web app is still distinct from the native runtime.
    assert.equal(offersMacDownload(), true);
  } finally {
    if (beforeWindow) Object.defineProperty(globalThis, "window", beforeWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (beforeNavigator) Object.defineProperty(globalThis, "navigator", beforeNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});
