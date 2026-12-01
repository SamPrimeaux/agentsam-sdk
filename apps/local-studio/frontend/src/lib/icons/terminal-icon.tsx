import { forwardRef, useId } from "react";
import type { LucideProps } from "lucide-react";

/** AgentSam Terminal mark — same geometry as the canonical R2 SVG. */
export const TerminalIcon = forwardRef<SVGSVGElement, LucideProps>(
  ({ size = 24, color = "currentColor", strokeWidth = 3.2, absoluteStrokeWidth, ...props }, ref) => (
    <svg ref={ref} xmlns="http://www.w3.org/2000/svg" width={size} height={size}
      viewBox="0 0 24 24" fill="none" stroke={color}
      strokeWidth={absoluteStrokeWidth && typeof size === "number" ? Number(strokeWidth) * 24 / size : strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M4 8l6 4-6 4M14 16h6" />
    </svg>
  ),
);
TerminalIcon.displayName = "TerminalIcon";

/** Application identity for catalog rows and launchers. */
export const TerminalAppIcon = forwardRef<SVGSVGElement, LucideProps>(
  ({ size = 24, color: _color, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absolute, ...props }, ref) => {
    const gradientId = useId();
    return <svg ref={ref} xmlns="http://www.w3.org/2000/svg" width={size} height={size}
      viewBox="0 0 64 64" fill="none" {...props}>
      <defs><linearGradient id={gradientId} x1="0" y1="0" x2=".3" y2="1"><stop stopColor="#363638" /><stop offset="1" stopColor="#111113" /></linearGradient></defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${gradientId})`} stroke="#505052" />
      <path d="m18 24 10 8-10 8m16 0h13" stroke="#ededed" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>;
  },
);
TerminalAppIcon.displayName = "TerminalAppIcon";

/** Cloud/remote variant, using the existing AgentSam Code identity geometry. */
export const CloudTerminalIcon = forwardRef<SVGSVGElement, LucideProps>(
  ({ size=24, color="currentColor", strokeWidth=3.5, absoluteStrokeWidth, ...props }, ref) => (
    <svg ref={ref} xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 72 56" fill="none" stroke={color} strokeWidth={absoluteStrokeWidth && typeof size==="number" ? Number(strokeWidth)*72/size : strokeWidth} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M20 48C9.9 48 3 41.4 3 32.5c0-8 5.7-14.6 13.6-15.7C19 8.7 26.5 3 35.5 3c10 0 18.1 7.1 19.8 16.5C63 21 69 27.1 69 34.7 69 42.5 62.5 48 54 48h-8l-4 4H30l-4-4z"/>
      <path d="m25 23 8 8-8 8m13 0h13"/>
    </svg>
  )
);
CloudTerminalIcon.displayName = "CloudTerminalIcon";
