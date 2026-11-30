import { ResizableStageHandle } from "@inneranimalmedia/agentsam-workbench/shell";
import { cn } from "@/lib/utils";

export function SplitHandle({
  axis = "x",
  onDrag,
  onDragEnd,
  onDoubleClick,
  label,
  className,
  value,
  min,
  max,
}: {
  axis?: "x" | "y";
  onDrag: (deltaPx: number) => void;
  onDragEnd?: () => void;
  onDoubleClick?: () => void;
  label: string;
  className?: string;
  value?: number;
  min?: number;
  max?: number;
}) {
  return (
    <ResizableStageHandle
      axis={axis}
      onDrag={onDrag}
      onDragEnd={onDragEnd}
      onDoubleClick={onDoubleClick}
      label={label}
      value={value}
      min={min}
      max={max}
      className={cn("studio-separator", axis === "y" && "is-row", className)}
      bodyResizeAttribute="data-resizing"
      bodyHoverAttribute="data-split-hover"
    />
  );
}
