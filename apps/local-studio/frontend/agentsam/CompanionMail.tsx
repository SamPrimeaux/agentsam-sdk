import { useEffect, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Forward, Inbox, LoaderCircle, Mail, Paperclip, RefreshCw, Reply, Send, Settings, ShieldCheck, X } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { IconAction } from '@/components/ui/icon-action';
import { CodeApprovalMenu } from '@/components/workbench/code-approval-menu';

/**
 * Agent mailbox inside the companion panel.
 *
 * This is the mini-mailbox: a connected agent address shows its real inbox
 * and sent mail here, and a message opens in a modal reader. It never
 * redirects to the full-page mailbox — that stays an explicit
 * "Open full mail" link, because both interfaces are wanted.
 *
 * Data comes only from the account-owned mail API:
 *   GET  /api/mail/addresses                     agent mailboxes + status
 *   GET  /api/mail/threads?addressId=&folder=    inbox | sent previews
 *   GET  /api/mail/threads/:threadId             full thread (marks read)
 *   POST /api/mail/messages                      reply / forward (queued)
 */

type AgentMailbox = {
  id: string;
  address: string;
  display_name?: string;
  agent_id: string;
  provider?: string;
  status: string;
  can_receive?: number | boolean;
  can_send?: number | boolean;
  verification_status?: string;
};

type MailFolder = 'inbox' | 'sent';

type MailPreview = {
  id: string;
  threadId: string;
  externalMessageId?: string;
  subject: string;
  from: string;
  to: string;
  body?: string;
  preview?: string;
  createdAt?: string;
  receivedLabel?: string;
  unread?: boolean;
  direction?: string;
  status?: string;
  hasAttachments?: boolean;
};

type MailMessage = {
  id: string;
  threadId?: string;
  externalMessageId?: string;
  subject: string;
  from: string;
  to: string;
  body?: string;
  createdAt?: string;
  direction?: string;
  status?: string;
  attachments?: Array<{ id: string; filename: string; size?: number }>;
};

type ComposeState = {
  mode: 'reply' | 'forward';
  to: string;
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  sending: boolean;
  error: string;
};

const truthy = (value: number | boolean | undefined) => value === true || Number(value) === 1;

function canSendFrom(mailbox: AgentMailbox | undefined): boolean {
  if (!mailbox || mailbox.status !== 'active' || !truthy(mailbox.can_send)) return false;
  // Gmail mailboxes carry their grant on the connection; domain providers
  // must additionally show a verified sender, matching the send endpoint.
  return mailbox.provider === 'google_gmail' || mailbox.verification_status === 'verified';
}

function formatMailTime(item: { createdAt?: string; receivedLabel?: string }): string {
  if (item.createdAt) {
    const date = new Date(item.createdAt);
    if (!Number.isNaN(date.getTime())) {
      const now = new Date();
      if (date.toDateString() === now.toDateString()) {
        return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      }
      const yesterday = new Date(now);
      yesterday.setDate(now.getDate() - 1);
      if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
      return date.toLocaleDateString([], date.getFullYear() === now.getFullYear()
        ? { month: 'short', day: 'numeric' }
        : { month: 'short', day: 'numeric', year: 'numeric' });
    }
  }
  return item.receivedLabel || '';
}

