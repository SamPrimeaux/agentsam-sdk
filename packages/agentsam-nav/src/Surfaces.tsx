import { Fragment, useEffect, useId, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import * as Menu from '@radix-ui/react-dropdown-menu';
import * as Dialog from '@radix-ui/react-dialog';
import { Archive, Box, Check, ChevronDown, ChevronRight, LoaderCircle, FileCode2, FileImage, FileText, Files, Film, Folder, FolderOpen, House, Settings, MessageSquare, MoreHorizontal, Palette, PanelLeft, Pin, Pencil, Plus, Search, Trash2, User, Users, X } from 'lucide-react';
import { useNav } from './NavProvider.js';
import { NavTrigger } from './NavTrigger.js';
import type { NavAccount, NavAction, NavConversation, NavDestination, NavProject, NavPinnedResource } from './contracts.js';
import { cx, navDestinationActive } from './utils.js';

export function useNavStyle(): CSSProperties {
  const { accentColor, tokens, width, resizable } = useNav();
  return { ...(resizable ? { '--nav-width': width + 'px' } : {}), ...Object.fromEntries(Object.entries(tokens).map(([key, value]) => [`--nav-${key}`, value])), '--nav-accent': accentColor } as CSSProperties;
}

export function NavMoreGlyph() {
  return <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
    <circle cx="7" cy="7" r="3.1" /><circle cx="17" cy="7" r="3.1" /><circle cx="7" cy="17" r="3.1" /><circle cx="17" cy="17" r="3.1" />
  </svg>;
}

export type NavLaunchItem = {
  id: string;
  label: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

/** One packaged dock for global destinations and contextual workspace surfaces.
 * The host still owns routing, state, and actions; no duplicate dock runtime.
 * `coverage="tablet"` opts into the compact 768–1099px layout.
 */
export function NavLaunchDock({ items, coverage = 'phone', label = 'Quick navigation' }: {
  items: NavLaunchItem[];
  coverage?: 'phone' | 'tablet';
  label?: string;
}) {
  return <nav className="as-nav-launch-dock" data-nav-dock-coverage={coverage} aria-label={label}>
    {items.map(item => <button
      type="button" key={item.id} aria-label={item.label} title={item.label}
      aria-pressed={Boolean(item.active)} disabled={item.disabled}
      onClick={item.onSelect}
    ><span className="as-nav-launch-dock-icon" aria-hidden="true">{item.icon}</span>
      <span className="as-nav-launch-dock-label">{item.label}</span>
    </button>)}
  </nav>;
}

export function NavScope({ className, style, ...props }: HTMLAttributes<HTMLDivElement>) {
  const { theme } = useNav();
  return <div {...props} data-nav-theme={theme} className={cx('as-nav-scope', className)} style={{ ...useNavStyle(), ...style }} />;
}

function MenuActions({ actions }: { actions: NavAction[] }) {
  return <>{actions.map((action) => <Fragment key={action.id}>
    {action.separatorBefore ? <Menu.Separator className="as-nav-menu-separator" /> : null}
    {action.children?.length
      ? <Menu.Sub><Menu.SubTrigger className="as-nav-menu-row" disabled={action.disabled || action.loading} aria-busy={action.loading || undefined}><span className="as-nav-icon">{action.icon}</span><span>{action.label}</span>{action.loading ? <LoaderCircle className="as-nav-menu-spinner" aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}</Menu.SubTrigger><Menu.Portal><Menu.SubContent asChild sideOffset={6} collisionPadding={12}><NavScope className="as-nav-popover"><MenuActions actions={action.children} /></NavScope></Menu.SubContent></Menu.Portal></Menu.Sub>
      : <Menu.Item className="as-nav-menu-row" disabled={action.disabled || action.loading || !action.onSelect} aria-busy={action.loading || undefined} data-destructive={action.destructive || undefined} onSelect={action.onSelect}><span className="as-nav-icon">{action.icon}</span><span>{action.label}</span>{action.loading ? <LoaderCircle className="as-nav-menu-spinner" aria-hidden="true" /> : action.shortcut ? <kbd className="as-nav-shortcut">{action.shortcut}</kbd> : null}</Menu.Item>}
  </Fragment>)}</>;
}

/** The portal carries its own theme, so standalone surfaces never depend on body CSS. */
export function NavOverflowMenu({ label = 'More options', actions = [], children, id: suppliedId, align = 'end', heading, conversationMobile = false }: { label?: string; actions?: NavAction[]; children?: ReactNode; id?: string; align?: 'start' | 'center' | 'end'; heading?: string; conversationMobile?: boolean }) {
  const { menu, setMenu, theme } = useNav();
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  const style = useNavStyle();
  return <Menu.Root open={menu === id} onOpenChange={(open) => setMenu(open ? id : null)}>
    <Menu.Trigger asChild><button type="button" className="as-nav-button" aria-label={label} title={label}>{children ?? <MoreHorizontal />}</button></Menu.Trigger>
    <Menu.Portal><Menu.Content data-nav-theme={theme} style={style} className={cx("as-nav-scope as-nav-popover", conversationMobile && "as-nav-conversation-mobile-menu")} align={align} sideOffset={conversationMobile ? -40 : 8} collisionPadding={12}>
      <Menu.Label className="as-nav-menu-heading">{heading ?? label}</Menu.Label>
      {actions.length ? <MenuActions actions={actions} /> : <div className="as-nav-empty">No actions available</div>}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}

export function NavTopbarLogo({ variant = 'mark', onClick, toggle = false }: { variant?: 'mark' | 'expanded'; onClick?: () => void; toggle?: boolean }) {
  const { data, open, isMobile, toggle: toggleNavigation } = useNav();
  const [logoFailed, setLogoFailed] = useState(false);
  const label = toggle ? (open ? 'Close sidebar' : 'Open sidebar') : (data.brand?.name ?? 'Home');
  if (toggle) return <button type="button" className="as-nav-work-brand-toggle" data-mobile={isMobile || undefined} aria-label={label}
    title={label + ' (⌘⇧S)'} aria-keyshortcuts="Meta+Shift+S" aria-expanded={open} onClick={() => { if (isMobile && !open) data.onMobileNavigationSectionChange?.('history'); toggleNavigation(); }}>
      <span className="as-nav-work-brand-toggle__mark as-nav-brand-mark" aria-hidden="true">
        {data.brand?.icon ? data.brand.icon : data.brand?.logo && !logoFailed ? <>
          <img className="as-nav-logo-dark" src={data.brand.logo} alt="" onError={() => setLogoFailed(true)} />
          <img className="as-nav-logo-light" data-fallback={!data.brand.lightLogo || undefined}
            src={data.brand.lightLogo ?? data.brand.logo} alt="" onError={() => setLogoFailed(true)} />
        </> : <PanelLeft />}
      </span>
      <span className="as-nav-work-brand-toggle__control" aria-hidden="true">{open ? <X size={20}/> : <><svg className="as-nav-mobile-menu-glyph" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M4 8h10M4 16h14"/></svg><span className="as-nav-desktop-menu-glyph"><PanelLeft size={20}/></span></>}</span>
    </button>;
  return <button type="button" className="as-nav-button as-nav-brand" aria-label={label} title={label} onClick={onClick ?? (() => data.brand?.home && data.onNavigate?.(data.brand.home))}>
    <span className="as-nav-brand-mark">{data.brand?.logo && !logoFailed ? <><img className="as-nav-logo-dark" src={data.brand.logo} alt="" onError={() => setLogoFailed(true)} /><img className="as-nav-logo-light" data-fallback={!data.brand.lightLogo || undefined} src={data.brand.lightLogo ?? data.brand.logo} alt="" onError={() => setLogoFailed(true)} /></> : <PanelLeft />}</span>
    {variant === 'expanded' ? <span>{data.brand?.name}</span> : null}
  </button>;
}

export function NavBreadcrumbs() {
  const { data, isMobile, close } = useNav();
  const breadcrumbs = data.breadcrumbs ?? [];
  return <nav className="as-nav-breadcrumbs" aria-label="Breadcrumb"><ol>{breadcrumbs.map((item, index) => <li key={item.id}>
    {index > 0 ? <span aria-hidden="true" className="as-nav-separator">/</span> : null}
    {index === breadcrumbs.length - 1 ? <span aria-current="page" title={item.label}>{item.label}</span> : item.href
      ? <a href={item.href} onClick={(event) => { if (data.onNavigate) { event.preventDefault(); data.onNavigate(item.href!); } if (isMobile) close(); }}>{item.label}</a>
      : <span>{item.label}</span>}
  </li>)}</ol></nav>;
}

export function NavProjectContext() {
  const { data } = useNav();
  const conversation = data.conversation;
  if (!data.project && !conversation && data.breadcrumbs?.length) return <NavBreadcrumbs />;
  return <div className="as-nav-context">
    {data.project ? <><NavOverflowMenu label={data.project.name} actions={data.projectActions}><Folder /><span className="as-nav-project-name">{data.project.name}</span><ChevronDown /></NavOverflowMenu><span className="as-nav-separator">/</span></> : null}
    <span className="as-nav-title" title={conversation?.title}>{conversation?.title ?? data.brand?.name}</span>
    {data.mode ? <span className="as-nav-mode-label">· {data.mode === 'work' ? 'Work' : 'Chat'}</span> : null}
  </div>;
}

export function NavTopbarSpacer() { return <span className="as-nav-spacer" />; }

export function NavFilesResources() {
  const { data } = useNav();
  return <NavOverflowMenu label="Files & resources" actions={data.resourceActions}><Files /></NavOverflowMenu>;
}

export function NavPinnedSummary() {
  const { data } = useNav();
  const [open, setOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [activeAdd, setActiveAdd] = useState<string | null>(null);
  useEffect(() => { setOpen(false); setExpandedGroups({}); setActiveAdd(null); }, [data.conversation?.id]);
  const subagents = data.pinnedSummary?.subagents ?? [];
  const outputs = data.pinnedSummary?.outputs ?? [];
  const sources = data.pinnedSummary?.sources ?? [];
  const item = (value: string | { id: string; label: string; kind?: string; onSelect?: () => void }, index: number, group: string) => {
    const entry = typeof value === 'string' ? { id: group + index, label: value, kind: group, onSelect: undefined } : value;
    const Icon = group === 'sources' ? FileText : FileCode2;
    const contents = <><Icon size={16} aria-hidden="true"/><span className="as-nav-activity-item__title">{entry.label}</span>
      {entry.kind ? <small>{entry.kind}</small> : null}</>;
    return entry.onSelect ? <Menu.Item asChild key={entry.id}>
      <button type="button" className="as-nav-activity-item" onClick={entry.onSelect} title={entry.label}>{contents}</button>
    </Menu.Item> : <div key={entry.id} className="as-nav-activity-item" title={entry.label}>{contents}</div>;
  };
  const addControl = (title: string, group: string, actions?: NavAction[], add?: () => void) => {
    if (actions?.length) return <Menu.Item className="as-nav-activity-add"
      aria-label={'Add ' + title.toLowerCase()} title={'Add ' + title.toLowerCase()}
      aria-expanded={activeAdd === group}
      onSelect={event => { event.preventDefault(); setActiveAdd(current => current === group ? null : group); }}>
      <Plus size={16} aria-hidden="true"/>
    </Menu.Item>;
    return add ? <Menu.Item className="as-nav-activity-add"
      aria-label={'Add ' + title.toLowerCase()} title={'Add ' + title.toLowerCase()} onSelect={add}>
      <Plus size={16} aria-hidden="true"/>
    </Menu.Item> : null;
  };
  const more = (group: string, count: number) => !expandedGroups[group] && count > 5
    ? <Menu.Item asChild><button type="button" className="as-nav-activity-more" onClick={event => { event.preventDefault(); setExpandedGroups(prev => ({ ...prev, [group]: true })); }}>Show {count - 5} more</button></Menu.Item>
    : null;
  const section = (title: string, entries: Array<string | {id:string;label:string;kind?:string;onSelect?:()=>void}>, group: string, actions?: NavAction[], add?: () => void) =>
    <section className="as-nav-activity-section" aria-label={title}>
      <div className="as-nav-activity-section-head"><span>{title}</span>{addControl(title, group, actions, add)}</div>
      {activeAdd === group && actions?.length ? <div className="as-nav-activity-add-actions" role="group" aria-label={title + ' actions'}>
        <MenuActions actions={actions}/>
      </div> : null}
      {entries.length ? (expandedGroups[group] ? entries : entries.slice(0, 5)).map((entry, index) => item(entry, index, group))
        : <p className="as-nav-activity-empty">No {title.toLowerCase()} yet</p>}
      {more(group, entries.length)}
    </section>;
  // A blank conversation must not advertise an empty sources/outputs panel.
  if (!data.conversation || (!outputs.length && !sources.length)) return null;
  return <Menu.Root open={open} onOpenChange={next => { setOpen(next); if (!next) { setExpandedGroups({}); setActiveAdd(null); } }}>
    <Menu.Trigger asChild><button type="button" className="as-nav-button as-nav-activity-trigger"
      aria-label="Toggle pinned summary" title="Sources and outputs" aria-expanded={open} aria-pressed={open}>
      <PinnedSummaryIcon/><span className="as-nav-icon-help" aria-hidden="true">Sources and outputs</span></button></Menu.Trigger>
    <Menu.Portal><Menu.Content align="end" sideOffset={8} collisionPadding={12}>
      <NavScope className="as-nav-popover as-nav-summary-popover as-nav-activity-popover">
        <Menu.Label className="as-nav-activity-title">Sources &amp; outputs</Menu.Label>
        {subagents.length ? <>
          <section className="as-nav-activity-section" aria-label="Subagents">
            <div className="as-nav-activity-section-head"><span>Subagents</span><small>{subagents.length} used</small></div>
            {(expandedGroups.subagents ? subagents : subagents.slice(0, 5)).map(agent =>
              <Menu.Item asChild key={agent.id}><button type="button" className="as-nav-activity-item" disabled={!agent.onSelect} onClick={agent.onSelect}>
                <Users size={16} aria-hidden="true"/><span className="as-nav-activity-item__title">{agent.label}</span>
                {agent.status ? <small>{agent.status}</small> : null}
              </button></Menu.Item>)}
            {more('subagents', subagents.length)}
          </section>
          <Menu.Separator className="as-nav-menu-separator"/>
        </> : null}
        {section('Outputs', outputs, 'outputs', data.pinnedSummary?.outputActions, data.pinnedSummary?.onAddOutput)}
        <Menu.Separator className="as-nav-menu-separator"/>
        {section('Sources', sources, 'sources', data.pinnedSummary?.sourceActions, data.pinnedSummary?.onAddSource)}
      </NavScope>
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}

function PinnedSummaryIcon() {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>
    <path d="M14 4h7"/><path d="M14 9h7"/><path d="M14 15h7"/><path d="M14 20h7"/>
  </svg>;
}

export function NavShareIcon() {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 2v13"/><path d="m16 6-4-4-4 4"/><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/>
  </svg>;
}

/** One action contract for the topbar, fallback header, and independent consumers. */
export function NavConversationActions({ additionalActions = [], mobile = false }: { additionalActions?: NavAction[]; mobile?: boolean } = {}) {
  const { data } = useNav();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const conversation = data.conversation;
  useEffect(() => { setRenaming(false); setDeleting(false); }, [conversation?.id]);
  if (!conversation) return null;
  const extras = data.getConversationActions?.(conversation) ?? data.conversationActions ?? [];
  const actions: NavAction[] = [];
  const add = (action: NavAction) => { if (!actions.some(item => item.id === action.id)) actions.push(action); };
  if (data.onRenameConversation) add({ id: 'rename', label: 'Rename', icon: <Pencil />, onSelect: () => setRenaming(true) });
  if (data.onPinConversation) add({ id: 'pin', label: conversation.pinned ? 'Unpin' : 'Pin', icon: <Pin />, onSelect: () => data.onPinConversation?.(conversation.id) });
  extras.forEach((action, index) => add({ ...action, separatorBefore: action.separatorBefore || (index === 0 && actions.length > 0) }));
  additionalActions.forEach((action, index) => add({ ...action, separatorBefore: action.separatorBefore || (index === 0 && actions.length > 0) }));
  if (data.onArchiveConversation) add({ id: 'archive', label: 'Archive', icon: <Archive />, separatorBefore: true, onSelect: () => data.onArchiveConversation?.(conversation.id) });
  if (data.onDeleteConversation) add({ id: 'delete', label: 'Delete', icon: <Trash2 />, destructive: true, separatorBefore: !data.onArchiveConversation && !actions.some(item => item.id === 'archive'), onSelect: () => setDeleting(true) });
  if (data.onAssignConversationToProject && data.projects?.length) add({
    id: 'project', label: 'Move to project', icon: <Folder />, separatorBefore: true,
    children: [
      ...data.projects.map(project => ({ id: 'project-' + project.id, label: project.name, onSelect: () => data.onAssignConversationToProject?.(conversation.id, project.id) })),
      ...(conversation.projectId ? [{ id: 'project-clear', label: 'Remove from project', separatorBefore: true, onSelect: () => data.onAssignConversationToProject?.(conversation.id, null) }] : []),
    ],
  });
  const mobileOrder = ['share-chat', 'pin', 'project', 'plugins', 'lock-chat', 'uploaded-files', 'find-chat', 'rename', 'workspace-actions', 'copy', 'archive', 'delete'];
  if (mobile && data.onShare) add({ id: 'share-chat', label: 'Share', icon: <NavShareIcon />, onSelect: data.onShare });
  const displayedActions = mobile ? [...actions].sort((a,b) => {
    const rank = (id: string) => mobileOrder.includes(id) ? mobileOrder.indexOf(id) : 9;
    return rank(a.id) - rank(b.id);
  }).map(action => ({ ...action, separatorBefore: false,
    label: action.id === 'project' ? 'Add to project' : action.id === 'share-chat' ? 'Share' : action.label,
  })) : actions;
  return <>
    <NavOverflowMenu id="active-conversation-actions" label="Conversation options" heading={mobile ? conversation.title : undefined} conversationMobile={mobile} actions={displayedActions} />
    {data.onRenameConversation ? <RenameDialog open={renaming} onOpenChange={setRenaming} title="Rename conversation" value={conversation.title} onSave={title => data.onRenameConversation?.(conversation.id, title)} /> : null}
    {data.onDeleteConversation ? <ConfirmDeleteDialog open={deleting} onOpenChange={setDeleting} title={conversation.title} onConfirm={() => data.onDeleteConversation?.(conversation.id)} /> : null}
  </>;
}

export function NavShareButton() {
  const { data } = useNav();
  if (!data.onShare) return null;
  return <button type="button" className="as-nav-button" onClick={data.onShare} aria-label="Create a public link" title="Create a public link"><NavShareIcon /><span className="as-nav-share-label">Share</span></button>;
}

export function NavAccountSwitcher({ accounts, activeAccountId, onAccountChange, expanded = false }: { accounts?: NavAccount[]; activeAccountId?: string; onAccountChange?: (id: string) => void; expanded?: boolean }) {
  const { data } = useNav();
  const options = accounts ?? data.accounts ?? (data.account ? [data.account] : []);
  const account = options.find((item) => item.id === (activeAccountId ?? data.account?.id)) ?? data.account;
  const change = onAccountChange ?? data.onAccountChange;
  const actions: NavAction[] = [
    ...options.filter((item) => item.id !== account?.id).map((item) => ({ id: item.id, label: item.name, disabled: !change, onSelect: () => change?.(item.id) })),
    ...(data.accountActions ?? []),
  ];
  return <div className={cx('as-nav-account', expanded && 'as-nav-account--expanded')}>
    <NavOverflowMenu label={account?.name ?? 'Account'} actions={actions} align="start">
      <span className="as-nav-avatar" data-avatar-kind={account?.avatarKind}>{account?.avatar ? <img key={account.avatar} src={account.avatar} alt="" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} onLoad={event => { event.currentTarget.hidden = false; }} /> : null}<span className="as-nav-avatar-initials" aria-hidden="true">{account?.name?.trim().split(/\s+/).slice(0,2).map(word=>word[0]?.toUpperCase()).join('') || <User />}</span></span>
      {expanded ? <span className="as-nav-account-copy"><strong>{account?.name ?? 'Account'}</strong>{account?.email ? <small>{account.email}</small> : account?.plan ? <small>{account.plan}</small> : null}</span> : null}
      {expanded ? <ChevronDown /> : null}
    </NavOverflowMenu>
  </div>;
}

export function NavModeSwitcher() {
  const { data } = useNav();
  return <div className="as-nav-mode-switch" role="group" aria-label="Conversation mode">{(['chat', 'work'] as const).map((mode) => <button type="button" key={mode} aria-pressed={data.mode === mode} onClick={() => data.onModeChange?.(mode)} disabled={!data.onModeChange}>{mode === 'chat' ? 'Chat' : 'Work'}</button>)}</div>;
}

export function NavTopbar({
  children,
  rightSlot,
  modeSlot,
  contextSlot,
  startup = false,
  className,
  showNavigationTrigger = true,
  showAccount = false,
}: {
  children?: ReactNode;
  rightSlot?: ReactNode;
  modeSlot?: ReactNode;
  contextSlot?: ReactNode;
  startup?: boolean;
  className?: string;
  showNavigationTrigger?: boolean;
  showAccount?: boolean;
}) {
  return <NavScope className={cx('as-nav-topbar', startup && 'as-nav-topbar--startup', className)}>
    {children ?? <>
      <div className="as-nav-topbar-leading">{showNavigationTrigger ? <NavTrigger aria-label="Toggle sidebar" /> : null}{!startup ? contextSlot ?? <NavProjectContext /> : null}</div>
      {startup ? <div className="as-nav-topbar-center">{modeSlot ?? <NavModeSwitcher />}</div> : modeSlot}
      <NavTopbarSpacer />
      <div className="as-nav-topbar-actions">{!startup ? <><NavConversationActions /><NavShareButton /><NavPinnedSummary /></> : null}{rightSlot}{showAccount ? <NavAccountSwitcher /> : null}</div>
    </>}
  </NavScope>;
}

function RenameDialog({ open, onOpenChange, title, value, onSave }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; value: string; onSave: (value: string) => void }) {
  const { theme } = useNav();
  const [draft, setDraft] = useState(value);
  useEffect(() => { if (open) setDraft(value); }, [open, value]);
  const style = useNavStyle();
  return <Dialog.Root open={open} onOpenChange={(next) => { if (next) setDraft(value); onOpenChange(next); }}><Dialog.Portal>
    <Dialog.Overlay className="as-nav-dialog-overlay" />
    <Dialog.Content data-nav-theme={theme} style={style} className="as-nav-scope as-nav-dialog">
      <Dialog.Title>{title}</Dialog.Title><Dialog.Description>Choose a clear name.</Dialog.Description>
      <form onSubmit={(event) => { event.preventDefault(); if (draft.trim()) { onSave(draft.trim()); onOpenChange(false); } }}>
        <input autoFocus aria-label={title} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={200} />
        <div className="as-nav-dialog-actions"><Dialog.Close asChild><button type="button" className="as-nav-button">Cancel</button></Dialog.Close><button type="submit" className="as-nav-button" disabled={!draft.trim()}>Save</button></div>
      </form>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}

function ConfirmDeleteDialog({ open, onOpenChange, title, onConfirm }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; onConfirm: () => void }) {
  const { theme } = useNav();
  const style = useNavStyle();
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal>
    <Dialog.Overlay className="as-nav-dialog-overlay" />
    <Dialog.Content data-nav-theme={theme} style={style} className="as-nav-scope as-nav-dialog">
      <Dialog.Title>Delete conversation?</Dialog.Title>
      <Dialog.Description>Delete “{title}”? This cannot be undone.</Dialog.Description>
      <div className="as-nav-dialog-actions">
        <Dialog.Close asChild><button type="button" className="as-nav-button">Cancel</button></Dialog.Close>
        <button type="button" className="as-nav-button" data-destructive="true" onClick={() => { onConfirm(); onOpenChange(false); }}>Delete</button>
      </div>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}

function ConversationRow({ item }: { item: NavConversation }) {
  const { data, close, isMobile } = useNav();
  const [rename, setRename] = useState(false);
  const selected = item.id === data.conversation?.id;
  const actions = data.getConversationActions?.(item) ?? [
    ...(data.onPinConversation ? [{ id: 'pin', label: item.pinned ? 'Unpin chat' : 'Pin chat', icon: <Pin />, onSelect: () => data.onPinConversation?.(item.id) }] : []),
    ...(data.onDeleteConversation ? [{ id: 'delete', label: 'Delete chat', icon: <Trash2 />, destructive: true, separatorBefore: true, onSelect: () => data.onDeleteConversation?.(item.id) }] : []),
  ];
  return <div className="as-nav-conversation" data-active={selected || undefined} data-nav-item-id={item.id}>
    <button type="button" className="as-nav-conversation-link" title={item.title} aria-current={selected ? 'page' : undefined} onClick={() => { data.onSelectConversation?.(item.id); if (isMobile) close(); }}><span className="as-nav-chat-dot" aria-hidden="true" /><span>{item.title}</span></button>
    <div className="as-nav-row-actions">
      {data.onRenameConversation ? <button type="button" className="as-nav-button" aria-label={`Rename ${item.title}`} title="Rename" onClick={(event) => { event.stopPropagation(); setRename(true); }}><Pencil /></button> : null}
      {actions.length ? <NavOverflowMenu id={`conversation-${item.id}`} label={`${item.title} options`} actions={actions} /> : null}
    </div>
    {data.onRenameConversation ? <RenameDialog open={rename} onOpenChange={setRename} title="Rename conversation" value={item.title} onSave={(title) => data.onRenameConversation?.(item.id, title)} /> : null}
  </div>;
}

function PinnedResourceRow({ item }: { item: NavPinnedResource }) {
  const { data, close, isMobile } = useNav();
  const Icon = item.kind === 'image' ? FileImage
    : item.kind === 'video' ? Film
    : ['design','website','product'].includes(item.kind) ? Palette
    : item.kind === 'model' ? Box
    : item.kind === 'code' ? FileCode2 : FileText;
  return <div className="as-nav-conversation" data-nav-item-id={item.id}>
    <button type="button" className="as-nav-conversation-link" title={item.title}
      onClick={() => {data.onOpenResource?.(item);if(isMobile)close();}}>
      <Icon /><span>{item.title}</span>
    </button>
  </div>;
}

function ProjectRow({ item, threads = [] }: { item: NavProject; threads?: NavConversation[] }) {
  const { data, close, isMobile } = useNav();
  const [rename, setRename] = useState(false);
  const selected = item.id === data.project?.id;
  const [expanded, setExpanded] = useState(item.id === data.conversation?.projectId);
  useEffect(() => {
    if (item.id === data.conversation?.projectId) setExpanded(true);
  }, [item.id, data.conversation?.projectId]);
  const actions = data.getProjectActions?.(item) ?? [
    ...(data.onPinProject ? [{ id:'pin', label:item.pinned ? 'Unpin project' : 'Pin project', icon:<Pin />, onSelect:()=>data.onPinProject?.(item.id) }] : []),
    ...(data.onDeleteProject ? [{ id:'delete', label:'Delete project', icon:<Trash2 />, destructive:true, separatorBefore:true, onSelect:()=>data.onDeleteProject?.(item.id) }] : []),
  ];
  return <div className="as-nav-project" data-active={selected || undefined} data-nav-item-id={item.id}>
    <div className="as-nav-project-row">
      <button type="button" className="as-nav-project-toggle" title={item.name} aria-current={selected?'page':undefined}
        onClick={()=>{data.onSelectProject?.(item.id);if(isMobile)close();}}>
        <Folder /><span>{item.name}</span>
      </button>
      <div className="as-nav-row-actions">
        {threads.length ? <button type="button" className="as-nav-button as-nav-project-disclose"
          aria-label={(expanded ? 'Collapse ' : 'Expand ') + item.name + ' conversations'}
          aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          <ChevronDown aria-hidden="true" data-expanded={expanded} />
        </button> : null}
        {data.onRenameProject ? <button type="button" className="as-nav-button" aria-label={"Rename "+item.name} title="Rename" onClick={()=>setRename(true)}><Pencil /></button> : null}
        {actions.length ? <NavOverflowMenu id={"project-"+item.id} label={item.name+" options"} actions={actions} /> : null}
      </div>
    </div>
    {expanded && threads.length ? <div className="as-nav-project-threads" aria-label={item.name + ' conversations'}>
      {threads.map(thread => <ConversationRow key={thread.id} item={thread} />)}
    </div> : null}
    {data.onRenameProject ? <RenameDialog open={rename} onOpenChange={setRename} title="Rename project" value={item.name} onSave={name=>data.onRenameProject?.(item.id,name)} /> : null}
  </div>;
}

/** Visible help on both hover and keyboard focus, with the button retaining its own name. */
function NavIconAction({ label, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  const id = useId();
  return <span className="as-nav-icon-action">
    <button aria-label={label} {...props} type="button" aria-describedby={id}>{children}</button>
    <span id={id} role="tooltip" className="as-nav-icon-help">{label}</span>
  </span>;
}

function DestinationRow({ item, depth = 0 }: { item: NavDestination; depth?: number }) {
  const { data, close, isMobile, open, setOpen, storageKey } = useNav();
  const active = navDestinationActive(item);
  const [expanded, setExpanded] = useState(active);
  useEffect(() => {
    if (active) { setExpanded(true); return; }
    if (!storageKey) return;
    try { setExpanded(JSON.parse(localStorage.getItem(storageKey + ':groups') ?? '{}')[item.id] === true); } catch { /* Ignore unavailable preferences. */ }
  }, [active, storageKey, item.id]);
  const toggle = () => {
    if (!open && !isMobile) setOpen(true);
    setExpanded((current) => {
      const next = !current;
      if (storageKey) try {
        const saved = JSON.parse(localStorage.getItem(storageKey + ':groups') ?? '{}');
        localStorage.setItem(storageKey + ':groups', JSON.stringify({ ...saved, [item.id]: next }));
      } catch { /* Shell remains usable without storage. */ }
      return next;
    });
  };
  const navigate = (event: React.MouseEvent<HTMLAnchorElement | HTMLButtonElement>) => {
    if (item.href && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)) return;
    if (item.onSelect) { event.preventDefault(); item.onSelect(); }
    else if (item.href && data.onNavigate) { event.preventDefault(); data.onNavigate(item.href); }
    if (isMobile) close();
  };
  const rowClass = depth ? 'as-nav-submenu-link' : 'as-nav-destination';
  const action = item.action ? <NavIconAction
    className="as-nav-button as-nav-destination-action" label={item.action.label}
    disabled={item.action.disabled}
    onClick={(event) => { event.stopPropagation(); item.action?.onSelect(); if (isMobile) close(); }}>
    <Plus aria-hidden="true" />
  </NavIconAction> : null;
  if (item.children?.length) return <div className="as-nav-destination-group">
    {item.href ? <div className="as-nav-parent-row" data-active={active || undefined}>
      <a className={rowClass} href={item.href} title={item.label} aria-label={item.label} aria-current={item.active ? 'page' : undefined} data-active={item.active || undefined} onClick={navigate}>
        {item.icon}<span>{item.label}</span>
      </a>
      {action}
      <NavIconAction className="as-nav-button as-nav-branch-toggle" label={(expanded ? 'Collapse ' : 'Expand ') + item.label} aria-expanded={expanded} aria-controls={'as-nav-submenu-' + item.id} onClick={toggle}>
        <ChevronDown aria-hidden="true" className="as-nav-destination-chevron" />
      </NavIconAction>
    </div> : <div className="as-nav-parent-row" data-active={active || undefined}>
      <button type="button" className={rowClass} title={item.label} aria-label={(expanded ? 'Collapse ' : 'Expand ') + item.label} data-active={active || undefined} aria-expanded={expanded} aria-controls={'as-nav-submenu-' + item.id} onClick={toggle}>
        {item.icon}<span>{item.label}</span><ChevronDown aria-hidden="true" className="as-nav-destination-chevron" />
      </button>
      {action}
    </div>}
    {expanded ? <div className="as-nav-submenu" role="group" aria-label={item.label + ' pages'} id={'as-nav-submenu-' + item.id}>
      {item.children.map((child) => <DestinationRow key={child.id} item={child} depth={depth + 1} />)}
    </div> : null}
  </div>;
  const props = { className: rowClass, title: item.label, 'aria-label': item.label, 'data-active': item.active || undefined, 'aria-current': item.active ? 'page' as const : undefined };
  const destination = item.href
    ? <a {...props} href={item.href} onClick={navigate}>{item.icon}<span>{item.label}</span></a>
    : <button {...props} type="button" disabled={!item.onSelect} onClick={navigate}>{item.icon}<span>{item.label}</span></button>;
  return action ? <div className="as-nav-parent-row" data-active={active || undefined}>{destination}{action}</div> : destination;
}

function HistoryCollection({id,title,items,empty,searching=false,onOpen}:{id:string;title:string;items:ReactNode[];empty:string;searching?:boolean;onOpen?:()=>void}) {
  const {storageKey} = useNav();
  const [expanded,setExpanded] = useState(id === "projects");
  const [more,setMore] = useState(false);
  useEffect(() => {
    if (!storageKey) return;
    try { setExpanded(JSON.parse(localStorage.getItem(storageKey+':collections-v2') || '{}')[id] ?? (id === 'projects')); } catch { /* Optional UI preferences. */ }
  },[storageKey,id]);
  const toggle = () => setExpanded(value => {
    const next = !value;
    if (storageKey) try { const saved=JSON.parse(localStorage.getItem(storageKey+':collections-v2') || '{}');localStorage.setItem(storageKey+':collections-v2',JSON.stringify({...saved,[id]:next})); } catch { /* Keep usable. */ }
    return next;
  });
  const shown = searching || expanded;
  return <section aria-label={title}><h2 className="as-nav-collection-heading">
    <button type="button" className="as-nav-collection-toggle" aria-expanded={shown} onClick={toggle}>{title}<ChevronDown data-expanded={shown}/></button>
    {onOpen ? <button type="button" className="as-nav-collection-open" aria-label={'Open ' + title} title={'Open ' + title} onClick={onOpen}><FolderOpen aria-hidden="true" /></button> : null}
  </h2>
    {shown ? <>{items.length ? (more || searching ? items : items.slice(0,id === 'recent' ? 20 : 6)) : <p className="as-nav-empty">{empty}</p>}
    {items.length>(id === 'recent' ? 20 : 6) && !searching ? <button type="button" className="as-nav-collection-more" onClick={() => setMore(value => !value)}>{more?'Show less':'Show more'}</button> : null}</> : null}
  </section>;
}

function NavProductSwitcher() {
  const { data, isMobile, close, theme } = useNav();
  const style = useNavStyle();
  const switcher = data.productSwitcher;
  if (!switcher) return null;
  const active = switcher.options.find(option => option.id === switcher.active);
  const label = active?.label ?? data.brand?.name ?? 'Application';
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><button type="button" className="as-nav-product-switcher-trigger" aria-label={'Switch app. Current app: ' + label}>
      <span>{label}</span><ChevronDown aria-hidden="true" />
    </button></Menu.Trigger>
    <Menu.Portal><Menu.Content data-nav-theme={theme} style={style} className="as-nav-scope as-nav-popover as-nav-product-menu" side="bottom" align="start" sideOffset={6} collisionPadding={12}>
      <Menu.Label className="as-nav-menu-heading">Switch app</Menu.Label>
      {switcher.options.map(option => <Menu.Item key={option.id} disabled={option.disabled} className="as-nav-menu-row as-nav-product-option" onSelect={() => { if (isMobile) close(); switcher.onSelect(option.id); }}>
        {option.logo ? <span className="as-nav-product-option-mark"><img src={theme === 'light' && option.lightLogo ? option.lightLogo : option.logo} className={theme === 'light' && !option.lightLogo ? 'as-nav-product-option-invert' : undefined} alt="" /></span> : null}
        <span className="as-nav-product-option-copy"><strong>{option.label}</strong>{option.description ? <small>{option.description}</small> : null}</span>
        {option.id === switcher.active ? <Check aria-label="Selected" size={16} /> : null}
      </Menu.Item>)}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}

function SidenavContents() {
  const { data, close, isMobile, open, setOpen } = useNav();
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { if (searchOpen) searchRef.current?.focus(); }, [searchOpen]);
  const normalized = query.trim().toLowerCase();
  const conversations = (data.conversations ?? []).filter((item) => !normalized || item.title.toLowerCase().includes(normalized));
  const projects = (data.projects ?? []).filter((item) => !normalized || item.name.toLowerCase().includes(normalized) || conversations.some((conversation) => conversation.projectId === item.id));
  const pinnedConversations = conversations.filter((item) => item.pinned);
  const pinnedProjects = projects.filter((item) => item.pinned);
  const unpinnedProjects = projects.filter((item) => !item.pinned);
  const recent = conversations.filter((item) => !item.pinned && (!item.projectId || !(data.projects ?? []).some(project => project.id === item.projectId))).sort((a,b) => (b.updatedAt ?? 0)-(a.updatedAt ?? 0));
  const projectThreads = (id: string) => conversations.filter(item => item.projectId === id && !item.pinned).sort((a,b) => (b.updatedAt ?? 0)-(a.updatedAt ?? 0));
  const newConversation = data.onCreateConversation ? <button type="button" className="as-nav-destination" title="New chat" aria-label="New chat" onClick={() => { data.onCreateConversation?.(); if (isMobile) close(); }}><Plus /><span>New chat</span></button> : null;
  const insertAfter = data.destinations?.some(item => item.id === data.newConversationAfter) ? data.newConversationAfter : undefined;
  return <>
    {(data.showSidebarHeader !== false || isMobile) ? <div className="as-nav-sidenav-head"><NavTopbarLogo toggle />{data.productSwitcher ? <NavProductSwitcher /> : data.sidebarBrandSlot ?? <span className="as-nav-current-app" title={data.brand?.name}>{data.brand?.name ?? "InnerAnimalMedia"}</span>}
      {data.showHistory !== false ? <button type="button" className="as-nav-button as-nav-search-launch"
        aria-label="Search projects and conversations" aria-expanded={searchOpen}
        onClick={() => { if (!open && !isMobile) setOpen(true); setSearchOpen(value => !value); if (searchOpen) setQuery(''); }}>
        <Search aria-hidden="true" />
      </button> : null}
    </div> : null}
    <div className="as-nav-sidenav-main">
      {data.showHistory !== false && searchOpen ? <div className="as-nav-drawer-search as-nav-expanded-only">
        <label className="as-nav-search"><Search aria-hidden="true" />
          <input ref={searchRef} aria-label="Filter projects and conversations" placeholder="Find a chat or project"
            value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setSearchOpen(false); setQuery(''); } }} />
        </label>
      </div> : null}
      <div className="as-nav-destinations">
        {!insertAfter ? newConversation : null}
        {(data.destinations ?? []).map((item) => <Fragment key={item.id}><DestinationRow item={item} />{item.id === insertAfter ? newConversation : null}</Fragment>)}
      </div>
      {data.showHistory !== false ? <div className="as-nav-expanded-only as-nav-history">
        {data.historyStatus === 'error' && data.onRetryHistory ? <button type="button" className="as-nav-collection-more" onClick={data.onRetryHistory}>Retry project list</button> : null}
        <HistoryCollection id="pinned" title="Pinned" searching={Boolean(query)} empty={query ? 'No matching pinned items.' : 'Pin projects or conversations from their menus.'}
          items={[...pinnedProjects.map(item => <ProjectRow key={item.id} item={item} threads={projectThreads(item.id)} />),...pinnedConversations.map(item => <ConversationRow key={item.id} item={item} />),...(data.pinnedResources||[]).map(item => <PinnedResourceRow key={item.id} item={item} />)]} />
        <HistoryCollection id="projects" title="Projects" searching={Boolean(query)} empty={query ? 'No matching projects.' : 'Your projects will appear here.'}
          onOpen={data.onNavigate ? () => { data.onNavigate?.('/admin/projects'); if (isMobile) close(); } : undefined}
          items={unpinnedProjects.map(item => <ProjectRow key={item.id} item={item} threads={projectThreads(item.id)} />)} />
        <HistoryCollection id="recent" title="Recents" searching={Boolean(query)} empty={query ? 'No matching conversations.' : 'Your unfiled conversations will appear here.'}
          items={recent.slice(0,20).map(item => <ConversationRow key={item.id} item={item} />)} />
      </div> : null}
    </div>
    {data.showHistory !== false && data.onNavigate ? <div className="as-nav-sidenav-view-all as-nav-expanded-only"><button type="button" onClick={() => {data.onNavigate?.('/chats'); if (isMobile) close();}}>View all</button></div> : null}
    <div className="as-nav-sidenav-foot"><NavAccountSwitcher expanded /></div>
  </>;
}

