export interface RouteItem { id: string; label: string; icon: IconName; shortcut?: string }
export interface RouteGroup { label: string; items: RouteItem[] }
export interface Route { id: string; label: string; icon: IconName; menu: RouteGroup[] }
export type IconName = string;

export interface NavRailProps {
  /** Route map; defaults to the AgentSam Local Studio routes. */
  routes?: Route[];
  /** Controlled route id; omit to let the rail keep its own state. */
  activeRoute?: string;
  activeItem?: string;
  defaultRoute?: string;
  defaultItem?: string;
  /** Whether the route menu starts docked beside the rail. Default true. */
  defaultDocked?: boolean;
  onSelect?: (routeId: string, itemId: string) => void;
  /** Replaces the avatar at the bottom of the rail. */
  footer?: unknown;
  /** The page; a function receives { route, itemId, itemLabel }. */
  children?: unknown;
}
export interface MobileNavProps {
  routes?: Route[];
  defaultOpen?: boolean;
  /** Start inside a route's submenu. */
  defaultDrill?: string;
  defaultRoute?: string;
  onSelect?: (routeId: string, itemId: string) => void;
  children?: unknown;
}
export interface MenuItemSpec { type?: 'item' | 'separator' | 'label'; label?: string; icon?: IconName; shortcut?: string; checked?: boolean; danger?: boolean; tone?: 'primary' | 'success' | 'warning' | 'info' | 'danger'; disabled?: boolean; onSelect?: (item: MenuItemSpec) => void }
export interface MenuProps { items: MenuItemSpec[]; trigger?: unknown; label?: string; glass?: boolean; align?: 'start' | 'end'; defaultOpen?: boolean; /** rows shown before scrolling; default 7 */ rows?: number; noIconGap?: boolean; width?: number; direction?: 'down' | 'up'; chips?: boolean; /** compact 30px rows */ dense?: boolean; /** muted heading above the rows */ title?: string }
export interface DialogAction { label: string; variant?: 'primary' | 'danger'; onClick?: () => void }
export interface DialogProps { open: boolean; onClose?: () => void; title: string; description?: string; actions?: DialogAction[]; variant?: 'default' | 'glass' | 'sheet'; contained?: boolean; id?: string; /** width in px */ width?: number; children?: unknown }
export interface IconsProps { names?: IconName[]; size?: number }
export interface SelectOption { value: string | number; label: string; hint?: string }
export interface SelectProps { options: SelectOption[]; value: string | number; onChange?: (value: string | number, option: SelectOption) => void; label?: string; variant?: 'row' | 'field'; glass?: boolean; rows?: number; placeholder?: string; disabled?: boolean }
export interface SwitchProps { checked: boolean; onChange?: (checked: boolean) => void; label: string; disabled?: boolean }
export type CompanionState = 'idle' | 'thinking' | 'working' | 'waiting' | 'attention' | 'success' | 'error' | 'resting';
export interface CompanionSpec { id: string; name: string; animal?: string; avatar: string; icon?: string; states: Record<CompanionState, string> }
export interface CompanionProps { id?: string; companion?: CompanionSpec; state?: CompanionState; size?: number | string; nonce?: number; decorative?: boolean; className?: string }
export interface CompanionSlotProps extends CompanionProps { showName?: boolean; onClick?: () => void; style?: unknown }
export type Tone = 'primary' | 'accent' | 'success' | 'warning' | 'danger' | 'info';
export interface ButtonProps { variant?: 'primary' | 'danger' | 'ghost'; size?: 'sm' | 'md' | 'lg'; icon?: IconName; block?: boolean; disabled?: boolean; type?: 'button' | 'submit'; onClick?: (e: unknown) => void; children?: unknown }
export interface GlassButtonProps { icon: IconName; label: string; dot?: boolean; iconSize?: number; primary?: boolean; onClick?: () => void }
export interface GlassPillAction { icon: IconName; label: string; onClick?: () => void; menu?: MenuItemSpec[]; rows?: number; width?: number; defaultOpen?: boolean }
export interface GlassPillProps { actions: GlassPillAction[]; label?: string }
export interface TopBarProps { leading?: unknown; title?: string; trailing?: unknown }
export interface DockItem { id: string; label: string; icon: IconName }
export interface DockProps { items?: DockItem[]; value: string; onChange?: (id: string) => void }
export interface Destination { id: string; label: string; icon: IconName; tone?: Tone; hint?: string }
export interface DestinationGridProps { destinations?: Destination[]; onOpen?: (d: Destination) => void }
export interface PillTab { id: string; label: string; icon?: IconName; dot?: boolean }
export interface PillTabsProps { tabs: PillTab[]; value: string; onChange?: (id: string) => void }
export interface FileItem { id: string; name?: string; kind?: string; icon?: IconName; tone?: Tone; thumb?: string; height?: number }
export interface FileGridProps { items: FileItem[]; onOpen?: (f: FileItem) => void }
export interface ListRowProps { title: string; meta?: string; icon?: IconName; tone?: Tone; onClick?: () => void }
export interface FloatingSearchProps { placeholder?: string; value?: string; onChange?: (v: string) => void; onSubmit?: (v: string) => void; onMic?: () => void }
export interface ComposerProps { approval?: { label: string; icon?: IconName; onClick?: () => void }; model?: { label: string; effort?: string; onClick?: () => void }; placeholder?: string; value?: string; onChange?: (v: string) => void; onSubmit?: (v: string) => void; onMic?: () => void; addMenu?: MenuItemSpec[]; chip?: { label: string; onClick?: () => void }; onSettings?: () => void; settingsLabel?: string; stacked?: boolean; attachments?: { id: string; name?: string; src?: string; icon?: IconName }[]; onRemoveAttachment?: (a: { id: string }) => void; hint?: string; lit?: boolean }
export interface DrawerItem { id: string; label: string; icon?: IconName; dot?: boolean }
export interface SideDrawerProps { open: boolean; onClose?: () => void; primary?: DrawerItem[]; sections?: { label: string; items: DrawerItem[] }[]; value?: string; onPick?: (item: DrawerItem) => void; onNew?: () => void; newLabel?: string; onSearch?: () => void; onSettings?: () => void }
export interface PhoneFrameProps { time?: string; statusBar?: boolean; label?: string; children?: unknown }
export interface SheetProps { open: boolean; description?: string; onClose?: () => void; title?: string; link?: { label: string; onClick?: () => void }; full?: boolean; leading?: unknown; trailing?: unknown; children?: unknown }
export interface ChoiceOption { id: string; title: string; description?: string; icon?: IconName; tone?: 'warning' | 'danger' }
export interface ChoiceListProps { options: ChoiceOption[]; value?: string; onChange?: (id: string, option: ChoiceOption) => void; label?: string }

