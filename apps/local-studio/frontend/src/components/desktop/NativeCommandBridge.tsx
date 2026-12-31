import { useEffect } from "react";
import { toast } from "sonner";
import { TerminalDialogs } from "@/components/workbench/terminal-dialogs";
import {
  CHECK_UPDATE_EVENT,
  COMMANDS,
  NATIVE_COLOR_EVENT,
  NATIVE_MENU_EVENT,
  commandForKeyEvent,
  parseMenuPayload,
  registerCommandHandlers,
  runCommand,
} from "@/lib/commands/native-commands";
import { getTauriInvoke, getTauriWindowLabel, isPackagedDesktop, listenTauriEvent } from "@/lib/desktop/tauri";
import { navigateApp } from "@/lib/work/navigate";
import { useWorkStore } from "@/lib/work/store";
import { openBrowserSideStage } from "@/lib/work/open-browser-side-stage";
import { applySessionBackground, type TerminalProfileId } from "@/lib/work/terminal-appearance";
import * as shell from "@/lib/work/terminal-commands";

/** Check/install go through the one updater command pair in the desktop shell. */
async function checkForUpdates() {
  const invoke = getTauriInvoke();
  if (!invoke) {
    toast("Updates are delivered by the desktop app.");
    return;
  }
  try {
    const available = Boolean(await invoke("check_for_update", {}));
    if (!available) {
      toast("AgentSam is up to date.");
      return;
    }
    toast("An update is available.", {
      duration: 30000,
      action: {
        label: "Install & Restart",
        onClick: () => {
          toast("Downloading update…");
          invoke("install_update", {}).catch((error) => toast.error(`Update failed: ${String(error)}`));
        },
      },
    });
  } catch (error) {
    toast.error(`Update check failed: ${String(error)}`);
  }
}

async function openFolderInTerminal() {
  const invoke = getTauriInvoke();
  if (!invoke) {
    toast("Open Folder in Terminal needs the desktop app to browse your disk.");
    return;
  }
  try {
    const picked = (await invoke("local_sqlite_pick_directory", {})) as string | null;
    if (!picked) return;
    const name = picked.split("/").filter(Boolean).pop() ?? picked;
    shell.shellNewTerminal({ cwd: picked, title: name });
  } catch (error) {
    toast.error(`Could not open folder: ${String(error)}`);
  }
}

function isAddressedToThisWindow(payload: unknown): boolean {
  const target = (payload as { window?: unknown } | null)?.window;
  if (typeof target !== "string" || !target) return true;
  const own = getTauriWindowLabel();
  return !own || own === target;
}

/**
 * The single frontend consumer of native commands. Registers handlers for the
 * shared command registry, relays `agentsam://native-menu`, answers the tray's
 * check-update request, applies live colors from the native color panel, and
 * provides the web keyboard fallback for the same command ids.
 */
