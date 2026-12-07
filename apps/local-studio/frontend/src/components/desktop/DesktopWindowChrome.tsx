import { PanelLeft, PanelRight } from "lucide-react";
import { useNav } from "@inneranimalmedia/agentsam-nav";
import { useEffect } from "react";

/** Shared, compact native desktop frame. Product-specific controls are
 * supplied by AgentSam or Code; the frame never merges their navigation.
 */
export function DesktopWindowChrome({ sideOpen, onSideToggle, showAgentSamControls = false, visible = true }: {
  sideOpen: boolean;
  onSideToggle: () => void;
  showAgentSamControls?: boolean;
  visible?: boolean;
}) {
  const { open, toggle } = useNav();
  useEffect(() => {
    const sidebar = () => toggle();
    window.addEventListener("agentsam:desktop-toggle-sidebar", sidebar);
    return () => window.removeEventListener("agentsam:desktop-toggle-sidebar", sidebar);
  }, [toggle]);

  if (!visible) return null;

  return <header className="as-desktop-window-chrome" aria-label="Desktop window controls" data-tauri-drag-region="">
    <div className="as-desktop-window-leading">
      <span className="as-desktop-traffic-space" aria-hidden="true" data-tauri-drag-region="" />
      <button type="button" className="as-desktop-menu-toggle" title={open ? "Close main menu" : "Open main menu"} aria-label={open ? "Close main menu" : "Open main menu"} aria-expanded={open} aria-keyshortcuts="Meta+Shift+S" onClick={toggle}>
        <PanelLeft size={14} aria-hidden="true"/>
      </button>
      {showAgentSamControls ? <div id="agentsam-desktop-thread-nav-slot" className="as-desktop-thread-nav-slot" aria-label="Thread history"/> : null}
    </div>
    <div className="as-desktop-window-center">
      <div id="agentsam-chat-header-mode-slot" className="as-desktop-window-mode-slot" />
    </div>
    <div className="as-desktop-window-trailing" data-tauri-drag-region="">
      <button type="button" className="as-desktop-side-stage-toggle" title={sideOpen ? "Close Side Stage" : "Open Side Stage"} aria-label={sideOpen ? "Close Side Stage" : "Open Side Stage"} aria-pressed={sideOpen} onClick={onSideToggle}>
        <PanelRight size={14} aria-hidden="true"/>
      </button>
    </div>
  </header>;
}