export interface SiteStatusProps { name: string; url: string; href?: string; status?: string; thumb?: string; actions?: { label: string; variant?: 'primary' | 'danger' | 'ghost'; icon?: IconName; onClick?: () => void }[] }
export interface QuickItem { id: string; title: string; description: string; icon: IconName; tone?: Tone }
export interface QuickAccessProps { items: QuickItem[]; title?: string; onOpen?: (item: QuickItem) => void }
export interface ResumeItem { id: string; title: string; meta: string; icon: IconName; tone?: Tone }
export interface ResumeListProps { items: ResumeItem[]; title?: string; onOpen?: (item: ResumeItem) => void }
export interface TemplateItem { id: string; category: string; title: string; description: string; icon: IconName; tone?: Tone; preview?: string }
export interface TemplateRailProps { items: TemplateItem[]; title?: string; subtitle?: string; actionLabel?: string; onCreate?: (item: TemplateItem) => void }
export interface CategoryItem { id: string; title: string; description: string }
export interface CategoryRowProps { items: CategoryItem[]; title?: string; subtitle?: string; link?: { label: string; onClick?: () => void }; onOpen?: (item: CategoryItem) => void }
export interface ModelChip { label: string; effort?: string; onClick?: () => void }
export interface HomeComposerProps { placeholder?: string; label?: string; agent?: string; link?: { label: string; onClick?: () => void }; model?: ModelChip; addMenu?: MenuItemSpec[]; compact?: boolean; value?: string; onChange?: (v: string) => void; onSubmit?: (v: string) => void; onMic?: () => void }
export interface CoworkerPanelProps { id?: string; companion?: CompanionSpec; state?: CompanionState; title?: string; suggestions?: string[]; placeholder?: string; model?: ModelChip; addMenu?: MenuItemSpec[]; onSuggest?: (s: string) => void; onSubmit?: (v: string) => void; onClose?: () => void; children?: unknown }
export interface ApprovalExtrasProps { onTrusted?: () => void; onRefresh?: () => void; trustedTitle?: string; trustedDescription?: string; sessionNote?: string }

export interface PluginItem { id: string; name: string; tag?: string; src: string }
export interface MentionListProps { items?: PluginItem[]; activeIndex?: number; label?: string; base?: string; onSelect?: (item: PluginItem) => void }
export const MentionList: (p: MentionListProps) => any;
export const PLUGINS: PluginItem[];

export interface OutputsPanelProps { progress?: { id: string; label: string; done?: boolean }[]; outputs?: { id: string; title: string; kind?: string; thumb?: string; icon?: string }[]; used?: { id: string; label: string; value: string; icon?: string }[]; /** Section open first. */ open?: 'progress' | 'outputs' | 'used' | ''; onOpenOutput?: (o: unknown) => void; className?: string }
export interface ArtifactSplitProps { title?: string; chat: React.ReactNode; composer?: React.ReactNode; details?: React.ReactNode; pane?: React.ReactNode; paneTitle?: string; paneIcon?: string; paneLabel?: string; paneOpen?: boolean; askLabel?: string; onClosePane?: () => void; className?: string }
export interface ComposerAttachmentSize { attachmentSize?: 'large' }
