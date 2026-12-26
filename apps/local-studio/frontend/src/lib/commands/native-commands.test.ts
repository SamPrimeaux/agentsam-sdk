import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import {
  COMMANDS,
  COMMAND_IDS,
  NATIVE_MENU_EVENT,
  commandForKeyEvent,
  hasCommand,
  matchAccelerator,
  parseMenuPayload,
  registerCommandHandlers,
  resetCommandRegistryForTests,
  runCommand,
} from "./native-commands.ts";

const menuRs = readFileSync(new URL("../../../../../../packages/agentsam-desktop-shell/src-tauri/src/menu.rs", import.meta.url), "utf8");
const trayRs = readFileSync(new URL("../../../../../../packages/agentsam-desktop-shell/src-tauri/src/tray.rs", import.meta.url), "utf8");
const bridgeTsx = readFileSync(new URL("../../components/desktop/NativeCommandBridge.tsx", import.meta.url), "utf8");
const mainRs = readFileSync(new URL("../../../../../../packages/agentsam-desktop-shell/src-tauri/src/main.rs", import.meta.url), "utf8");
const quickCaptureRs = readFileSync(new URL("../../../../../../packages/agentsam-desktop-shell/src-tauri/src/quick_capture.rs", import.meta.url), "utf8");
const cargoToml = readFileSync(new URL("../../../../../../packages/agentsam-desktop-shell/src-tauri/Cargo.toml", import.meta.url), "utf8");
const composerTsx = readFileSync(new URL("../../components/workbench/composer.tsx", import.meta.url), "utf8");
const askAgentsamTs = readFileSync(new URL("../../../../../../packages/agentsam-workbench/src/widgets/ask-agentsam.ts", import.meta.url), "utf8");

beforeEach(() => resetCommandRegistryForTests());

test("menu payload contract is versioned; bare strings are rejected", () => {
  assert.equal(parseMenuPayload({ v: 1, command: "chat.new" }), "chat.new");
  assert.equal(parseMenuPayload("chat.new"), null);
  assert.equal(parseMenuPayload({ v: 2, command: "chat.new" }), null);
  assert.equal(parseMenuPayload({ v: 1 }), null);
  assert.equal(parseMenuPayload(null), null);
});

test("registry runs registered commands, rejects unknown ids, and collapses duplicate delivery", async () => {
  let runs = 0;
  const off = registerCommandHandlers({ "chat.new": () => { runs += 1; } });
  assert.equal(hasCommand("chat.new"), true);
  assert.equal(await runCommand("nope.nothing"), "unknown");
  assert.equal(await runCommand("settings.open"), "unhandled");
  assert.equal(await runCommand("chat.new", undefined, 1000), "ran");
  assert.equal(await runCommand("chat.new", undefined, 1100), "duplicate"); // menu accelerator + keydown
  assert.equal(await runCommand("chat.new", undefined, 1400), "ran");
  assert.equal(runs, 2);
  off();
  assert.equal(hasCommand("chat.new"), false);
});

test("accelerators match by physical key so Option does not break letters", () => {
  const ev = { key: "†", code: "KeyT", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false };
  assert.equal(matchAccelerator(ev, "mod+alt+t"), true);
  assert.equal(commandForKeyEvent(ev), "shell.new_terminal");
  assert.equal(commandForKeyEvent({ key: "n", code: "KeyN", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }), "chat.new");
  assert.equal(commandForKeyEvent({ key: "n", code: "KeyN", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }), null);
  assert.equal(commandForKeyEvent({ key: "ArrowRight", code: "ArrowRight", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false }), "shell.next_tab");
});

test("accelerators are unique", () => {
  const seen = new Map<string, string>();
  for (const command of COMMANDS) {
    if (!command.accel) continue;
    assert.equal(seen.has(command.accel), false, `${command.id} duplicates ${seen.get(command.accel)}`);
    seen.set(command.accel, command.id);
  }
});