function GlassMobileContents() {
  const { data, close, theme } = useNav();
  const agentProduct = data.productSwitcher?.options.find(item => item.id === 'agentsam');
  const agentLogo = theme === 'light' ? agentProduct?.lightLogo ?? agentProduct?.logo : agentProduct?.logo;
  const agentIcon = agentLogo ? <img src={agentLogo} alt="" /> : <MessageSquare />;
  const section = data.mobileNavigationSection ?? 'history';
  const setSection = (next: 'history' | 'more') => data.onMobileNavigationSectionChange?.(next);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [group, setGroup] = useState<NavDestination | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { if (searchOpen) searchRef.current?.focus(); }, [searchOpen]);
  const go = (href: string) => { close(); data.onNavigate?.(href); };
  const agent = () => { close(); if (data.productSwitcher) data.productSwitcher.onSelect('agentsam'); else data.onNavigate?.('/admin/agentsam'); };
  const settings = () => { close(); data.accountActions?.find(action => action.id === 'settings')?.onSelect?.(); };
  const show = (next: 'history' | 'more') => { setGroup(null); setQuery(''); setSearchOpen(false); setSection(next); };
  const matches = (label: string) => label.toLowerCase().includes(query.trim().toLowerCase());
  const projects = (data.projects ?? []).filter(item => matches(item.name));
  const chats = (data.conversations ?? []).filter(item => matches(item.title)).sort((a,b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const pinned = [...projects.filter(item => item.pinned).map(item => <ProjectRow key={item.id} item={item} threads={chats.filter(chat => chat.projectId === item.id && !chat.pinned)} />), ...chats.filter(item => item.pinned).map(item => <ConversationRow key={item.id} item={item} />), ...(data.pinnedResources ?? []).map(item => <PinnedResourceRow key={item.id} item={item} />)];
  const allDestinations = data.destinations ?? [];
  const tileMatches = (item: NavDestination): boolean => matches(item.label) || Boolean(item.children?.some(tileMatches));
  const findDestination = (items: NavDestination[], id: string): NavDestination | undefined => {
    for (const item of items) {
      if (item.id === id) return item;
      const child = item.children && findDestination(item.children,id);
      if (child) return child;
    }
  };
  const featured = ['projects','images','files','code','primetech'].map(id => findDestination(allDestinations,id)).filter((item): item is NavDestination => Boolean(item));
  const shortcuts = [...new Map([...featured, ...(data.mobileMoreDestinations ?? [])].map(item => [item.id, item] as const)).values()];
  const rootTiles = [...shortcuts, ...allDestinations.filter(item => !shortcuts.some(feature => feature.id === item.id))];
  const tiles = (group?.children ?? rootTiles).filter(item => !['home','agentsam','navigation-retry'].includes(item.id) && tileMatches(item));
  const selectTile = (item: NavDestination) => {
    if (item.children?.length) { setGroup(item); setQuery(''); return; }
    if (item.onSelect) { close(); item.onSelect(); } else if (item.href) go(item.href);
  };
  return <div className="as-nav-glass-mobile">
    <header className="as-nav-glass-header">
      <button className="as-nav-glass-icon" type="button" aria-label={group ? 'Back to More' : 'Close navigation'} onClick={() => group ? setGroup(null) : close()}>{group ? <ChevronRight className="as-nav-glass-back" /> : <X />}</button>
      <strong>{section === 'more' ? group?.label ?? 'More' : ''}</strong>
      {section === 'more' ? <button className="as-nav-glass-icon" type="button" aria-label="Settings" onClick={settings}><Settings /></button> : <span className="as-nav-glass-header-spacer" />}
    </header>
    <div className="as-nav-glass-scroll">
      {section === 'history' ? <>
        <div className="as-nav-glass-primary">
          <button type="button" onClick={() => go('/admin/home')}><House />Home</button>
          <button type="button" onClick={agent}>{agentIcon}AgentSam</button>
          <button type="button" onClick={() => show('more')}><NavMoreGlyph />More</button>
        </div>
        {data.historyStatus === 'error' && data.onRetryHistory ? <button className="as-nav-collection-more" onClick={data.onRetryHistory}>Retry history</button> : null}
        <section className="as-nav-glass-history"><h2>Pinned</h2>{pinned.length ? pinned : <p className="as-nav-empty">Pin projects and chats to keep them here.</p>}
          {showAll ? projects.filter(item => !item.pinned).map(item => <ProjectRow key={item.id} item={item} threads={chats.filter(chat => chat.projectId === item.id)} />) : null}
          <button type="button" className="as-nav-glass-see-all" onClick={() => setShowAll(v => !v)} aria-expanded={showAll}><ChevronDown />{showAll ? 'See less' : 'See all'}</button>
        </section>
        <section className="as-nav-glass-history"><h2>Chats</h2>{chats.filter(item => !item.pinned).slice(0,query ? undefined : 30).map(item => <ConversationRow key={item.id} item={item} />)}
          {data.onNavigate ? <button className="as-nav-glass-see-all" type="button" onClick={() => go('/chats')}>All chats</button> : null}
        </section>
      </> : <>
        {group?.href || group?.onSelect ? <button className="as-nav-glass-see-all" type="button" onClick={() => { if (group.onSelect) { close(); group.onSelect(); } else if (group.href) go(group.href); }}>Open {group.label}</button> : null}
        {group?.action ? <button className="as-nav-glass-see-all" type="button" disabled={group.action.disabled} onClick={() => { close(); group.action?.onSelect(); }}>{group.action.label}</button> : null}
        <div className="as-nav-glass-grid">{tiles.map(item => <button type="button" key={item.id} onClick={() => selectTile(item)}><strong>{item.label}</strong><span>{item.id === "images" ? <FileImage /> : item.id === "files" ? <Files /> : item.icon ?? <Folder />}</span></button>)}</div>
        {!tiles.length && <p className="as-nav-empty" role="status">{query.trim() ? "No apps match your search." : "No apps available."}</p>}
        {!group && !query.trim() ? <div className="as-nav-glass-account"><NavAccountSwitcher expanded /></div> : null}
      </>}
    </div>
    <div className="as-nav-glass-bottom">
      {searchOpen || section === 'more' ? <label className="as-nav-glass-search"><Search /><input ref={searchRef} aria-label="Search navigation" placeholder={section === 'more' ? 'Search apps' : 'Search chats and projects'} value={query} onChange={e => setQuery(e.target.value)} /></label> : null}
      {section === 'history' ? <div className="as-nav-glass-actions">
        <button type="button" className="as-nav-glass-new" onClick={() => { close(); data.onCreateConversation?.(); }}><Pencil />New</button>
        <div className="as-nav-glass-tools"><button type="button" aria-label="Search" onClick={() => { setSearchOpen(v => !v); setQuery(''); }}><Search /></button><button type="button" aria-label="Settings" onClick={settings}><Settings /></button></div>
      </div> : <NavLaunchDock label="Primary mobile navigation" items={[
        {id:'home',label:'Home',icon:<House />,onSelect:()=>go('/admin/home')},
        {id:'agentsam',label:'AgentSam',icon:agentIcon,onSelect:agent},
        {id:'more',label:'More',icon:<NavMoreGlyph />,active:true,onSelect:()=>show('more')},
      ]}/>}
    </div>
  </div>;
}

export function NavSidenav() {
  const { data, open, isMobile, isPeeking, peekable, setPeeking, setOpen, toggle, menu, resizable, width, setWidth } = useNav();
  const mobileDrawerRef = useRef<HTMLElement | null>(null);
  const wasMobileOpen = useRef(false);
  const [hint, setHint] = useState<{label:string; top:number; left:number} | null>(null);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hintRow = useRef<HTMLElement | null>(null);
  const hideHint = () => { clearTimeout(hintTimer.current); hintTimer.current = undefined; hintRow.current = null; setHint(null); };
  const showHint = (target: EventTarget | null) => {
    if (open || isMobile || !(target instanceof Element)) { hideHint(); return; }
    const row = target.closest<HTMLElement>('.as-nav-destination, .as-nav-account button');
    if (!row) { hideHint(); return; }
    if (row === hintRow.current && (hintTimer.current !== undefined || hint !== null)) return;
    clearTimeout(hintTimer.current);
    const label = row.getAttribute('aria-label') || row.getAttribute('title');
    if (!label) { hideHint(); return; }
    hintRow.current = row;
    hintTimer.current = setTimeout(() => {
      if (hintRow.current !== row || !row.isConnected || open) { setHint(null); return; }
      const rect = row.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) { setHint(null); return; }
      setHint({label, top: Math.max(8, Math.min(window.innerHeight - 44, rect.top + (rect.height - 32) / 2)), left: rect.right + 10});
    }, 160);
  };
  useEffect(() => { hideHint(); return () => clearTimeout(hintTimer.current); }, [open, isMobile, menu]);
  useEffect(() => {
    const handleNavigationShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey &&
          event.key.toLowerCase() === 's') {
        event.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', handleNavigationShortcut);
    return () => window.removeEventListener('keydown', handleNavigationShortcut);
  }, [toggle]);
  useEffect(() => {
    const dismiss = () => hideHint();
    window.addEventListener('agentsam:navigate', dismiss);
    window.addEventListener('popstate', dismiss);
    window.addEventListener('hashchange', dismiss);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('blur', dismiss);
    document.addEventListener('visibilitychange', dismiss);
    return () => {
      window.removeEventListener('agentsam:navigate', dismiss);
      window.removeEventListener('popstate', dismiss);
      window.removeEventListener('hashchange', dismiss);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('blur', dismiss);
      document.removeEventListener('visibilitychange', dismiss);
    };
  }, []);
  useEffect(() => {
    if (!isMobile) { wasMobileOpen.current = false; return; }
    const previouslyOpen = wasMobileOpen.current;
    wasMobileOpen.current = open;
    if (open) {
      const frame = window.requestAnimationFrame(() =>
        mobileDrawerRef.current?.querySelector<HTMLButtonElement>('.as-nav-work-brand-toggle')?.focus());
      return () => window.cancelAnimationFrame(frame);
    }
    if (previouslyOpen) {
      document.querySelector<HTMLElement>('[data-shared-nav-toggle]')?.focus();
    }
  }, [isMobile, open]);
  // Merchant destinations may opt into the immersive mobile menu. Chat and
  // other consumers retain the package's existing push-drawer presentation.
  if (isMobile && (data.mobileNavigationPresentation === 'immersive' || data.mobileNavigationPresentation === 'glass')) return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Portal>
      <NavScope className="as-nav-mobile-immersive-portal">
        <Dialog.Overlay className="as-nav-mobile-immersive-overlay" />
        <Dialog.Content ref={(element) => { mobileDrawerRef.current = element; }} aria-describedby={undefined} className={cx("as-nav-mobile-immersive-drawer", data.mobileNavigationPresentation === 'glass' && "as-nav-glass-drawer")}>
          <Dialog.Title className="as-nav-sr-only">Application navigation</Dialog.Title>
          {data.mobileNavigationPresentation === 'glass' ? <GlassMobileContents /> : <SidenavContents />}
        </Dialog.Content>
      </NavScope>
    </Dialog.Portal>
  </Dialog.Root>;
  if (isMobile) return <NavScope className="as-nav-mobile-push-shell" data-open={open}>
    <aside ref={mobileDrawerRef} className="as-nav-mobile-drawer" data-open={open}
      aria-label="Application navigation" aria-hidden={!open} inert={!open}>
      <SidenavContents />
    </aside>
  </NavScope>;
  return <NavScope className="as-nav-sidenav-reserve" data-open={open}
    onMouseOver={(event) => showHint(event.target)} onMouseLeave={hideHint}
    onFocus={(event) => { showHint(event.target); if (peekable && !open) setPeeking(true); }}
    onBlur={(event) => { hideHint(); if (!event.currentTarget.contains(event.relatedTarget as Node | null) && !menu) setPeeking(false); }}
    onPointerDown={hideHint} onClickCapture={hideHint} onScrollCapture={hideHint}>
    {hint && !open ? createPortal(<NavScope role="tooltip" className="as-nav-rail-tooltip" style={{'--nav-tooltip-top':hint.top+'px', '--nav-tooltip-left':hint.left+'px'} as CSSProperties}>{hint.label}</NavScope>, document.body) : null}
    <aside aria-label="Application navigation" className="as-nav-sidenav" data-expanded={open || isPeeking} onMouseEnter={() => { if (peekable && !open) setPeeking(true); }} onMouseLeave={() => { if (!menu) setPeeking(false); }}><SidenavContents /></aside>
    {open && resizable ? <div className="as-nav-resize" role="separator" aria-label="Resize navigation" aria-orientation="vertical" aria-valuemin={208} aria-valuemax={400} aria-valuenow={width} tabIndex={0}
      onKeyDown={(event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setWidth(width + (event.key === 'ArrowLeft' ? -8 : 8)); } else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); setWidth(event.key === 'Home' ? 208 : 400); } }}
      onDoubleClick={() => setWidth(264)}
      onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) setWidth(event.clientX - event.currentTarget.parentElement!.getBoundingClientRect().left); }}
      onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} /> : null}
  </NavScope>;
}