function formatMailDateTime(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

const stripSubjectPrefix = (subject: string, prefix: string) =>
  new RegExp('^' + prefix + ':\\s*', 'i').test(subject) ? subject : prefix + ': ' + subject;

async function companionMailRequest<T>(path: string, signal?: AbortSignal, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  const data = await response.json().catch(() => null) as ({ ok?: boolean; error?: string } & T) | null;
  if (!response.ok || data?.ok !== true) {
    throw new Error(data?.error
      ? 'Mail service: ' + data.error.replaceAll('_', ' ') + ' (' + response.status + ')'
      : 'Mail service unavailable (' + response.status + ')');
  }
  return data;
}

export function CompanionMail() {
  const [addresses, setAddresses] = useState<AgentMailbox[] | null>(null);
  const [selected, setSelected] = useState('');
  const [folder, setFolder] = useState<MailFolder>('inbox');
  const [approvalFolder, setApprovalFolder] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [threads, setThreads] = useState<{ addressId: string; folder: MailFolder; items: MailPreview[] } | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [listRevision, setListRevision] = useState(0);
  const [openPreview, setOpenPreview] = useState<MailPreview | null>(null);
  const [openMessages, setOpenMessages] = useState<MailMessage[] | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState('');
  const [compose, setCompose] = useState<ComposeState | null>(null);
  const [notice, setNotice] = useState('');
  const openRequest = useRef(0);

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
        // Land on a connected mailbox, not merely the newest reservation:
        // a pending address must not hide an active agent inbox.
        setSelected(previous => owned.some(item => item.id === previous)
          ? previous
          : (owned.find(item => item.status === 'active') || owned[0])?.id || '');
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
    companionMailRequest<{ threads: MailPreview[] }>(
      '/api/mail/threads?addressId=' + encodeURIComponent(activeAddressId) + '&folder=' + folder,
      abort.signal,
    ).then(data => {
      if (abort.signal.aborted) return;
      if (!Array.isArray(data.threads)) throw new Error('Invalid mailbox response');
      setThreads({ addressId: activeAddressId, folder, items: data.threads });
    }).catch(e => { if (!abort.signal.aborted) setError(String(e.message || e)); });
    return () => abort.abort();
  }, [activeAddressId, folder, revision, listRevision]);

  const items = threads?.addressId === activeAddressId && threads.folder === folder ? threads.items : null;
  const sendable = canSendFrom(mailbox);

  const openMessage = (item: MailPreview) => {
    const request = ++openRequest.current;
    setOpenPreview(item);
    setOpenMessages(null);
    setCompose(null);
    setNotice('');
    setThreadError('');
    setThreadLoading(false);
    if (!item.threadId) return;
    setThreadLoading(true);
    companionMailRequest<{ messages: MailMessage[] }>('/api/mail/threads/' + encodeURIComponent(item.threadId))
      .then(data => {
        if (openRequest.current !== request) return;
        if (!Array.isArray(data.messages)) throw new Error('Invalid message response');
        setOpenMessages(data.messages);
        // The thread read marks inbound mail read server-side; mirror that
        // in the list instead of leaving a stale unread marker behind.
        setThreads(previous => previous ? {
          ...previous,
          items: previous.items.map(row => row.threadId === item.threadId ? { ...row, unread: false } : row),
        } : previous);
      })
      .catch(e => { if (openRequest.current === request) setThreadError(String(e.message || e)); })
      .finally(() => { if (openRequest.current === request) setThreadLoading(false); });
  };

  const closeMessage = () => {
    openRequest.current += 1;
    setOpenPreview(null);
    setOpenMessages(null);
    setCompose(null);
    setThreadError('');
    setThreadLoading(false);
  };

  const latestMessage: MailMessage | null = openMessages?.length
    ? openMessages.find(message => message.id === openPreview?.id) || openMessages[openMessages.length - 1]
    : openPreview
      ? { ...openPreview, body: openPreview.body || openPreview.preview || '' }
      : null;

  const startCompose = (mode: 'reply' | 'forward') => {
    if (!openPreview || !latestMessage) return;
    const subject = latestMessage.subject || openPreview.subject || '(no subject)';
    if (mode === 'reply') {
      const replyTo = latestMessage.direction === 'outbound' ? latestMessage.to : latestMessage.from;
      setCompose({
        mode,
        to: replyTo || '',
        subject: stripSubjectPrefix(subject, 'Re'),
        body: '',
        threadId: openPreview.threadId || undefined,
        inReplyTo: latestMessage.externalMessageId || openPreview.externalMessageId || undefined,
        sending: false,
        error: '',
      });
    } else {
      const forwarded = [
        '---------- Forwarded message ----------',
        'From: ' + (latestMessage.from || ''),
        'To: ' + (latestMessage.to || ''),
        latestMessage.createdAt ? 'Date: ' + formatMailDateTime(latestMessage.createdAt) : '',
        'Subject: ' + subject,
        '',
        latestMessage.body || '',
      ].filter(line => line !== '').join('\n');
      setCompose({
        mode,
        to: '',
        subject: stripSubjectPrefix(subject, 'Fwd'),
        body: '\n\n' + forwarded,
        sending: false,
        error: '',
      });
    }
  };

  const sendCompose = async () => {
    if (!compose || !mailbox || !sendable || compose.sending) return;
    const to = compose.to.split(',').map(value => value.trim()).filter(Boolean);
    if (!to.length || !compose.subject.trim() || !compose.body.trim()) {
      setCompose({ ...compose, error: 'Add a recipient, subject, and message before sending.' });
      return;
    }
    setCompose({ ...compose, sending: true, error: '' });
    try {
      await companionMailRequest('/api/mail/messages', undefined, {
        method: 'POST',
        body: JSON.stringify({
          addressId: mailbox.id,
          to,
          subject: compose.subject.trim(),
          text: compose.body,
          ...(compose.threadId ? { threadId: compose.threadId } : {}),
          ...(compose.inReplyTo ? { inReplyTo: compose.inReplyTo } : {}),
        }),
      });
      setCompose(null);
      setNotice((compose.mode === 'reply' ? 'Reply' : 'Forward') + ' queued for delivery from ' + mailbox.address + '.');
      setListRevision(value => value + 1);
    } catch (e) {
      setCompose(previous => previous ? { ...previous, sending: false, error: String((e as Error).message || e) } : previous);
    }
  };

  const mailRow = (item: MailPreview, inReader = false) => {
    const outgoing = item.direction === 'outbound' || folder === 'sent';
    const party = outgoing ? item.to : item.from;
    const Direction = outgoing ? ArrowUpRight : ArrowDownLeft;
    return <li key={item.id}>
      <button type="button" className="companion-mail-row" data-unread={item.unread ? 'true' : undefined}
        aria-current={inReader && openPreview?.id === item.id ? 'true' : undefined}
        disabled={inReader && !!compose} onClick={() => openMessage(item)}>
        <span className="companion-mail-row-top"><span className="companion-mail-party"><Direction size={14} aria-hidden="true"/>
          {item.unread && <span className="companion-mail-unread-dot" aria-hidden="true"/>}
          <span>{party || (outgoing ? '(no recipient)' : '(unknown sender)')}</span>
          {item.unread && <span className="sr-only"> (unread)</span>}
        </span><time>{formatMailTime(item)}</time></span>
        <span className="companion-mail-subject">{item.subject || '(no subject)'}</span>
        {(item.preview || item.body) && <span className="companion-mail-preview">{item.preview || item.body}</span>}
        <span className="companion-mail-row-meta">{item.hasAttachments && <small><Paperclip size={12}/> Attachment</small>}{outgoing && item.status && <small data-mail-status={item.status}>{item.status.replaceAll('_', ' ')}</small>}</span>
      </button>
    </li>;
  };

  return <section className="companion-log companion-mail" aria-label="Agent mail">
    <div className="companion-panel-heading">
      <h3>{approvalFolder ? 'Mail approvals' : folder === 'sent' ? 'Sent' : 'Inbox'}</h3>
      <div className="companion-mail-tools"><IconAction type="button" variant="ghost" size="icon-sm" label="Refresh mail" onClick={() => setRevision(value => value + 1)}><RefreshCw size={16}/></IconAction><IconAction type="button" variant="ghost" size="icon-sm" label="Agent mail settings" onClick={() => setSettingsOpen(true)}><Settings size={18}/></IconAction></div>
    </div>
    {error && <p role="alert">{error} <button type="button" className="underline" onClick={() => setRevision(value => value + 1)}>Retry</button></p>}
    {addresses === null && !error && <p role="status">Loading agent mailboxes…</p>}
    {addresses?.length === 0 && <div className="companion-mail-empty"><Mail size={32}/><strong>No agent email yet</strong><p>Reserve an address in Agent settings.</p><button type="button" onClick={() => setSettingsOpen(true)}>Agent email settings</button></div>}
    {addresses && addresses.length > 1 && <label>Agent mailbox
      <select value={selected} onChange={event => { setError(''); setSelected(event.target.value); closeMessage(); }}>
        {addresses.map(item => <option key={item.id} value={item.id}>
          {item.address}{item.status === 'active' ? '' : ' (' + item.status + ')'}
        </option>)}
      </select>
    </label>}
    {mailbox && (mailbox.status === 'active'
      ? <p role="status" className="companion-mail-status">
          Connected · {mailbox.address}
          {truthy(mailbox.can_receive) ? ' · can receive' : ''}
          {sendable ? ' · can send' : ' · sending not verified'}
        </p>
      : <p role="status">{mailbox.status === 'pending'
          ? 'Address reserved — routing and sender verification still required before mail can arrive here.'
          : 'Mailbox status: ' + mailbox.status + '. Messages are unavailable until it is active.'}</p>)}
    <div className="companion-mail-folders" role="group" aria-label="Mail folder">
        {([['inbox', 'Inbox', Inbox], ['sent', 'Sent', Send]] as const).map(([name, label, Icon]) =>
          <button type="button" key={name} aria-pressed={!approvalFolder && folder === name}
            onClick={() => { setApprovalFolder(false); setFolder(name); }}><Icon size={15} aria-hidden="true" /><span>{label}</span></button>)}
        <button type="button" aria-pressed={approvalFolder} onClick={() => setApprovalFolder(true)} title="Account mail approvals"><ShieldCheck size={15}/><span>Approvals</span></button>
      </div>
    {approvalFolder && <div className="companion-mail-approval-list"><CodeApprovalMenu inline resourceFilter="mail" /></div>}
    {activeAddressId && !approvalFolder && <>
      {notice && <p role="status">{notice}</p>}
      {!items && !error && <p role="status">Loading {folder === 'inbox' ? 'inbox' : 'sent mail'}…</p>}
      {items?.length === 0 && <p>{folder === 'inbox'
        ? 'No messages in this inbox yet.'
        : 'Nothing sent from this mailbox yet.'}</p>}
      {items && items.length > 0 && <ul className="companion-mail-list">
        {items.map(item => mailRow(item))}
      </ul>}
    </>}
    <div className="companion-panel-links">
      <a href="/mail">Open full mail</a>
      <button type="button" onClick={() => setSettingsOpen(true)}>Manage agent email</button>
    </div>

    <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
      <DialogContent className="companion-mail-settings">
        <div className="companion-mail-dialog-head"><div><DialogTitle>Agent email settings</DialogTitle><DialogDescription>Manage the selected agent mailbox.</DialogDescription></div><IconAction type="button" variant="ghost" size="icon-sm" className="companion-mail-close" label="Close email settings" onClick={() => setSettingsOpen(false)}><X size={18}/></IconAction></div>
        {mailbox ? <><div className="companion-settings-item"><Mail size={24}/><div><strong>{mailbox.address}</strong><small>{mailbox.display_name || 'Agent mailbox'}</small></div><span className="companion-settings-status">{mailbox.status}</span></div>
          <dl className="companion-inspector-fields"><dt>Incoming mail</dt><dd>{truthy(mailbox.can_receive) ? 'Enabled' : 'Not enabled'}</dd><dt>Outgoing mail</dt><dd>{sendable ? 'Enabled' : 'Not verified'}</dd>{mailbox.verification_status && <><dt>Verification</dt><dd>{mailbox.verification_status}</dd></>}</dl>
        </> : <p>No email address is connected.</p>}
        <a className="companion-settings-row" href="/admin/settings/agents"><span><strong>{mailbox ? 'Manage email identity' : 'Create agent email'}</strong><small>Address, sender identity and domain setup</small></span><ArrowUpRight size={16}/></a>
        <button type="button" className="companion-settings-row" onClick={() => setRevision(value => value + 1)}><span>Refresh mailbox information</span><RefreshCw size={16}/></button>
      </DialogContent>
    </Dialog>

    <Dialog open={!!openPreview} onOpenChange={open => { if (!open && !compose?.sending) closeMessage(); }}>
      {openPreview && <DialogContent className="companion-mail-dialog companion-mail-reader">
        <aside className="companion-mail-reader-list"><div className="companion-panel-heading"><div><strong>{folder === 'sent' ? 'Sent' : 'Inbox'}</strong><small>{mailbox?.address}</small></div><IconAction type="button" variant="ghost" size="icon-sm" label="Agent mail settings" disabled={!!compose} onClick={() => { closeMessage(); setSettingsOpen(true); }}><Settings size={17}/></IconAction></div><ul className="companion-mail-list">{items?.map(item => mailRow(item, true))}</ul></aside>
        <div className="companion-mail-reader-main">
        <div className="companion-mail-dialog-head">
          <DialogTitle>{openPreview.subject || '(no subject)'}</DialogTitle>
          <IconAction type="button" variant="ghost" size="icon-sm" className="companion-mail-close" label="Close message" disabled={!!compose?.sending} onClick={closeMessage}><X size={18}/></IconAction>
        </div>
        <DialogDescription>
          {folder === 'sent' ? 'To ' + (openPreview.to || '') : 'From ' + (openPreview.from || '')}
          {openPreview.createdAt ? ' · ' + formatMailDateTime(openPreview.createdAt) : ''}
          {mailbox ? ' · ' + mailbox.address : ''}
        </DialogDescription>
        {notice && <p role="status">{notice}</p>}
        {threadLoading && <p role="status" className="companion-mail-loading">
          <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" /> Loading full message…
        </p>}
        {threadError && <p role="alert">Couldn’t load the full thread ({threadError}). Showing the latest message from the list.</p>}
        <div className="companion-mail-thread">
          {(openMessages?.length ? openMessages : latestMessage ? [latestMessage] : []).map(message =>
            <article key={message.id} className="companion-mail-full">
              <header>
                <strong>{message.from || '(unknown sender)'}</strong>
                <small>To {message.to || '(no recipient)'}</small>
                <small>
                  {message.createdAt ? formatMailDateTime(message.createdAt) : ''}
                  {message.status ? ' · ' + message.status : ''}
                </small>
              </header>
              <p>{message.body || 'No message body.'}</p>
              {!!message.attachments?.length && <ul className="companion-mail-attachments" aria-label="Attachments">
                {message.attachments.map(attachment =>
                  <li key={attachment.id}>{attachment.filename}{attachment.size ? ' · ' + Math.max(1, Math.round(attachment.size / 1024)) + ' KB' : ''}</li>)}
              </ul>}
            </article>)}
        </div>
        {!compose && <>
          <div className="companion-mail-actions">
            <button type="button" disabled={!sendable || threadLoading || !!threadError} onClick={() => startCompose('reply')}>
              <Reply size={15} aria-hidden="true" /> Reply
            </button>
            <button type="button" disabled={!sendable || threadLoading || !!threadError} onClick={() => startCompose('forward')}>
              <Forward size={15} aria-hidden="true" /> Forward
            </button>
          </div>
          {!sendable && <p>Sending isn’t verified for this mailbox yet, so reply and forward are unavailable until sender verification completes.</p>}
        </>}
        {compose && <form className="companion-mail-compose" onSubmit={event => { event.preventDefault(); void sendCompose(); }}>
          <h4>{compose.mode === 'reply' ? 'Reply' : 'Forward'} from {mailbox?.address}</h4>
          <label>To
            <input type="text" inputMode="email" autoComplete="off" value={compose.to}
              onChange={event => setCompose({ ...compose, to: event.target.value })} placeholder="name@example.com" />
          </label>
          <label>Subject
            <input type="text" value={compose.subject}
              onChange={event => setCompose({ ...compose, subject: event.target.value })} />
          </label>
          <label>Message
            <textarea rows={8} value={compose.body} autoFocus={compose.mode === 'reply'}
              onChange={event => setCompose({ ...compose, body: event.target.value })} />
          </label>
          {compose.error && <p role="alert">{compose.error}</p>}
          <div className="companion-mail-actions">
            <button type="submit" disabled={compose.sending}>
              {compose.sending
                ? <><LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" /> Sending…</>
                : <><Send size={15} aria-hidden="true" /> Send</>}
            </button>
            <button type="button" disabled={compose.sending} onClick={() => setCompose(null)}>Cancel</button>
          </div>
        </form>}
        </div>
      </DialogContent>}
    </Dialog>
  </section>;
}