test("every product command the native menu emits is registered and wired in the bridge", () => {
  assert.equal(NATIVE_MENU_EVENT, "agentsam://native-menu");
  const rustHandled = new Set([
    "new_window", "delete_cache", "zoom_in", "zoom_out", "zoom_reset", "documentation", "shortcuts",
    "whats_new", "send_feedback", "back", "forward",
  ]);
  const ids = [...menuRs.matchAll(/(?:action|unavailable)\(\s*app,\s*"([^"]+)"/g)].map((m) => m[1]!);
  // Enabled items only: `action(...)`.
  const enabled = [...menuRs.matchAll(/action\(\s*app,\s*"([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(ids.length > enabled.length, "disabled placeholders should remain declared");
  for (const id of enabled) {
    if (rustHandled.has(id)) continue;
    assert.ok(COMMAND_IDS.has(id), `menu item ${id} has no registered command`);
    assert.ok(bridgeTsx.includes(`"${id}"`), `bridge does not handle ${id}`);
  }
  for (const id of ["app.cache_deleted", "app.cache_delete_failed"]) {
    assert.ok(menuRs.includes(`"${id}"`) && COMMAND_IDS.has(id));
  }
});

test("New Chat is a real command, never a synthetic keyboard event", () => {
  assert.ok(menuRs.includes('"chat.new", "New Chat"'));
  assert.ok(!/new KeyboardEvent\('keydown'/.test(menuRs));
  assert.ok(!/dispatchEvent\(new KeyboardEvent/.test(bridgeTsx));
});

test("tray update, Swift actions and quick capture use the readiness-aware command bridge", () => {
  assert.ok(trayRs.includes('emit_command(app, window.label(), "app.check_updates")'));
  assert.ok(menuRs.includes("native_menu_ready"));
  assert.ok(mainRs.includes("menu::native_menu_ready"));
  assert.ok(bridgeTsx.includes("isAddressedToThisWindow(e.payload)"));
  assert.ok(bridgeTsx.includes('invoke?.("native_menu_ready", {})'));
  assert.ok(!quickCaptureRs.includes("from_millis(3000)"));
  assert.ok(!trayRs.includes("from_millis(3000)"));
  // Compatibility listener remains for an already-installed older host.
  assert.ok(bridgeTsx.includes("CHECK_UPDATE_EVENT"));
});

test("Studio windows hold the event capability; without it every native event is silently denied", () => {
  const cap = JSON.parse(
    readFileSync(new URL("../../../../../../packages/agentsam-desktop-shell/src-tauri/capabilities/native-events.json", import.meta.url), "utf8"),
  );
  for (const permission of ["core:event:allow-listen", "core:event:allow-unlisten", "core:event:allow-emit"]) {
    assert.ok(cap.permissions.includes(permission), permission);
  }
  for (const label of ["main", "studio-*", "agent-sam-pet"]) assert.ok(cap.windows.includes(label), label);
});

test("quick capture: global hotkey, tray, and menu converge on chat.quick_capture", () => {
  const spec = COMMANDS.find((command) => command.id === "chat.quick_capture");
  assert.ok(spec, "chat.quick_capture command spec missing");
  assert.equal(spec.title, "Quick Capture");
  assert.equal(spec.accel, "mod+shift+space");
  assert.equal(spec.palette, true);
  // Focused-window fallback matches the same chord the shell registers globally.
  assert.equal(
    commandForKeyEvent({ key: " ", code: "Space", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }),
    "chat.quick_capture",
  );
  assert.equal(
    commandForKeyEvent({ key: " ", code: "Space", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }),
    null,
  );
  // Rust: plugin dependency, handler-only plugin, non-fatal registration.
  assert.ok(cargoToml.includes('tauri-plugin-global-shortcut = "2"'));
  assert.ok(mainRs.includes(".plugin(quick_capture::plugin())"));
  assert.ok(mainRs.includes("quick_capture::register(app.handle())"));
  assert.ok(quickCaptureRs.includes('pub const SHORTCUT: &str = "CmdOrCtrl+Shift+Space"'));
  assert.ok(quickCaptureRs.includes('pub const COMMAND: &str = "chat.quick_capture"'));
  // Press only (release must not start a second chat), focus-or-open, one emit path.
  assert.ok(quickCaptureRs.includes("ShortcutState::Pressed"));
  assert.ok(quickCaptureRs.includes("run_on_main_thread"));
  assert.ok(quickCaptureRs.includes("focus_or_open_window"));
  assert.ok(quickCaptureRs.includes("emit_command"));
  // Registration failure is logged and non-fatal: no `?`/expect/panic on register,
  // and never the builder's with_shortcut (which fails plugin setup on a taken chord).
  assert.ok(/Err\(error\) => eprintln!/.test(quickCaptureRs));
  assert.ok(!quickCaptureRs.includes(".with_shortcut("));
  assert.ok(!/register\(SHORTCUT\)\?/.test(quickCaptureRs));
  // Tray and File menu items feed the same trigger.
  assert.ok(trayRs.includes('"quick_capture", "Quick Capture"'));
  assert.ok(trayRs.includes("crate::quick_capture::trigger(app)"));
  assert.ok(menuRs.includes('"chat.quick_capture",'));
  assert.ok(menuRs.includes('"Quick Capture"'));
  assert.ok(menuRs.includes("crate::quick_capture::trigger(app)"));
});

test("quick capture handler starts a chat, navigates, and focuses the composer via its existing event", () => {
  const handler = bridgeTsx.slice(bridgeTsx.indexOf('"chat.quick_capture"'));
  assert.ok(handler.includes("startChat()"));
  assert.ok(handler.includes('navigateApp("/admin/agentsam")'));
  // The bridge dispatches the literal the composer already listens to
  // (ASK_AGENTSAM_LAUNCH_EVENT), with the "chat" target that focuses it.
  assert.ok(askAgentsamTs.includes("'agentsam:composer-launch'"));
  assert.ok(handler.includes('"agentsam:composer-launch"'));
  assert.ok(handler.includes('detail: { target: "chat" }'));
  assert.ok(composerTsx.includes("ASK_AGENTSAM_LAUNCH_EVENT"));
  assert.ok(composerTsx.includes("target === 'chat'"));
});
