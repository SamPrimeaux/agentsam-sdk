import { StarterIcon } from './brand/StarterIcon';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Check, ChevronDown, FolderOpen, Layers, Paperclip, Upload } from 'lucide-react';
import './studio-chat-pane.css';

type Message = { id: string; role: 'user' | 'agent'; text: string; at: string };
export type DesignSystemOption = { id: string; name: string };
export type StudioChat = {
  artifactId: string; title: string; kind: string; messages: Message[];
  draft: string; setDraft: (value: string) => void; send: () => void; ask: (text: string) => void;
  systems: DesignSystemOption[]; systemId: string; setSystemId: (id: string) => void;
};

const threadKey = (id: string) => 'dsx.chat.v1.' + id;
const systemKey = (id: string) => 'dsx.chat.system.v1.' + id;
const readThread = (id: string): Message[] => { try { return JSON.parse(localStorage.getItem(threadKey(id)) || '[]') || []; } catch { return []; } };
const readSystem = (id: string) => { try { return localStorage.getItem(systemKey(id)) || ''; } catch { return ''; } };

/** One thread per document, shared by the docked chat pane and the full-canvas floating composer. */
export function useStudioChat(artifactId: string, title: string, kind: string, systems: DesignSystemOption[], onSend?: (prompt: string) => void): StudioChat {
  const [messages, setMessages] = useState<Message[]>(() => readThread(artifactId));
  const [draft, setDraft] = useState('');
  const [systemId, setSystem] = useState(() => readSystem(artifactId) || systems[0]?.id || '');
  useEffect(() => { setMessages(readThread(artifactId)); setDraft(''); setSystem(readSystem(artifactId) || systems[0]?.id || ''); }, [artifactId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (artifactId) try { localStorage.setItem(threadKey(artifactId), JSON.stringify(messages.slice(-200))); } catch { /* non-fatal */ } }, [artifactId, messages]);
  const setSystemId = useCallback((id: string) => { setSystem(id); try { localStorage.setItem(systemKey(artifactId), id); } catch { /* non-fatal */ } }, [artifactId]);
  const send = useCallback(() => {
    const text = draft.trim(); if (!text) return;
    const at = new Date().toISOString();
    setMessages(list => [...list, { id: 'm' + at + list.length, role: 'user', text, at }]);
    setDraft('');
    onSend?.(text);
  }, [draft, onSend]);
  const ask = useCallback((text: string) => {
    const at = new Date().toISOString();
    setMessages(list => [...list, { id: 'm' + at + list.length, role: 'user', text, at }]);
    onSend?.(text);
  }, [onSend]);
  return { artifactId, title, kind, messages, draft, setDraft, send, ask, systems, systemId, setSystemId };
}

function Composer({ chat, placeholder, className = '' }: { chat: StudioChat; placeholder: string; className?: string }) {
  const submit = (event?: FormEvent) => { event?.preventDefault(); chat.send(); };
  return (
    <form className={'scp-composer ' + className} onSubmit={submit}>
      <textarea rows={1} value={chat.draft} placeholder={placeholder} aria-label={'Message AgentSam about ' + chat.title} onChange={e => chat.setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }} />
      <div className="scp-row">
        <button type="button" className="scp-attach" aria-label="Attach" title="Attach"><Paperclip size={15} /></button>
        <button type="submit" className="scp-send" aria-label="Send" disabled={!chat.draft.trim()}><ArrowUp size={15} /></button>
      </div>
    </form>
  );
}

export function FloatingComposer({ chat }: { chat: StudioChat }) { return <Composer chat={chat} placeholder="Describe a change" className="floating" />; }

function SystemChip({ chat }: { chat: StudioChat }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close); return () => document.removeEventListener('mousedown', close);
  }, [open]);
  if (!chat.systems.length) return null;
  const current = chat.systems.find(item => item.id === chat.systemId) || chat.systems[0];
  return (
    <div className="scp-system" ref={box}>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(v => !v)}>Design system: <b>{current.name}</b><ChevronDown size={13} /></button>
      {open ? <div className="scp-menu" role="listbox">{chat.systems.map(item => <button key={item.id} type="button" role="option" aria-selected={item.id === current.id} onClick={() => { chat.setSystemId(item.id); setOpen(false); }}><span>{item.name}</span>{item.id === current.id ? <Check size={14} /> : null}</button>)}</div> : null}
    </div>
  );
}

const NOUNS: Record<string, string> = { presentation: 'a presentation', document: 'a document', spreadsheet: 'a spreadsheet', data: 'a data story', system: 'a design system', page: 'a page', design: 'a design', whiteboard: 'a whiteboard' };

export function StudioChatPane({ chat }: { chat: StudioChat }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [chat.messages.length]);
  return (
    <div className="scp-root">
      <div className="scp-thread" role="log" aria-live="polite">
        {chat.messages.length === 0 ? (
          <div className="scp-empty">
            <StarterIcon entry={chat.kind} size={72} className="scp-empty-icon" title={chat.kind} />
            {chat.kind === 'system' ? <>
              <h2>What should this design system be built from?</h2>
              <div className="scp-starters">
                <button type="button" onClick={() => chat.ask('Sync this design system from a GitHub repository: import its tokens and components from code.')}><span><FolderOpen size={14} /></span><div><strong>Sync from GitHub</strong><small>Point AgentSam at a repository; it imports tokens and components from code.</small></div></button>
                <button type="button" onClick={() => chat.ask('Build this design system from my connected tools. Ask me a few questions first if you need to.')}><span><Layers size={14} /></span><div><strong>Build from connectors</strong><small>AgentSam builds from your connected tools, or asks you a few questions first.</small></div></button>
                <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('primetech:system-upload'))}><span><Upload size={14} /></span><div><strong>Upload brand files</strong><small>Drop in logos, fonts, guidelines and token files. AgentSam drafts from them.</small></div></button>
              </div>
            </> : <>
              <h2>Describe an idea and turn it into {NOUNS[chat.kind] || 'a ' + chat.kind}</h2>
              <SystemChip chat={chat} />
            </>}
          </div>
        ) : chat.messages.map(m => <div key={m.id} className={'scp-msg ' + m.role}><p>{m.text}</p></div>)}
        <div ref={end} />
      </div>
      <Composer chat={chat} placeholder="Reply" />
    </div>
  );
}
