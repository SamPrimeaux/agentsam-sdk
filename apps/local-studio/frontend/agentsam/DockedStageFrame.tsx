import { useState, type CSSProperties, type DragEvent, type ReactNode, type Ref } from "react";
import { SIDE_STAGE_DOCK_DRAG_TYPE, sideDockAtPosition } from "../src/lib/work/side-stage-layout";

type Dock = "left" | "right";

export function DockedStageFrame({ stageRef, children, sideStage, separator, dock, onDockChange, width, focused, sideOpen, codeContext }: {
  stageRef?: Ref<HTMLDivElement>;
  children: ReactNode;
  sideStage?: ReactNode;
  separator?: ReactNode;
  dock: Dock;
  onDockChange: (dock: Dock) => void;
  width: number;
  focused: boolean;
  sideOpen: boolean;
  codeContext: boolean;
}) {
  const [dropDock, setDropDock] = useState<Dock | null>(null);
  const isStageDrag = (event: DragEvent) => event.dataTransfer.types.includes(SIDE_STAGE_DOCK_DRAG_TYPE);
  const dockAtEvent = (event: DragEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return sideDockAtPosition(event.clientX, bounds.left, bounds.width);
  };
  return (
    <div ref={stageRef} className="platform-console-stage"
      style={{ "--platform-assistant-width": width + "px" } as CSSProperties}
      data-code-context={codeContext ? "true" : "false"}
      data-side-dock={dock}
      data-side-open={sideOpen ? "true" : "false"}
      data-assistant-focused={focused && sideOpen ? "true" : "false"}
      data-stage-dock-drop={dropDock ?? undefined}
      onDragOver={event => {
        if (!isStageDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropDock(dockAtEvent(event));
      }}
      onDragLeave={event => {
        const related = event.relatedTarget;
        if (!(related instanceof Node) || !event.currentTarget.contains(related)) setDropDock(null);
      }}
      onDragEnd={() => setDropDock(null)}
      onDrop={event => {
        if (!isStageDrag(event)) return;
        event.preventDefault();
        setDropDock(null);
        onDockChange(dockAtEvent(event));
      }}>
      {children}
      {/* One mounted inspector and seam, regardless of dock direction. CSS
          moves these siblings without moving/reloading hosted DOM or iframes. */}
      {sideStage ? <>{separator}<aside id="agentsam-side-stage" className="platform-console-assistant" aria-label="Shared Side Stage">{sideStage}</aside></> : null}
    </div>
  );
}
