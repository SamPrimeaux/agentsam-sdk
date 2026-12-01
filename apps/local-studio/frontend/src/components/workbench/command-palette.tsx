import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Command } from "cmdk";
import { Box, FileCode, MessageSquare, Plus, Search } from "lucide-react";
import { TerminalIcon } from "@/lib/icons/terminal-icon";
import { useWorkStore } from "@/lib/work/store";
import { COMMANDS, runCommand } from "@/lib/commands/native-commands";

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [commandVisibility, setCommandVisibility] = useState<Record<string, boolean>>({});
  const navigate = useNavigate();
  const chats = useWorkStore((s) => s.chats);
  const projects = useWorkStore((s) => s.projects);
  const setActiveChat = useWorkStore((s) => s.setActiveChat);
  const setActiveProject = useWorkStore((s) => s.setActiveProject);
  const openSideTab = useWorkStore((s) => s.openSideTab);

  useEffect(() => {
    let cancelled = false;
    const loadVisibility = async () => {
      try {
        const response = await fetch("/api/settings/preferences", {
          credentials: "same-origin",
          headers: { accept: "application/json" },
        });
        if (!response.ok) return;
        const payload = await response.json() as { preferences?: { commandVisibility?: Record<string, boolean> } };
        if (!cancelled) {
          const visibility = payload.preferences?.commandVisibility;
          setCommandVisibility(visibility && typeof visibility === "object" ? visibility : {});
        }
      } catch {
        // Keep the established default availability if the preferences service is offline.
      }
    };
    const onPreferencesChanged = () => void loadVisibility();
    void loadVisibility();
    window.addEventListener("agentsam:command-preferences-changed", onPreferencesChanged);
    return () => {
      cancelled = true;
      window.removeEventListener("agentsam:command-preferences-changed", onPreferencesChanged);
    };
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((v) => !v);
      }
    }
    const onOpenSearch = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("agentsam:open-command-palette", onOpenSearch);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("agentsam:open-command-palette", onOpenSearch);
    };
  }, []);

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="Command palette"
      overlayClassName="fixed inset-0 z-50 bg-ink/60"
      contentClassName="fixed top-[18vh] left-1/2 z-50 w-[min(36rem,calc(100vw-1.5rem))] -translate-x-1/2"
    >
      <Command.Input placeholder="Search chats, projects, or run a command" />
      <Command.List>
        <Command.Empty>Nothing matches.</Command.Empty>
        <Command.Group heading="Workspace">
          <Command.Item
            onSelect={() => {
              openSideTab("chat");
              setOpen(false);
            }}
          >
            <MessageSquare className="size-4" />
            New co-worker
          </Command.Item>
          <Command.Item
            onSelect={() => {
              openSideTab("files", { ephemeral: false });
              void navigate({ to: "/admin/agentsam" });
              setOpen(false);
            }}
          >
            <FileCode className="size-4" />
            Open files
          </Command.Item>
          <Command.Item
            onSelect={() => {
              void navigate({ to: "/admin/artifacts" });
              setOpen(false);
            }}
          >
            <Box className="size-4" />
            Open artifacts
          </Command.Item>
          <Command.Item
            onSelect={() => {
              void navigate({ to: "/admin/chats" });
              setOpen(false);
            }}
          >
            <Search className="size-4" />
            Chats
          </Command.Item>
        </Command.Group>
        <Command.Group heading="Commands">
          {COMMANDS.filter((command) => command.palette && commandVisibility[command.id] !== false).map((command) => (
            <Command.Item
              key={command.id}
              value={command.group + " " + command.title}
              onSelect={() => {
                setOpen(false);
                // Defer so the palette dialog releases focus before the command takes focus.
                setTimeout(() => void runCommand(command.id), 0);
              }}
            >
              {command.group === "Shell" ? <TerminalIcon className="size-4" /> : <Plus className="size-4" />}
              {command.title}
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Projects">
          {projects.map((project) => (
            <Command.Item
              key={project.id}
              value={`project ${project.name}`}
              onSelect={() => {
                setActiveProject(project.id);
                void navigate({ to: "/admin/chats" });
                setOpen(false);
              }}
            >
              {project.name}
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Chats">
          {chats.map((chat) => (
            <Command.Item
              key={chat.id}
              value={chat.title}
              onSelect={() => {
                setActiveChat(chat.id);
                void navigate({ to: "/admin/chats/$chatId", params: { chatId: chat.id } });
                setOpen(false);
              }}
            >
              {chat.title}
            </Command.Item>
          ))}
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
