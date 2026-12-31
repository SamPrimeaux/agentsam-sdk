import type { ReactNode } from "react";

export function cx(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

/** Portable icon help: hover and keyboard-focus visible, independent of host tooltip providers. */
export function Tooltip({text,children}:{text:string;children:ReactNode}) {
  return <span className="group relative inline-flex">
    {children}
    <span role="tooltip" className="pointer-events-none absolute left-1/2 top-full z-[300] mt-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-background px-2 py-1.5 text-[11px] text-foreground shadow-lg group-hover:block group-focus-within:block">
      {text}
    </span>
  </span>;
}

export function PreferenceRow({
  label,
  description,
  value,
  trailing,
}: {
  label: string;
  description: string;
  value?: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex min-h-[48px] items-center justify-between gap-4 border-b border-border/60 py-2.5 last:border-b-0">
      <div className="min-w-0">
        <div className="text-[12px] font-medium text-foreground">{label}</div>
        <div className="mt-0.5 text-[10px] leading-4 text-muted-foreground">{description}</div>
      </div>
      <div className="shrink-0">
        {trailing ?? <span className="text-[11px] text-muted-foreground">{value}</span>}
      </div>
    </div>
  );
}

export function Toggle({
  label,
  enabled,
  onChange,
}: {
  label: string;
  enabled: boolean;
  onChange?: (enabled: boolean) => void;
}) {
  return (
    <Tooltip text={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={enabled}
        onClick={() => onChange?.(!enabled)}
        className={cx(
          "relative h-5 w-9 rounded-full border transition-colors",
          enabled ? "border-foreground/20 bg-foreground" : "border-border bg-muted",
        )}
      >
        <span
          className={cx(
            "absolute left-0 top-0.5 size-4 rounded-full transition-transform",
            enabled ? "translate-x-[17px] bg-background" : "translate-x-0.5 bg-muted-foreground",
          )}
        />
      </button>
    </Tooltip>
  );
}
