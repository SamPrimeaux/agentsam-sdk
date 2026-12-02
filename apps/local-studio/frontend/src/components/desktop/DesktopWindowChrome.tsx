import { ChevronLeft, ChevronRight, PanelLeft, PanelRight, Plus } from "lucide-react";
import { useNav } from "@inneranimalmedia/agentsam-nav";
import { useEffect } from "react";

/** Native traffic lights remain AppKit-owned; this row is only the webview content around them. */
export function DesktopWindowChrome({ title, onNew, sideOpen, onSideToggle, visible = true }: {
  title: string; onNew?: () => void; sideOpen: boolean; onSideToggle: () => void; visible?: boolean;
}) {
  const { open, toggle } = useNav();
  useEffect(() => {
    const sidebar = () => toggle();
    window.addEventListener("agentsam:desktop-toggle-sidebar", sidebar);
    return () => window.removeEventListener("agentsam:desktop-toggle-sidebar", sidebar);
  }, [toggle]);
  useEffect(() => {
    const side = () => onSideToggle();
    window.addEventListener("agentsam:desktop-toggle-side-stage", side);
    return () => window.removeEventListener("agentsam:desktop-toggle-side-stage", side);
  }, [onSideToggle]);
  if (!visible) return null;
  return <header className="as-desktop-window-chrome" aria-label="Desktop window toolbar" data-tauri-drag-region="">
    <span className="as-desktop-traffic-space" aria-hidden="true" data-tauri-drag-region="" />
    <button type="button" title={open ? "Close sidebar" : "Open sidebar"} aria-label={open ? "Close sidebar" : "Open sidebar"} aria-pressed={open} onClick={toggle}><PanelLeft size={17}/></button>
    <button type="button" title="Back" aria-label="Back" onClick={() => history.back()}><ChevronLeft size={17}/></button>
    <button type="button" title="Forward" aria-label="Forward" onClick={() => history.forward()}><ChevronRight size={17}/></button>
    <span className="as-desktop-window-context" title={title}>{title}</span>
    {onNew && <button type="button" title="New conversation" aria-label="New conversation" onClick={onNew}><Plus size={17}/></button>}
    <span className="as-desktop-drag-space" data-tauri-drag-region="" />
    <button type="button" title={sideOpen ? "Close Side Stage" : "Open Side Stage"} aria-label={sideOpen ? "Close Side Stage" : "Open Side Stage"} aria-pressed={sideOpen} onClick={onSideToggle}><PanelRight size={18}/></button>
  </header>;
}
