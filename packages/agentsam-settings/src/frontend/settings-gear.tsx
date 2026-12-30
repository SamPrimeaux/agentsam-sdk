import { Settings } from "lucide-react";

/** Clean gear trigger for modular settings. Host owns opening the shell. */
export function SettingsGearButton({ onOpen, label = "Open settings" }: {
  onOpen: () => void; label?: string;
}) {
  return <button type="button" onClick={onOpen} aria-label={label} title={label}
    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-border text-foreground transition hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2">
    <Settings size={18} strokeWidth={1.75} aria-hidden="true" />
  </button>;
}