export function NativeCommandBridge() {
  useEffect(() => {
    const profile = (id: TerminalProfileId) => () => shell.shellSetProfile(id);
    const unregister = registerCommandHandlers({
      "chat.new": () => {
        useWorkStore.getState().startChat();
        navigateApp("/admin/agentsam");
      },
      "chat.quick_capture": () => {
        useWorkStore.getState().startChat();
        navigateApp("/admin/agentsam");
        // Focus the composer through the event it already listens to
        // (ASK_AGENTSAM_LAUNCH_EVENT in agentsam-workbench, target "chat").
        // Retried briefly because navigation may mount the composer after
        // this handler runs; focusing the same field again is harmless.
        for (const delay of [0, 150, 400]) {
          window.setTimeout(() => {
            window.dispatchEvent(
              new CustomEvent("agentsam:composer-launch", { detail: { target: "chat" } }),
            );
          }, delay);
        }
      },
      "project.new": () => {
        useWorkStore.getState().createProject();
        navigateApp("/admin/projects");
      },
      "folder.open_in_terminal": openFolderInTerminal,
      "settings.open": () => navigateApp("/admin/settings/general"),
      "runtime.open": () => navigateApp("/admin/settings/runtime"),
      "runtime.open_status": () => navigateApp("/admin/settings/runtime"),
      "app.check_updates": checkForUpdates,
      "app.cache_deleted": () => void toast("Local cache deleted. Projects, files, sessions, and credentials were kept."),
      "app.cache_delete_failed": () => void toast.error("Local cache could not be deleted. Projects, files, sessions, and credentials were kept."),
      "view.toggle_sidebar": () => { window.dispatchEvent(new Event("agentsam:desktop-toggle-sidebar")); },
      "view.toggle_side_stage": () => { window.dispatchEvent(new Event("agentsam:desktop-toggle-side-stage")); },
      "view.toggle_terminal": () => useWorkStore.getState().toggleTerminal(),
      "view.open_terminal": () => shell.ensureTerminalVisible(),
      "view.open_browser": () => {
        openBrowserSideStage();
        if (/^\/(?:admin\/agentsam|agentsam|chats)(?:\/|$)/.test(window.location.pathname)) navigateApp('/admin/home');
      },
      "folder.open_with": () => shell.shellOpenLauncher(),
      "shell.execution_profiles": () => shell.shellOpenExecutionProfiles(),
      "shell.inspect": () => shell.shellInspect(),
      "shell.restart": () => void shell.shellRestartSession(),
      "shell.duplicate": () => void shell.shellNewTab(),
      "shell.split": shell.shellSplitSession,
      "shell.grid": shell.shellGridSessions,
      "shell.repl.python": () => void shell.shellLaunchProfile(shell.targetSessionId(), { shell: "python3", name: "Python REPL" }),
      "shell.repl.node": () => void shell.shellLaunchProfile(shell.targetSessionId(), { shell: "node", name: "JavaScript REPL" }),
      "shell.repl.sdk_python": () => void shell.shellNewCommand("agentsam py repl"),
      "shell.new_terminal": () => void shell.shellNewTerminal(),
      "shell.new_tab": () => void shell.shellNewTab(),
      "shell.new_command": shell.shellPromptCommand,
      "shell.new_remote": () => navigateApp("/admin/settings/runtime"),
      "shell.close_tab": () => void shell.shellCloseTab(),
      "shell.rename_tab": shell.shellRenameTab,
      "shell.prev_tab": () => shell.shellCycleTab(-1),
      "shell.next_tab": () => shell.shellCycleTab(1),
      "shell.profile.cms": profile("cms"),
      "shell.profile.local": profile("local"),
      "shell.profile.remote": profile("remote"),
      "shell.profile.sandbox": profile("sandbox"),
      "shell.use_profile_default": shell.shellUseProfileAsDefault,
      "shell.edit_background_color": shell.shellEditBackgroundColor,
      "shell.appearance": shell.shellOpenAppearance,
      "shell.reset_appearance": shell.shellResetAppearance,
      "shell.clear_scrollback": shell.shellClearScrollback,
      "shell.open_workspace": shell.shellOpenWorkspace,
    });

    let commandVisibility: Record<string, boolean> = {};
    let visibilityLoadedAt = 0;
    let visibilityRequest: Promise<void> | null = null;
    const refreshCommandVisibility = async () => {
      if (visibilityRequest) return visibilityRequest;
      visibilityRequest = (async () => {
        try {
          const response = await fetch("/api/settings/preferences", {
            credentials: "same-origin",
            headers: { accept: "application/json" },
          });
          if (response.ok) {
            const payload = await response.json() as { preferences?: { commandVisibility?: Record<string, boolean> } };
            const visibility = payload.preferences?.commandVisibility;
            commandVisibility = visibility && typeof visibility === "object" ? visibility : {};
          }
        } catch {
          // Fail open only when the account preference service is unavailable.
        } finally {
          visibilityLoadedAt = Date.now();
          visibilityRequest = null;
        }
      })();
      return visibilityRequest;
    };
    const runAvailableCommand = async (id: string) => {
      const isOptionalUserAction = COMMANDS.some((command) => command.id === id && command.palette === true);
      if (isOptionalUserAction) {
        if (Date.now() - visibilityLoadedAt > 10_000) await refreshCommandVisibility();
        if (commandVisibility[id] === false) {
          toast.error("This action is disabled in your account command settings.");
          return "disabled";
        }
      }
      return runCommand(id);
    };
    const onCommandPreferencesChanged = () => {
      visibilityLoadedAt = 0;
    };
    window.addEventListener("agentsam:command-preferences-changed", onCommandPreferencesChanged);

    function onKey(event: KeyboardEvent) {
      const id = commandForKeyEvent(event);
      if (!id) return;
      event.preventDefault();
      void runAvailableCommand(id);
    }
    window.addEventListener("keydown", onKey);

    let cancelled = false;
    const stops: Array<() => void> = [];
    if (isPackagedDesktop()) {
      // Native events are broadcast with the target window label (see menu.rs);
      // ignore the ones addressed to another window.
      const attach = async <T,>(event: string, handler: (payload: T) => void) => {
        const stop = await listenTauriEvent<T>(event, (e) => {
          if (!isAddressedToThisWindow(e.payload)) return;
          handler(e.payload);
        });
        if (!stop) return false;
        if (cancelled) {
          stop();
          return false;
        }
        stops.push(stop);
        return true;
      };
      const ack = (note: string) => {
        const invoke = getTauriInvoke();
        if (invoke) void Promise.resolve(invoke("native_selftest_ack", { note })).catch(() => {});
      };
      void attach<unknown>(NATIVE_MENU_EVENT, (payload) => {
        const command = parseMenuPayload(payload);
        if (command) {
          void runAvailableCommand(command).then(
            (result) => ack(`${command} -> ${result}`),
            (error) => ack(`${command} threw ${String(error)}`),
          );
        } else console.warn("[native-menu] ignored malformed payload", payload);
      }).then(async (listening) => {
        if (!listening || cancelled) return;
        const invoke = getTauriInvoke();
        try {
          // Only announce readiness after the event listener is installed.
          await invoke?.("native_menu_ready", {});
        } catch (error) {
          // A hosted frontend can still run in a pre-handshake desktop build.
          console.warn("[native-menu] readiness handshake unavailable", String(error));
        }
        if (!cancelled) ack(`bridge listening in window ${getTauriWindowLabel() ?? "?"}`);
      });
      void attach<unknown>(CHECK_UPDATE_EVENT, () => void runCommand("app.check_updates"));
      void attach<{ sessionId?: string; hex?: string }>(NATIVE_COLOR_EVENT, (payload) => {
        if (payload?.sessionId && payload.hex) applySessionBackground(payload.sessionId, payload.hex);
      });
    }

    return () => {
      cancelled = true;
      unregister();
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("agentsam:command-preferences-changed", onCommandPreferencesChanged);
      for (const stop of stops) stop();
    };
  }, []);

  return <TerminalDialogs />;
}
