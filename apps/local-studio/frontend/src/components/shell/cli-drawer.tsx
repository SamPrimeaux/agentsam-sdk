import { useCallback, useEffect, useRef } from "react";
import { PanelRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TerminalPane } from "@/components/workbench/deferred-surfaces";
import { cn } from "@/lib/utils";
import { useActiveProject, useWorkStore } from "@/lib/work/store";
import { useTerminalHostPlacement } from "@/lib/work/terminal-host";

export function CliDrawer({ docked = false }: { docked?: boolean }) {
  const open = useWorkStore((s) => s.terminalOpen);
  const height = useWorkStore((s) => s.terminalHeight);
  const setTerminalOpen = useWorkStore((s) => s.setTerminalOpen);
  const setTerminalHeight = useWorkStore((s) => s.setTerminalHeight);
  const openSideTab = useWorkStore((s) => s.openSideTab);
  const project = useActiveProject();
  const host = useTerminalHostPlacement();
  const dragRef = useRef<{ startY: number; startH: number; availableHeight: number } | null>(null);
  const showPane = host === "drawer";

  const onPointerMove = useCallback(
    (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const delta = drag.startY - event.clientY;
      const next = drag.startH + delta / drag.availableHeight;
      setTerminalHeight(next);
    },
    [setTerminalHeight],
  );

  const onPointerUp = useCallback(() => {
    dragRef.current = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerUp);
  }, [onPointerMove]);

  useEffect(() => () => onPointerUp(), [onPointerUp]);

  if (!open || !showPane) return null;

  return (
    <>
      {!docked && <button
        type="button"
        aria-label="Dismiss CLI drawer"
        className="fixed inset-x-0 top-12 bottom-0 z-40 bg-ink/40 md:hidden"
        onClick={() => setTerminalOpen(false)}
      />}
      <div
        className={cn(
          "flex flex-col border-t border-border bg-background",
          docked ? "agentsam-cli-dock" :
            "fixed inset-x-0 bottom-0 z-50 shadow-[0_-12px_40px_#00000066] md:left-14",
        )}
        style={{
          height: docked ? `${height * 100}%` : `min(${Math.round(height * 100)}dvh, calc(100dvh - env(safe-area-inset-top) - 3rem))`,
          paddingBottom: docked ? undefined : "env(safe-area-inset-bottom)",
        }}
      >
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize CLI"
          className="flex h-10 shrink-0 cursor-ns-resize touch-none items-center gap-2 border-b border-border px-2"
          onPointerDown={(event) => {
            if (event.button !== 0 || (event.target instanceof Element && event.target.closest("button"))) return;
            const drawer = event.currentTarget.parentElement;
            const availableHeight = docked ? drawer?.parentElement?.clientHeight : window.innerHeight;
            if (!drawer || !availableHeight) return;
            event.preventDefault();
            dragRef.current = {
              startY: event.clientY,
              startH: drawer.getBoundingClientRect().height / availableHeight,
              availableHeight,
            };
            window.addEventListener("pointermove", onPointerMove);
            window.addEventListener("pointerup", onPointerUp);
            window.addEventListener("pointercancel", onPointerUp);
          }}
        >
          <div className="mx-auto h-1 w-10 rounded-full bg-muted-foreground/40 md:mx-0" />
          <span className="hidden font-mono text-[11px] tracking-wide text-muted-foreground uppercase md:inline">
            CLI
          </span>
          <span className="hidden truncate font-mono text-[11px] text-clay md:inline">{project?.name ?? "No workspace"}</span>
          <div className="ml-auto flex items-center gap-0.5">
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Open CLI in side panel"
              onClick={() => {
                openSideTab("terminal", { ephemeral: false });
                setTerminalOpen(false);
              }}
            >
              <PanelRight className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Close CLI"
              onClick={() => setTerminalOpen(false)}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </div>
        <div className="min-h-0 flex-1">
          <TerminalPane variant="page" />
        </div>
      </div>
    </>
  );
}
