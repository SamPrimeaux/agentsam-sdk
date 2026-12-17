import { useCompanionMotion } from './CompanionMotion';
import { useEffect, useState } from 'react';
import { useWorkStore } from '@/lib/work/store';
import type { ChatAttachmentReference } from '@/lib/content/chat-images';
import { ConversationAttachmentCard } from '@/components/workbench/thread';
import { List, ShieldCheck, Fingerprint, Mail, Settings, Pencil, MessageSquare, LoaderCircle, Target } from 'lucide-react';
import { CodeApprovalMenu } from '@/components/workbench/code-approval-menu';
import { CompanionIdentityCards } from './CompanionIdentityCards';
import { AgentProfileHero } from '@inneranimalmedia/agentsam-settings/frontend';
import '@inneranimalmedia/agentsam-settings/frontend/styles.css';
import { useCompanionSettings } from './CompanionContext';
import { companionStateAsset, INNERANIMAL_COMPANIONS, type CompanionProfile } from './companions';

export function CompanionPortrait({ companion, state = 'idle', animate = false }: {
  companion: CompanionProfile;
  state?: string;
  animate?: boolean;
}) {
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const still = companion.portraitUrl || companion.avatarUrl;
  const animated = animate ? companionStateAsset(companion, state) : null;
  const candidates = [animated, still, companion.avatarUrl];
  const src = candidates.find((url): url is string => !!url && !failed.has(url));
  return <span className="agentsam-companion-portrait" aria-hidden="true">
    {src ? <picture>
      {still && !failed.has(still) && <source media="(prefers-reduced-motion: reduce)" srcSet={still} />}
      <img src={src} data-companion-motion={src === animated ? "true" : undefined} alt="" draggable={false} onError={event => {
        let failedSource = src;
        try {
          if (still && event.currentTarget.currentSrc === new URL(still, document.baseURI).href) failedSource = still;
        } catch { /* An invalid image source is handled by the fallback. */ }
        setFailed(previous => new Set([...previous, failedSource]));
      }} />
    </picture> : <span>{companion.name.slice(0, 1).toUpperCase()}</span>}
  </span>;
}

