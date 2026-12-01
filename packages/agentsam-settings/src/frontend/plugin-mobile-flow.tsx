import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Link, Shield } from "lucide-react";

const choices = [
  { id: "ask", title: "Always ask", description: "AgentSam will ask before reading or making changes." },
  { id: "read", title: "Allow read actions", description: "AgentSam can read without asking, but will ask before making changes." },
  { id: "low-risk", title: "Allow low-risk actions", badge: "Default", description: "AgentSam will automatically approve low-risk actions but may deny actions involving sensitive information." },
  { id: "all", title: "Allow all actions", badge: "Elevated risk", description: "AgentSam won’t ask before reading or taking action. This comes with elevated risk." },
];

/** Interaction draft only. The host will supply persisted plugin overrides later. */
export function PluginMobileFlow({ name, connectionStatus, onConnection }: { name: string; connectionStatus: string; onConnection: () => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (open) dialog.current?.showModal(); else dialog.current?.close(); }, [open]);
  return <>
    <div className="plugin-mobile-rows">
      <button type="button" onClick={onConnection}><Link size={22}/><span>Connection</span><small>{connectionStatus}</small><ChevronRight size={18}/></button>
      <button type="button" onClick={() => setOpen(true)}><Shield size={22}/><span>Permissions</span><small>{choices.find(choice => choice.id === draft)?.title || "Default"}</small><ChevronRight size={18}/></button>
    </div>
    <dialog ref={dialog} className="plugin-permission-screen" onCancel={() => setOpen(false)} onClose={() => setOpen(false)} aria-labelledby="plugin-permission-title">
      <header><button type="button" aria-label="Back to plugin" onClick={() => setOpen(false)}><ArrowLeft size={24}/></button><h2 id="plugin-permission-title">{name}</h2></header>
      <p className="plugin-permission-draft">Preview · permission changes are not saved yet.</p>
      <div className="plugin-permission-options" role="radiogroup" aria-label="When AgentSam asks for permission">
        {choices.map(choice => <button key={choice.id} type="button" role="radio" aria-checked={(draft || "low-risk") === choice.id} onClick={() => setDraft(choice.id)}>
          <span><strong>{choice.title}</strong>{choice.badge && <em data-risk={choice.id === "all"}>{choice.badge}</em>}<p>{choice.description}</p></span>
          <i>{(draft || "low-risk") === choice.id ? <Check size={18}/> : null}</i>
        </button>)}
      </div>
      <p>Choose when AgentSam should ask for permission when using this plugin.</p>
      <button type="button" className="plugin-permission-reset" onClick={() => setDraft(null)}>Reset to default</button>
      <p>Clear this plugin’s override to use your default setting.</p>
    </dialog>
  </>;
}
