import type {CSSProperties, ReactNode} from 'react';
import {AudioLines, Camera, Code2, Image as ImageIcon, Sparkles} from 'lucide-react';
import {ASK_AGENTSAM_ACTIONS, type AskAgentSamHost, type AskAgentSamTarget} from './ask-agentsam';

const ICONS = {camera: Camera, 'audio-lines': AudioLines, code: Code2, image: ImageIcon} as const;

function Control({className, label, onPress, children}: {className: string; label?: string; onPress?: () => void; children: ReactNode}) {
  return onPress
    ? <button type="button" className={className} aria-label={label} onClick={onPress}>{children}</button>
    : <div className={className} aria-hidden={label ? undefined : true}>{children}</div>;
}

export function AskAgentSamWidget({host, compact = false}: {host?: AskAgentSamHost; compact?: boolean}) {
  const press = (target: AskAgentSamTarget) => (host ? () => host.launch(target) : undefined);
  const mark = host?.markSrc
    ? <span className="agentsam-ask__mark" aria-hidden="true" style={{'--agentsam-ask-mark': `url("${host.markSrc}")`} as CSSProperties} />
    : <Sparkles size={22} aria-hidden="true" />;
  return (
    <div className="agentsam-ask" data-compact={compact || undefined}>
      <Control className="agentsam-ask__pill" label="Ask AgentSam" onPress={press('chat')}>{mark}<span>Ask AgentSam</span></Control>
      <div className="agentsam-ask__actions" role="group" aria-label="AgentSam shortcuts">
        {ASK_AGENTSAM_ACTIONS.map(action => {
          const Icon = ICONS[action.icon];
          return <Control key={action.id} className="agentsam-ask__action" label={action.label} onPress={press(action.id)}><Icon size={22} aria-hidden="true" /></Control>;
        })}
      </div>
    </div>
  );
}
