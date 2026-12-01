import { ChevronRight, Link } from "lucide-react";

/** Mobile shortcut to the real connection controls; permission editing is not exposed until it is persisted. */
export function PluginMobileFlow({ connectionStatus, onConnection }: { connectionStatus: string; onConnection: () => void }) {
  return (
    <div className="plugin-mobile-rows">
      <button type="button" onClick={onConnection}>
        <Link size={22}/>
        <span>Connection</span>
        <small>{connectionStatus}</small>
        <ChevronRight size={18}/>
      </button>
    </div>
  );
}
