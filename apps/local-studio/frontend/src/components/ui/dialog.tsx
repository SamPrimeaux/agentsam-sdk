import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { cn } from "@/lib/utils";
import "./popup.css";

function Dialog(props: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root {...props} />;
}

function DialogTrigger(props: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger {...props} />;
}

function DialogClose(props: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close {...props} />;
}

function DialogPortal({
  portalToBody = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal> & { portalToBody?: boolean }) {
  const container =
    portalToBody || typeof document === "undefined"
      ? undefined
      : document.querySelector<HTMLElement>(".agentsam-shell") || undefined;
  return <DialogPrimitive.Portal container={container} {...props} />;
}

function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return <DialogPrimitive.Overlay className={cn("agentsam-dialog-overlay fixed inset-0 z-[120]", className)} {...props} />;
}

function DialogContent({
  className,
  children,
  portalToBody = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { portalToBody?: boolean }) {
  return (
    <DialogPortal portalToBody={portalToBody}>
      <DialogOverlay />
      <DialogPrimitive.Content
        className={cn(
          "agentsam-dialog-surface fixed left-1/2 top-1/2 z-[121] grid w-[min(36rem,calc(100vw-2rem))] max-h-[min(82dvh,calc(100dvh-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl p-6 outline-none",
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title className={cn("text-lg font-semibold tracking-tight", className)} {...props} />;
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description className={cn("mt-1 text-sm leading-5 text-muted-foreground", className)} {...props} />;
}

export { Dialog, DialogTrigger, DialogClose, DialogContent, DialogTitle, DialogDescription };
