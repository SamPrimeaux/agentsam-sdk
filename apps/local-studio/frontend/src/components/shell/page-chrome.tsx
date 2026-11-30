import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Shared page frame for consistent titles, actions, toolbars and scroll regions. */
export function PageChrome({
  title,
  subtitle,
  eyebrow,
  breadcrumbs,
  leading,
  actions,
  toolbar,
  children,
  className,
  headerClassName,
  toolbarClassName,
  contentClassName,
  contentAriaLabel,
  dataAttributes,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  eyebrow?: ReactNode;
  breadcrumbs?: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
  toolbar?: ReactNode;
  children?: ReactNode;
  className?: string;
  headerClassName?: string;
  toolbarClassName?: string;
  contentClassName?: string;
  contentAriaLabel?: string;
  dataAttributes?: Record<`data-${string}`, string | undefined>;
}) {
  return (
    <div {...dataAttributes} className={cn("flex h-full min-h-0 min-w-0 flex-col overflow-hidden", className)}>
      <header className={cn("flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3", headerClassName)}>
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {leading ? <div className="shrink-0">{leading}</div> : null}
          <div className="min-w-0 flex-1">
            {breadcrumbs ? <div className="mb-1 min-w-0 text-xs text-muted-foreground">{breadcrumbs}</div> : null}
            {eyebrow ? <div className="mb-1 text-[10px] font-semibold uppercase tracking-[.12em] text-muted-foreground">{eyebrow}</div> : null}
            <div className="truncate text-lg font-semibold tracking-tight text-foreground">{title}</div>
            {subtitle ? <div className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</div> : null}
          </div>
        </div>
        {actions ? <div className="flex min-w-0 max-w-full shrink-0 items-center gap-1 overflow-x-auto">{actions}</div> : null}
      </header>
      {toolbar ? <div className={cn("flex min-h-11 shrink-0 items-center gap-2 overflow-x-auto border-b border-border px-4 py-2", toolbarClassName)}>{toolbar}</div> : null}
      <div className={cn("min-h-0 min-w-0 flex-1", contentClassName)} aria-label={contentAriaLabel} role={contentAriaLabel ? "region" : undefined}>{children}</div>
    </div>
  );
}
