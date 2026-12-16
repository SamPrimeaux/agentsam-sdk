import { Archive, ChevronLeft, Cloud, Inbox, MailPlus, Plus, Search, Send, Settings, Star, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { WorkCloudflareEmailDomainDetail, WorkCloudflareEmailOverview, WorkCloudflareEmailSendingPreview, WorkMailAddress, WorkMailConnection, WorkMailMessage, WorkMailThread } from "../../contracts/index";
import { CloudflareEmailManager } from "./CloudflareEmailManager";

export function MailSurface({
  messages,
  addresses = [],
  connections = [],
  activeConnectionId,
  loading = false,
  error = null,
  onRefresh,
  onSelectConnection,
  onConnectProvider,
  onDisconnectConnection,
  onOpenConnections,
  onArchive,
  onStar,
  onSend,
  onLoadThread,
  onLoadCloudflareEmailOverview,
  onLoadCloudflareEmailDomain,
  onSyncCloudflareEmailDomain,
  onEnableCloudflareEmailRouting,
  onPreviewCloudflareEmailSending,
  onEnableCloudflareEmailSending,
  onCreateCloudflareEmailDestination,
  onCreateCloudflareEmailRule,
  onUpdateCloudflareEmailRule,
  onDeleteCloudflareEmailRule,
}: {
  messages: WorkMailMessage[];
  addresses?: WorkMailAddress[];
  connections?: WorkMailConnection[];
  activeConnectionId?: string | null;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void | Promise<void>;
  onSelectConnection?: (connectionId: string) => void | Promise<void>;
  onConnectProvider?: (provider: string) => void | Promise<void>;
  onDisconnectConnection?: (connectionId: string) => void | Promise<void>;
  onOpenConnections?: () => void | Promise<void>;
  onArchive?: (id: string) => void | Promise<void>;
  onStar?: (id: string, starred: boolean) => void | Promise<void>;
  onSend?: (input: { addressId: string; to: string; subject: string; body: string; threadId?: string; inReplyTo?: string }) => void | Promise<void>;
  onLoadThread?: (threadId: string) => Promise<WorkMailThread>;
  onLoadCloudflareEmailOverview?: () => Promise<WorkCloudflareEmailOverview>;
  onLoadCloudflareEmailDomain?: (zoneId: string) => Promise<WorkCloudflareEmailDomainDetail>;
  onSyncCloudflareEmailDomain?: (zoneId: string) => Promise<WorkCloudflareEmailDomainDetail>;
  onEnableCloudflareEmailRouting?: (zoneId: string) => Promise<WorkCloudflareEmailDomainDetail>;
  onPreviewCloudflareEmailSending?: (zoneId: string, name?: string) => Promise<WorkCloudflareEmailSendingPreview>;
  onEnableCloudflareEmailSending?: (zoneId: string, name?: string) => Promise<void>;
  onCreateCloudflareEmailDestination?: (email: string) => Promise<void>;
  onCreateCloudflareEmailRule?: (zoneId: string, input: { localPart: string; action: "forward" | "worker" | "drop"; destination?: string }) => Promise<void>;
  onUpdateCloudflareEmailRule?: (zoneId: string, ruleId: string, enabled: boolean) => Promise<void>;
  onDeleteCloudflareEmailRule?: (zoneId: string, ruleId: string) => Promise<void>;
}) {
  const [folder, setFolder] = useState<"inbox" | "starred" | "sent" | "archived">("inbox");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(messages[0]?.id || "");
  const [activePane, setActivePane] = useState<"list" | "reader">("list");
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeTo, setComposeTo] = useState("");
  const [composeSubject, setComposeSubject] = useState("");
  const [composeBody, setComposeBody] = useState("");
  const [sending, setSending] = useState(false);
  const [composeError, setComposeError] = useState("");
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [cloudflareEmailOpen, setCloudflareEmailOpen] = useState(false);
  const [selectedAddressId, setSelectedAddressId] = useState("");
  const [composeThreadId, setComposeThreadId] = useState<string | null>(null);
  const [composeInReplyTo, setComposeInReplyTo] = useState<string | null>(null);
  const [threadMessages, setThreadMessages] = useState<WorkMailMessage[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState("");
  const loadThreadRef = useRef(onLoadThread);
  useEffect(() => { loadThreadRef.current = onLoadThread; }, [onLoadThread]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get("cloudflare_email") === "1") setCloudflareEmailOpen(true);
  }, []);

  const sendableAddresses = addresses.filter((item) => item.status === "active" && item.canSend);
  useEffect(() => {
    if (!sendableAddresses.some((item) => item.id === selectedAddressId)) {
      setSelectedAddressId(sendableAddresses[0]?.id || "");
    }
  }, [sendableAddresses, selectedAddressId]);

  useEffect(() => {
    if (!messages.some((item) => item.id === selectedId)) setSelectedId(messages[0]?.id || "");
  }, [messages, selectedId]);

  const visible = useMemo(() => {
    return messages.filter((message) => {
      if (folder === "starred" && !message.starred) return false;
      if (folder === "sent" && message.direction !== "outbound") return false;
      if (folder === "archived" && !message.archived) return false;
      if (folder === "inbox" && message.archived) return false;
      const haystack = (message.from + " " + message.subject + " " + message.preview).toLowerCase();
      return haystack.includes(query.toLowerCase());
    });
  }, [folder, messages, query]);

  const selected = visible.find((message) => message.id === selectedId) || visible[0];
  useEffect(() => {
    const threadId = selected?.threadId;
    const load = loadThreadRef.current;
    let cancelled = false;
    if (!threadId || !load) {
      setThreadMessages([]);
      setThreadError("");
      setThreadLoading(false);
      return;
    }
    setThreadLoading(true);
    setThreadError("");
    load(threadId).then((thread) => {
      if (!cancelled) setThreadMessages(thread.messages || []);
    }).catch((error) => {
      if (!cancelled) {
        setThreadMessages([]);
        setThreadError(error instanceof Error ? error.message : "Unable to load this conversation.");
      }
    }).finally(() => {
      if (!cancelled) setThreadLoading(false);
    });
    return () => { cancelled = true; };
  }, [selected?.threadId]);
  const mailboxConnections = connections.filter((item) => item.kind === "mailbox");
  const infrastructureConnections = connections.filter((item) => item.kind === "infrastructure");
  const activeConnection =
    mailboxConnections.find((item) => item.id === activeConnectionId) ||
    (mailboxConnections.length === 1 ? mailboxConnections[0] : undefined);
  const canSend = Boolean(onSend) && Boolean(selectedAddressId) && sendableAddresses.length > 0;

  async function handleSend() {
    if (!onSend || !composeTo.trim()) return;
    setSending(true);
    setComposeError("");
    try {
      await onSend({
        addressId: selectedAddressId,
        to: composeTo.trim(),
        subject: composeSubject,
        body: composeBody,
        ...(composeThreadId ? { threadId: composeThreadId } : {}),
        ...(composeInReplyTo ? { inReplyTo: composeInReplyTo } : {}),
      });
      setComposeTo("");
      setComposeSubject("");
      setComposeBody("");
      setComposeThreadId(null);
      setComposeInReplyTo(null);
      setComposeOpen(false);
    } catch (error) {
      setComposeError(error instanceof Error ? error.message : "mail_send_failed");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="agentsam-work-mail-surface" data-active-pane={activePane}>
      <aside className="agentsam-work-mail-sidebar" style={{ borderRight: "1px solid var(--agentsam-work-border)", background: "var(--agentsam-work-panel-subtle)", padding: 12 }}>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 38px", gap: 8 }}>
          <button
            type="button"
            className="agentsam-work-toolbar-button"
            data-primary="true"
            onClick={() => { setComposeThreadId(null); setComposeInReplyTo(null); setComposeOpen(true); }}
            disabled={!canSend}
            title={canSend ? "Compose message" : "Select or connect a mailbox to send mail"}
            style={{ width: "100%" }}
          >
            <MailPlus size={15} />
            Compose
          </button>
          <button
            type="button"
            className="agentsam-work-toolbar-button"
            aria-label="Mail connections"
            title="Connections"
            data-active={connectionsOpen ? "true" : undefined}
            onClick={() => setConnectionsOpen((value) => !value)}
            style={{ paddingInline: 0 }}
          >
            <Settings size={15} />
          </button>
        </div>

        <div style={{ marginTop: 14, paddingBottom: 10, borderBottom: "1px solid var(--agentsam-work-border)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
            <span style={{ fontSize: 10, fontWeight: 600, color: "var(--agentsam-work-muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>
              Accounts
            </span>
            <button
              type="button"
              aria-label="Connect another mailbox"
              title="Connect another mailbox"
              onClick={() => void onConnectProvider?.("google_gmail")}
              style={{ display: "grid", width: 24, height: 24, placeItems: "center", border: 0, borderRadius: 6, background: "transparent", color: "var(--agentsam-work-muted)", cursor: "pointer" }}
            >
              <Plus size={14} />
            </button>
          </div>
          {mailboxConnections.length ? (
            <div style={{ display: "grid", gap: 3 }}>
              {mailboxConnections.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  title={item.accountLabel || item.label}
                  onClick={() => { setActivePane("list"); void onSelectConnection?.(item.id); }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    width: "100%",
                    minHeight: 30,
                    padding: "0 8px",
                    border: 0,
                    borderRadius: 8,
                    background: item.id === activeConnection?.id ? "var(--agentsam-work-nav-active)" : "transparent",
                    color: item.id === activeConnection?.id ? "var(--agentsam-work-accent)" : "var(--agentsam-work-text)",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <span style={{ width: 6, height: 6, flex: "0 0 auto", borderRadius: "50%", background: item.status === "connected" ? "var(--agentsam-work-accent)" : "var(--agentsam-work-muted)" }} />
                  <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 10.5 }}>
                    {item.label} · {item.accountLabel || "Account"}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void onConnectProvider?.("google_gmail")}
              style={{ width: "100%", minHeight: 32, border: "1px dashed var(--agentsam-work-border)", borderRadius: 8, background: "transparent", color: "var(--agentsam-work-muted)", cursor: "pointer", fontSize: 10.5 }}
            >
              Connect a mailbox
            </button>
          )}
        </div>

        <div style={{ display: "grid", gap: 4, marginTop: 10 }}>
          {([
            ["inbox", "Inbox", Inbox],
            ["starred", "Starred", Star],
            ["sent", "Sent", Send],
            ["archived", "Archived", Archive],
          ] as const).map(([id, label, Icon]) => (
            <button
              key={String(id)}
              type="button"
              onClick={() => { setFolder(id as typeof folder); setActivePane("list"); }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 9,
                minHeight: 38,
                padding: "0 10px",
                border: 0,
                borderRadius: 19,
                background: folder === id ? "var(--agentsam-work-nav-active)" : "transparent",
                color: folder === id ? "var(--agentsam-work-accent)" : "var(--agentsam-work-text)",
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              <Icon size={16} />
              <span style={{ fontSize: 12 }}>{label}</span>
            </button>
          ))}
        </div>
      </aside>

      <section className="agentsam-work-mail-list" style={{ minWidth: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
        <div className="agentsam-work-mail-mobile-toolbar">
          {mailboxConnections.length ? (
            <select
              value={activeConnection?.id || ""}
              aria-label="Mailbox"
              disabled={!onSelectConnection}
              onChange={(event) => { setActivePane("list"); if (event.target.value) void onSelectConnection?.(event.target.value); }}
            >
              <option value="">Choose mailbox</option>
              {mailboxConnections.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.accountLabel || "Account"}</option>)}
            </select>
          ) : (
            <button type="button" className="agentsam-work-toolbar-button" onClick={() => void onConnectProvider?.("google_gmail")}>Connect mailbox</button>
          )}
          <select
            value={folder}
            aria-label="Mail folder"
            onChange={(event) => { setFolder(event.target.value as typeof folder); setActivePane("list"); }}
          >
            <option value="inbox">Inbox</option>
            <option value="starred">Starred</option>
            <option value="sent">Sent</option>
            <option value="archived">Archived</option>
          </select>
          <button type="button" className="agentsam-work-toolbar-button" aria-label="Mail connections" title="Connections" onClick={() => setConnectionsOpen((value) => !value)}>
            <Settings size={15} />
          </button>
          <button type="button" className="agentsam-work-toolbar-button" aria-label="Compose message" title="Compose" disabled={!canSend} onClick={() => { setComposeThreadId(null); setComposeInReplyTo(null); setComposeOpen(true); }}>
            <MailPlus size={15} />
          </button>
        </div>
        <div style={{ padding: 12, borderBottom: "1px solid var(--agentsam-work-border)" }}>
          <label className="agentsam-work-search">
            <Search size={15} />
            <input value={query} onChange={(event) => { setQuery(event.target.value); setActivePane("list"); }} placeholder="Search mail" />
          </label>
        </div>
        <div className="agentsam-work-mail-list-body" style={{ minHeight: 0, flex: 1, overflowY: "auto" }}>
          {loading ? (
            <div className="agentsam-work-mail-empty-state" role="status">
              <Inbox size={22} />
              <strong>Loading your inbox</strong>
              <span>Checking your connected mailboxes…</span>
            </div>
          ) : error ? (
            <div className="agentsam-work-mail-empty-state" role="alert">
              <Inbox size={22} />
              <strong>Mail couldn’t load</strong>
              <span>{error === "unauthorized" ? "Your session may need to be refreshed." : "We couldn’t load this mailbox. Try again."}</span>
              {onRefresh ? <button type="button" className="agentsam-work-toolbar-button" onClick={() => void onRefresh()}>Retry</button> : null}
            </div>
          ) : visible.length ? (
            visible.map((message) => (
            <button
              key={message.id}
              type="button"
              onClick={() => { setSelectedId(message.id); setActivePane("reader"); }}
              style={{
                width: "100%",
                display: "block",
                padding: 14,
                border: 0,
                borderBottom: "1px solid var(--agentsam-work-border)",
                background: selected?.id === message.id ? "var(--agentsam-work-accent-soft)" : message.unread ? "color-mix(in srgb, var(--agentsam-work-accent-soft) 38%, var(--agentsam-work-panel))" : "var(--agentsam-work-panel)",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <strong style={{ minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", fontSize: 11 }}>{message.from}</strong>
                <span style={{ color: "var(--agentsam-work-muted)", fontSize: 9 }}>{message.receivedLabel}</span>
              </div>
              <div style={{ marginTop: 5, fontSize: 11, fontWeight: message.unread ? 700 : 500 }}>{message.subject}</div>
              <div style={{ marginTop: 5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--agentsam-work-muted)", fontSize: 10 }}>
                {message.preview}
              </div>
            </button>
            ))
          ) : (
            <div className="agentsam-work-mail-empty-state">
              <Inbox size={22} />
              <strong>{query ? "No matching messages" : folder === "inbox" ? "Your inbox is clear" : `No ${folder} messages`}</strong>
              <span>{query ? "Try a different search." : mailboxConnections.length ? "No messages are available in this folder yet." : "Connect a mailbox to bring your messages into Work."}</span>
              {!mailboxConnections.length ? (
                <button type="button" className="agentsam-work-toolbar-button" onClick={() => void onConnectProvider?.("google_gmail")}>Connect mailbox</button>
              ) : onRefresh ? (
                <button type="button" className="agentsam-work-toolbar-button" onClick={() => void onRefresh()}>Refresh inbox</button>
              ) : null}
            </div>
          )}
        </div>
      </section>

      <main className="agentsam-work-mail-reader" style={{ minWidth: 0, overflowY: "auto" }}>
        <button type="button" className="agentsam-work-mail-back" onClick={() => setActivePane("list")}>
          <ChevronLeft size={15} /> Back to messages
        </button>
        {selected ? (
          <>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <h2 style={{ margin: 0, fontSize: 18 }}>{selected.subject}</h2>
                <div style={{ marginTop: 8, color: "var(--agentsam-work-muted)", fontSize: 10 }}>
                  From {selected.from} · To {selected.to}
                </div>
              </div>
              <button
                className="agentsam-work-toolbar-button"
                type="button"
                aria-label={selected.starred ? "Unstar message" : "Star message"}
                onClick={() => void onStar?.(selected.id, !selected.starred)}
                disabled={!onStar}
              >
                <Star size={14} />
              </button>
              <button
                className="agentsam-work-toolbar-button"
                type="button"
                onClick={() => {
                  const latest = threadMessages[threadMessages.length - 1] || selected;
                  const replyTo = latest.direction === "outbound" ? latest.to : latest.from;
                  setComposeTo(replyTo);
                  setComposeSubject(selected.subject.toLowerCase().startsWith("re:") ? selected.subject : "Re: " + selected.subject);
                  setComposeBody("");
                  setComposeThreadId(selected.threadId || null);
                  setComposeInReplyTo(latest.externalMessageId || selected.externalMessageId || null);
                  setComposeOpen(true);
                }}
                disabled={!canSend}
              >
                Reply
              </button>
              <button
                className="agentsam-work-toolbar-button"
                type="button"
                aria-label="Archive message"
                onClick={() => void onArchive?.(selected.id)}
                disabled={!onArchive}
              >
                <Archive size={14} />
              </button>
            </div>
            <div style={{ marginTop: 22, display: "grid", gap: 14 }}>
              {threadLoading ? <p style={{ color: "var(--agentsam-work-muted)", fontSize: 11 }}>Loading conversation…</p> : null}
              {threadError ? <p style={{ color: "var(--agentsam-work-danger)", fontSize: 11 }}>{threadError}</p> : null}
              {(threadMessages.length ? threadMessages : [selected]).map((message) => (
                <article key={message.id} style={{ padding: 12, border: "1px solid var(--agentsam-work-border)", borderRadius: 10, background: "var(--agentsam-work-panel-subtle)" }}>
                  <header style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 10, fontSize: 10, color: "var(--agentsam-work-muted)" }}>
                    <strong style={{ color: "var(--agentsam-work-text)" }}>{message.from || "Unknown sender"}</strong>
                    <span>to {message.to || "—"}</span>
                    {message.createdAt ? <time>{new Date(message.createdAt).toLocaleString()}</time> : null}
                  </header>
                  <div style={{ fontSize: 12, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{message.body || "No message body."}</div>
                  {message.attachments?.length ? (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
                      {message.attachments.map((attachment) => (
                        <span key={attachment.id} style={{ border: "1px solid var(--agentsam-work-border)", borderRadius: 7, padding: "4px 7px", fontSize: 10 }}>
                          {attachment.filename}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          </>
        ) : (
          <div className="agentsam-work-mail-reader-empty">
            <Inbox size={24} />
            <strong>{loading ? "Loading your inbox" : error ? "Mail is temporarily unavailable" : visible.length ? "Select a message" : "No messages to read"}</strong>
            <span>{loading ? "Your messages are on their way." : error ? "Check your connection and retry." : visible.length ? "Choose a conversation from the list." : "When messages arrive, they’ll appear here."}</span>
            {error && onRefresh ? <button type="button" className="agentsam-work-toolbar-button" onClick={() => void onRefresh()}>Retry</button> : null}
          </div>
        )}
      </main>

      {connectionsOpen ? (
        <div role="dialog" aria-label="Connections" className="agentsam-work-mail-connections">
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderBottom: "1px solid var(--agentsam-work-border)" }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 650 }}>Connections</div>
              <div style={{ marginTop: 2, fontSize: 10, color: "var(--agentsam-work-muted)" }}>Mailboxes and mail infrastructure</div>
            </div>
            <button
              type="button"
              aria-label="Close connections"
              onClick={() => setConnectionsOpen(false)}
              style={{ display: "grid", width: 28, height: 28, placeItems: "center", border: 0, borderRadius: 7, background: "transparent", cursor: "pointer" }}
            >
              <X size={15} />
            </button>
          </div>

          <div style={{ padding: 12 }}>
            <div style={{ fontSize: 10, fontWeight: 650, color: "var(--agentsam-work-muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Mailboxes</div>
            <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
              {mailboxConnections.map((item) => (
                <div key={item.id} className="agentsam-work-card" style={{ padding: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Inbox size={15} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 11.5, fontWeight: 600 }}>{item.label}</div>
                      <div style={{ marginTop: 2, fontSize: 10, color: "var(--agentsam-work-muted)", overflowWrap: "anywhere" }}>
                        {item.accountLabel || item.status}
                      </div>
                    </div>
                    {item.id === activeConnection?.id ? <span style={{ fontSize: 9.5, color: "var(--agentsam-work-accent)" }}>Active</span> : null}
                  </div>
                  <div style={{ display: "flex", gap: 6, marginTop: 9 }}>
                    {item.id !== activeConnection?.id ? (
                      <button type="button" className="agentsam-work-toolbar-button" onClick={() => void onSelectConnection?.(item.id)}>Use</button>
                    ) : null}
                    {onDisconnectConnection ? (
                      <button type="button" className="agentsam-work-toolbar-button" onClick={() => void onDisconnectConnection(item.id)}>Disconnect</button>
                    ) : null}
                  </div>
                </div>
              ))}
              <button type="button" className="agentsam-work-toolbar-button" onClick={() => void onConnectProvider?.("google_gmail")}>
                <Plus size={14} /> Connect another Gmail account
              </button>
            </div>

            <div style={{ marginTop: 16, fontSize: 10, fontWeight: 650, color: "var(--agentsam-work-muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Mail infrastructure</div>
            <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
              {infrastructureConnections.map((item) => (
                <div key={item.id} className="agentsam-work-card" style={{ padding: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Cloud size={15} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 11.5, fontWeight: 600 }}>{item.label}</div>
                      <div style={{ marginTop: 2, fontSize: 10, color: "var(--agentsam-work-muted)" }}>
                        {item.accountLabel || item.description || item.status}
                      </div>
                    </div>
                    <span style={{ fontSize: 9.5, color: item.status === "connected" ? "var(--agentsam-work-success)" : "var(--agentsam-work-warning)" }}>
                      {item.status === "connected" ? "Connected" : item.status === "needs_scope" ? "Needs access" : "Available"}
                    </span>
                  </div>
                  {item.capabilities?.length ? (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 8 }}>
                      {item.capabilities.map((capability) => (
                        <span key={capability} style={{ padding: "2px 6px", borderRadius: 999, background: "var(--agentsam-work-panel-subtle)", color: "var(--agentsam-work-muted)", fontSize: 9 }}>
                          {capability}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    className="agentsam-work-toolbar-button"
                    onClick={() => item.provider === "cloudflare" ? (setConnectionsOpen(false), setCloudflareEmailOpen(true)) : void onOpenConnections?.()}
                    style={{ marginTop: 9 }}
                  >
                    {item.provider === "cloudflare"
                      ? (item.status === "connected" ? "Manage email" : "Finish email setup")
                      : item.status === "connected" ? "Review permissions" : item.status === "needs_scope" ? "Enable email access" : "Connect"}
                  </button>
                </div>
              ))}
            </div>

            {onOpenConnections ? (
              <button
                type="button"
                className="agentsam-work-toolbar-button"
                onClick={() => void onOpenConnections()}
                style={{ width: "100%", marginTop: 14 }}
              >
                <Settings size={14} /> All integrations
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {composeOpen ? (
        <div className="agentsam-work-mail-composer">
          <div style={{ padding: "10px 14px", background: "var(--agentsam-work-panel-subtle)", fontSize: 12, fontWeight: 600 }}>New message</div>
          <div style={{ display: "grid", gap: 10, padding: 14 }}>
            <label className="agentsam-work-mail-from">
              <span>Send from</span>
              <select value={selectedAddressId} onChange={(event) => setSelectedAddressId(event.target.value)} disabled={!sendableAddresses.length} aria-label="From address">
                {sendableAddresses.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.displayName ? item.displayName + " · " : ""}{item.address}{item.provider ? " · " + (item.provider === "google_gmail" ? "Gmail" : item.provider === "cloudflare" ? "Cloudflare" : item.provider) : ""}
                  </option>
                ))}
              </select>
              <small>The sender address can differ from the mailbox connected for incoming mail.</small>
            </label>
            <input value={composeTo} onChange={(event) => setComposeTo(event.target.value)} placeholder="To" style={{ border: "0", borderBottom: "1px solid var(--agentsam-work-border)", padding: 8, outline: 0 }} />
            <input value={composeSubject} onChange={(event) => setComposeSubject(event.target.value)} placeholder="Subject" style={{ border: "0", borderBottom: "1px solid var(--agentsam-work-border)", padding: 8, outline: 0 }} />
            <textarea value={composeBody} onChange={(event) => setComposeBody(event.target.value)} placeholder="Write a message…" rows={8} style={{ resize: "vertical", border: "0", outline: 0 }} />
            {composeError ? <div style={{ color: "var(--agentsam-work-danger)", fontSize: 11 }}>{composeError}</div> : null}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="agentsam-work-toolbar-button" onClick={() => setComposeOpen(false)} disabled={sending}>Cancel</button>
              <button type="button" className="agentsam-work-toolbar-button" data-primary="true" onClick={() => void handleSend()} disabled={sending || !composeTo.trim()}>
                {sending ? "Sending…" : "Send"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      <CloudflareEmailManager
        open={cloudflareEmailOpen}
        onClose={() => setCloudflareEmailOpen(false)}
        onConnect={() => onConnectProvider?.("cloudflare")}
        onLoadOverview={onLoadCloudflareEmailOverview}
        onLoadDomain={onLoadCloudflareEmailDomain}
        onSyncDomain={onSyncCloudflareEmailDomain}
        onEnableRouting={onEnableCloudflareEmailRouting}
        onPreviewSending={onPreviewCloudflareEmailSending}
        onEnableSending={onEnableCloudflareEmailSending}
        onCreateDestination={onCreateCloudflareEmailDestination}
        onCreateRule={onCreateCloudflareEmailRule}
        onUpdateRule={onUpdateCloudflareEmailRule}
        onDeleteRule={onDeleteCloudflareEmailRule}
      />
    </div>
  );
}