export function CompanionStage() {
  const { activeCompanion, settings, loading, saving, error, save, refresh } = useCompanionSettings();
  const motion = useCompanionMotion();
  const chat = useWorkStore(s => s.chats.find(c => c.id === (s.activeApplication === 'code' ? s.activeCodeSessionId : s.activeChatId)));
  const working = useWorkStore(s => !!chat && s.streamingIds.includes(chat.id));
  const goal = useWorkStore(s => chat ? s.goals[chat.id] : undefined);
  const [panel, setPanel] = useState<'Activity' | 'Approvals' | 'Identity' | 'Mail'>('Activity');
  const [choosing, setChoosing] = useState(false);
  const messages = chat?.messages ?? [];
  const requests = messages.filter(m => m.role === 'user' && m.id !== 'welcome-msg').reverse();
  const files = new Map<string, ChatAttachmentReference>();
  if (panel === 'Activity') {
    for (const message of messages) {
      const attachments = message.metadata?.attachments;
      if (Array.isArray(attachments)) for (const file of attachments as ChatAttachmentReference[]) {
        if (file?.id) files.set(file.id, file);
      }
    }
  }
  const groups = new Map<string, typeof requests>();
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  for (const request of requests) {
    const date = new Date(request.createdAt);
    const label = date.toDateString() === today.toDateString() ? 'Today'
      : date.toDateString() === yesterday.toDateString() ? 'Yesterday' : date.toLocaleDateString();
    const list = groups.get(label) ?? [];
    list.push(request);
    groups.set(label, list);
  }
  const choices = [
    ...INNERANIMAL_COMPANIONS.filter(profile => profile.selectable),
    ...settings.customCompanions.map(profile => ({ id: profile.id, name: profile.name, portraitUrl: profile.imageUrl })),
  ];
  return <div className="agentsam-companion-stage">
    <AgentProfileHero className="agentsam-companion-hero" name={activeCompanion.name}
      subtitle={<span role="status" className="companion-presence" data-working={working}>
        {working && <LoaderCircle size={14} className="motion-safe:animate-spin" aria-hidden="true" />}
        {working ? 'Working' : 'Ready'}
      </span>}
      actions={<button type="button" className="agent-identity-edit" aria-label="Change companion"
        onClick={() => { setPanel('Identity'); setChoosing(true); }}><Pencil size={15} /></button>}
      portrait={<CompanionPortrait key={activeCompanion.id} companion={activeCompanion}
        state={motion && motion.surface === chat?.id ? motion.state : working ? 'working' : 'idle'} animate />}>
      <nav className="companion-switch" aria-label="Companion views">
        {([['Activity', List], ['Approvals', ShieldCheck], ['Identity', Fingerprint], ['Mail', Mail]] as const).map(([name, Icon]) =>
          <button type="button" key={name} title={name} aria-label={name} aria-pressed={panel === name}
            onClick={() => setPanel(name)}><Icon size={18} /><span>{name}</span></button>)}
      </nav>
    </AgentProfileHero>
    {panel === 'Activity' && <section className="companion-log" aria-label="Conversation activity">
      {goal && <div className="companion-entry"><Target size={17} /><div><strong>{goal.title}</strong>
        <small>{goal.status === 'paused' ? 'Paused goal' : 'Current goal'}</small></div></div>}
      <h3>Conversation activity</h3>
      {!requests.length && <p>Requests from this conversation will appear here.</p>}
      {Array.from(groups, ([label, items]) => <details key={label} open>
        <summary>{label} · {items.length}</summary>
        {items.map(request => <div className="companion-entry" key={request.id}>
          <MessageSquare size={15} aria-hidden="true" />
          <div><strong>{request.content.trim() || 'Attachment'}</strong>
            <small>{working && request === requests[0] ? 'Working · ' : ''}
              {new Date(request.createdAt).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'})}</small></div>
        </div>)}
      </details>)}
    </section>}
    {panel === 'Activity' && <section className="companion-log" aria-label="Conversation files">
      <h3>Uploaded files</h3>
      {!files.size && <p>No uploads in this conversation.</p>}
      {chat && Array.from(files.values(), file =>
        <ConversationAttachmentCard key={file.id} refInfo={file} chatId={chat.id} />)}
    </section>}
    {panel === 'Approvals' && <section className="companion-log" aria-label="Account approvals"><CodeApprovalMenu inline /></section>}
    {panel === 'Mail' && <CompanionMail />}
    {panel === 'Identity' && <>
    <section className="agentsam-companion-details" aria-label="Companion profile">
      <h3>{activeCompanion.role}</h3>
      <p>{activeCompanion.description}</p>
      {activeCompanion.personality?.length ? <ul aria-label="Personality">
        {activeCompanion.personality.map(trait => <li key={trait}>{trait}</li>)}
      </ul> : null}
    </section>
    <section className="agentsam-companion-details" aria-label="SOUL and MEMORY">
      <a className="companion-settings-link" href="/admin/settings/agents"><Settings size={16} /> Agent settings</a>
      <CompanionIdentityCards />
      {choosing && <div className="agent-companion-picker agentsam-companion-picker" aria-label="Change companion">
        {choices.map(profile => <button type="button" key={profile.id} disabled={saving || loading}
          aria-pressed={profile.id === settings.activeId} onClick={() => {
            if (profile.id === settings.activeId) return;
            void save({ ...settings, activeId: profile.id }).then(() => setChoosing(false)).catch(() => {});
          }}>
          {profile.portraitUrl ? <img src={profile.portraitUrl} alt="" loading="lazy" /> : null}
          <span>{profile.name}</span>
        </button>)}
      </div>}
      {saving && <p role="status">Saving companion…</p>}
      {error && <p role="alert">{error} <button type="button" className="underline" onClick={() => void refresh()}>Reload companions</button></p>}
    </section>
    </>}
  </div>;
}

type AgentMailbox = { id: string; address: string; display_name?: string; agent_id: string; status: string; can_receive?: number | boolean; can_send?: number | boolean; verification_status?: string };
type MailPreview = { id: string; subject: string; from: string; receivedLabel?: string; body?: string; preview?: string; unread?: boolean };
async function companionMailRequest<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', signal });
  if (!response.ok) throw new Error('Mail service unavailable (' + response.status + ')');
  const data = await response.json();
  if (data?.ok !== true) throw new Error('Mail service returned an invalid response');
  return data as T;
}
function CompanionMail() {
  const [addresses, setAddresses] = useState<AgentMailbox[] | null>(null);
  const [selected, setSelected] = useState('');
  const [threads, setThreads] = useState<{ addressId: string; items: MailPreview[] } | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setError('');
    setAddresses(null);
    companionMailRequest<{ addresses: AgentMailbox[] }>('/api/mail/addresses', abort.signal)
      .then(data => {
        if (abort.signal.aborted) return;
        if (!Array.isArray(data.addresses)) throw new Error('Invalid mailbox list');
        const owned = data.addresses.filter(item => item.agent_id && item.id && item.address);
        setAddresses(owned);
        setSelected(previous => owned.some(item => item.id === previous) ? previous : owned[0]?.id || '');
      }).catch(e => { if (!abort.signal.aborted) setError(String(e.message || e)); });
    return () => abort.abort();
  }, [revision]);
  const mailbox = addresses?.find(item => item.id === selected);
  const activeAddressId = mailbox?.status === 'active' ? mailbox.id : '';
  useEffect(() => {
    setThreads(null);
    if (!activeAddressId) return;
    const abort = new AbortController();
    setError('');
    companionMailRequest<{ threads: MailPreview[] }>('/api/mail/threads?addressId=' + encodeURIComponent(activeAddressId), abort.signal)
      .then(data => {
        if (abort.signal.aborted) return;
        if (!Array.isArray(data.threads)) throw new Error('Invalid mailbox response');
        setThreads({ addressId: activeAddressId, items: data.threads });
      }).catch(e => { if (!abort.signal.aborted) setError(String(e.message || e)); });
    return () => abort.abort();
  }, [activeAddressId, revision]);
  const items = threads?.addressId === activeAddressId ? threads.items : null;
  return <section className="companion-log companion-mail" aria-label="Agent mail">
    <div className="companion-panel-heading"><h3>Agent mail</h3><button type="button" onClick={() => setRevision(v => v + 1)}>Refresh</button></div>
    {error && <p role="alert">{error}</p>}
    {addresses === null && !error && <p role="status">Loading agent mailboxes…</p>}
    {addresses?.length === 0 && <p>No agent mailboxes yet. Reserve an address in Agent settings.</p>}
    {addresses && addresses.length > 0 && <label>Agent mailbox<select value={selected} onChange={e => { setError(''); setSelected(e.target.value); }}>
      {addresses.map(item => <option key={item.id} value={item.id}>{item.address}</option>)}
    </select></label>}
    {mailbox && <p role="status">{mailbox.status === 'pending' ? 'Address reserved — routing and sender verification still required.' : 'Mailbox status: ' + mailbox.status}</p>}
    {activeAddressId && !items && !error && <p role="status">Loading messages…</p>}
    {items?.length === 0 && <p>No messages in this mailbox.</p>}
    {items?.map(item => <details key={item.id} className="companion-mail-message">
      <summary><strong>{item.subject || '(no subject)'}</strong>{item.unread ? ' · Unread' : ''}<small>{item.from} · {item.receivedLabel}</small></summary>
      <p>{item.body || item.preview || 'No message body.'}</p>
    </details>)}
    <div className="companion-panel-links"><a href="/admin/mail">Open Mail</a><a href="/admin/settings/agents">Manage agent email</a></div>
  </section>;
}
