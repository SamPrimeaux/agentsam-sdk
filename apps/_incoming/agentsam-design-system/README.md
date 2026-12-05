AgentSam Local Studio is a quiet workspace in cool greys with one clear blue. Every color is a `cms_themes` token, so Local Studio supports any number of colorways and the design system ships three references: **Slate** (the default dark, cool slate greys), **Light** (near-white with white cards), and **Graphite** (a neutral grey-black dark for a quieter, more editorial feel). This system defines the colorways, the glass surfaces, the side navigation (desktop and mobile), the menus and selects, the modals, and the companion slot in the chat.

## Content fundamentals

- Write in sentence case, second person, plain verbs: "New chat", "Rename project", "Delete 3 pages?". No exclamation marks, no emoji.
- Name an action by what it does ("Delete pages"), never "OK" or "Submit".
- Never show developer text in the interface: no key paths, field keys, env names or "not wired yet" labels. Ship a working default instead.

## Visual foundations

- Color: every color comes from a token, never a literal, and the token names are the `cms_themes` variable names (`bg-canvas`, `bg-surface`, `text-muted`, `color-primary`), so applying a theme row recolors every component. Three reference colorways ship, `dark` (Slate, the default), `light` and `graphite`; any other `cms_themes` row recolors the same tokens. Page `bg-canvas`; the docked menu and sidebars `bg-surface`; cards, the composer, menus, popovers and dialogs `bg-elevated`; the icon rail `bg-nav`, the darkest step. Text runs `text-primary`, `text-secondary`, `text-muted`, always in that order of brightness (muted is dimmer than secondary, never white). Hover and selected rows use `bg-hover`.
- `color-primary` (periwinkle) fills the primary button, the toggle on-state and the active-nav marker; text on it is `on-primary`. `accent` (light blue) is for links, the mark on the rail and focus (`border-focus`).
- Status colors (`accent-danger`, `accent-success`, `accent-warning`, `accent-info`) always travel with a word or an icon.
- Borders are hairlines: `border` between panels, `border-strong` on controls (3:1). Prefer `shadow-hairline` to a drawn border on cards.
- Type: `body` 15px for rows and copy, `heading` for dialog titles, `label` (uppercase) for nav group labels, `code` for terminal and keys. `display` is for covers and empty states only.
- Radius: `radius-sm` rows and inputs, `radius-md` buttons and rail items, `radius-lg` menus and previews, `radius-xl` dialogs and the mobile slideover, `radius-2xl` the composer, `radius-pill` the mobile bubble.
- Spacing runs on `space-1` to `space-7`; the rail is `rail-w` wide, menus `panel-w`, and every touch target at least `hit`.
- Focus: a solid 2px `border-focus` outline with a 2px offset, on every surface. An active composer gets a lit edge in the same color.

## Glass

Glass is for things that float above content: the desktop hover preview, the mobile bubble and slideover, glass menus and glass dialogs. It follows one rule: light glass on dark surfaces, dark glass on light surfaces, so the tokens flip with the theme and components never hardcode it. Use `glass-fill` with `blur-sm` or `blur-md`, `glass-fill-strong` with `blur-lg` for full panels, edge it with `glass-stroke`, set text in `glass-ink` and `glass-ink-muted`, and select rows with `glass-hover` and `glass-active`. Anything that is part of the page layout (the rail, the docked menu) stays solid.

## Navigation

- Desktop: `NavRail`. Icon rail on the left, one icon per real route: Code, PrimeTech, Home, Library, Analytics, Work, Sales channels, Apps (`ROUTES`, the tree as it is in the app today). Hover an icon and a glass preview of that route's menu slides out; click it and the route opens with its menu docked beside the rail. Home's menu carries New chat, Pinned and Recents. Account, Stores, Settings and Sign out live in the avatar menu at the foot of the rail, not in the route list.
- Mobile: `MobileNav`. One glass bubble at the top left opens a full-screen glass slideover. Routes list first; tapping one drills into its menu with a Back control.
- Below 768px use `MobileNav`; above it use `NavRail`. Never show both.

## Phone surface

The phone is a flat set of three places, not a tree: the dock holds Home, Code and More. Everything else is one tap away in More, so the screen never needs a second level of navigation. The routes are the real ones from the app (see Design notes); nothing here is invented.

- Dock (`Dock`): three icons in a row, the current one in a filled pill: Home, Code (the official InnerAnimal cloud-code symbol, `Icon name="cloud"`) and More. It floats over content on a fade to the canvas. Never add a fourth.
- More (`DestinationGrid`): a two-column grid of tiles, each a name, the children it opens and a tinted icon chip. The tiles are the real top-level groups that are not in the dock (`DESTINATIONS`): PrimeTech, Library, Analytics, Work, Sales channels, Apps. A tile opens its group (Library opens the file grid, the others a `ListRow` list of their children). The chip color is a theme tone, never a literal.
- Top bar (`TopBar`): a glass button at each end. The left one opens the drawer and carries a dot when something is new; the right one is settings, or on a detail screen a back button. A detail screen puts its title in the middle and groups two or more actions in one `GlassPill`; an action can open a glass `Menu`.
- Drawer (`SideDrawer`): a flat glass list, Code, PrimeTech and Home first, then Pinned and Recents, then New chat, search and settings along the bottom edge. Titles in the previews are samples; the app feeds its own.
- Lists inside a destination: `PillTabs` for filters (scrolls sideways, the active tab scrolls into view), `FileGrid` for files (two columns, images all preview, files get a name and kind), `ListRow` for text rows.
- Code and agent work: the composer's + opens a large glass menu of icon-chip rows (Camera, Photos, Files, Plugins, Plan mode, Pursue goal; `ADD_OPTIONS`). With an `approval` chip it becomes a stacked card, text above and tools below; the chip shows the current mode (shield icon plus "Approve for me") and opens the approvals `Sheet`. The workspace is a separate round glass button above the composer. The sheet asks "How should AgentSam actions be approved?", carries the one-line note that tool authorization and confirmations stay enforced (`APPROVAL_NOTE`), then the choices (`APPROVAL_OPTIONS`: Ask for approval, Approve for me, Full access, Custom), then `ApprovalExtras`: a Trusted actions row and Session approvals with a refresh. Full access uses the warning tone and says what it does in words.
- Search (`FloatingSearch`) is one glass pill above the dock, text centered. The composer (`Composer`) takes the same place on Home and in chat: a + menu, the text, and a mic that becomes send once there is text. The focused composer has a lit edge.
- Size screens against iPhone 13 Pro, 390 x 844 (`PhoneFrame`). Touch rows are 44px or taller; phone menus open at 52px rows.

## Home

Home is the one screen people land on every day, so it uses the whole canvas instead of a 960px column in the middle of it. Desktop (`HomeSurface` preview) is two zones: the main column and the co-worker panel.

- Top row: the headline on the left and `SiteStatus` on the right (a live thumbnail, the domain, a Live dot, Edit theme and View store). That replaces the small floating website preview.
- `HomeComposer` ("Work with AgentSam") sits under it only while the co-worker panel is closed. With the panel open the composer lives in the panel, so there is never a second one on screen.
- `ResumeList` ("Continue where you left off") is three real recents (a chat, a site edit, a product draft), not a floating link to nothing.
- `QuickAccess` is four cards in one row: Customize theme, Products & inventory, Content & media, CAD Creator.
- `TemplateRail` fills the width, with arrows that disable at the ends. A card shows a preview (or a tone chip when there is no image), category, name, line and Create.
- `CategoryRow` ("Explore products") is a slim row of the six catalog categories. The full "Create & explore" hero stays on the Apps home; it is not repeated on Home.
- Phone: the same blocks stacked, with the composer pinned above the dock.

## Co-worker

The co-worker is the pet / agent that is active. The panel on the right (`CoworkerPanel`) is its home: the companion at the top, its state in words ("Meaux is here", "is working"), the thread, and the composer. Its empty state is the companion, "What should we work on?" and starter chips, not a bare line of text. On phone it is a full screen opened from the top-right button on Code. Never put a second composer on a screen that has the panel open, and never draw the companion with a glow.

## Menus, selects and modals

- One list, one height. Every dropdown (`Menu`, `Select`) shows `menu-rows` (7) rows of `menu-row-h` (36px, 44px on touch), then scrolls. A short list is simply shorter; a long list never grows taller. The scrollbar is a thin pill that appears on hover, and a fade at the bottom edge says there is more. Opening a list scrolls to the checked row, which carries a check at the right.
- `Menu`: solid on solid pages, glass over imagery or glass panels. Destructive items last, after a separator. Headers and separators do not count toward the seven rows. Glass menus use the strong fill and blur so content behind them never shows through.
- `Select`: a setting row (label left, current value muted at the right with a chevron) or a boxed field. Group rows in a `SettingsCard`; put an on/off row first with `Switch`.
- `Dialog`: `default` on desktop, `glass` for confirmations over rich content, `sheet` for the phone, `width` for a settings form. One primary action.

## Chat and the companion slot

The companion is the character that floats at the top centre of the thread, with its name in a small glass pill underneath, where other apps put a floating mascot. It sits directly on the canvas: no glow, halo or backlight behind it. It plays the official APNG for the agent's state (`idle`, `thinking`, `working`, `waiting`, `attention`, `success`, `error`, `resting`) and falls back to the still avatar under reduced motion. Size comes from `companion-size` (72px to 112px, following the window; 112px in the phone frame); never fix it in pixels. The thread fades out under the slot. If a companion cannot load, show Geaux, the brand default. Companions are chosen from the kit (Geaux, Meaux, and the rest); components take the companion as data.

## Themes

`theme/cms_themes.json` holds the Slate (dark), Light and Graphite rows in the `cms_themes` column shape, generated from the same palette as `tokens.json`. The dark row keeps the id and slug of `custom-iam-arctic-command-custom-b1da122358`, so it applies as an update. It fixes the muted-text tokens that were all `#ffffff` and the disabled color that matched the panel.

## Iconography

Official first: the AS mark (`Marks` assets, or `AgentSamUI.Mark`) is the only product mark in app chrome, and the terminal glyph is the official terminal icon. The route glyphs in `Navigation` are custom, made for this system on one grid and stroke, because no route icon family existed. Draw all chrome glyphs with `AgentSamUI.Icon`; do not mix in Lucide, Heroicons or OS symbols. The companion kit (Geaux, Meaux and the rest) is for the chat slot and agent states, never navigation.


## Design notes: what to fix first (from the live app)

Route map as it is today, and the source of every route in this system: New chat, Code, PrimeTech, Home; Library (Images, Videos, Models, All files); Analytics (Finance, Health); Work (Projects, Tickets); Sales channels (Online Store, Products, Audience); Apps (AgentSam, Database Editor, PrimeTech, Forms, SamSketch, MovieMode, GoalGuru); Pinned, Projects, Recents; account menu (Stores, Account, Settings, Sign out). Right panel tabs: Artifacts, Files, Co-worker.

P0, before another prototype:
1. Approvals popover is unstyled in the app: icons sit above the labels, descriptions run into titles, and the Trusted actions row shows a focus box with no row. Use `Sheet` and `ChoiceList` (desktop: the same list in a popover).
2. Contrast: in the design flow the product title, the Product preview header and "No artwork selected" are nearly invisible. Text on every surface is `text-primary`, `text-secondary` or `text-muted`; never a hand-picked grey.
3. Two composers on Home ("Work with AgentSam" and the co-worker's "Ask AgentSam"). One composer per screen.
4. Duplicated or unclear routes: PrimeTech is both a top item and an app, Projects is both under Work and its own section, AgentSam shows two logos, SamSketch and GoalGuru have no icon, "Sales chann..." is truncated. Decide one home for each.
5. Home leaves most of the canvas empty (a centered column, a dead gap under the composer, a broken image in Explore products). See Home above.
6. The collapsed rail has no PrimeTech and no label anywhere; it needs the hover preview (`NavRail`) so icons are never guesses.
7. The expanded sidebar is long: Library and Analytics open by default push Apps and Recents off screen. Keep groups collapsed until opened; on phone they are the More tiles.

Open for you to decide: whether Home should be first in the rail (it is third today, after Code and PrimeTech), whether Pinned and Recents belong under Home or on their own, and whether PrimeTech stays a top item or only an app.

## Colourway update (light and dark)

- **Light** now follows the GPT light samples: a near-white canvas (`#fcfcfd`), pure-white cards with hairline borders, near-black text, and a clear blue `color-primary` (`#1f6fd6`) for the send button, active dots and links (`accent` is the deeper `#1a63c7` so link text clears 4.5:1). Secondary and muted greys are cool and darker than before for contrast.
- **Dark** keeps the grey/blue slate but gains the lighter grey tier from the GPT dark samples: `text-primary` `#f2f4f7`, `text-secondary` `#c9ced8`, `text-muted` `#adb3bf`, `border-strong` `#7c818b`, with hairlines as a white wash (10%).
- Every pair is checked in `scripts/theme.py` (WCAG, all three colorways). `glass-fill` (dark) is unchanged until you OK the proposed value.

## @ plugin icons

`Plugins` assets hold the six tiles (Design System, Design in Code, Browser Tabs, Sketch, Create Image, Deep Research), unmodified. `MentionList` renders them with a right-hand `Plugin` tag.

## Graphite colorway and interaction states

- **Graphite** is a third reference colorway, sampled from the neutral dark Claude screenshots: canvas `#181818`, sidebar `#1e1e1e`, cards and menus `#2a2a2a`, text `#f4f4f4` / `#d4d4d4` / `#aeaeae`, a clear blue (`#2a73cb` fill, `#7ab6f5` for links and focus). It is an addition: Slate stays the default dark. Its row is `custom-iam-graphite` in `theme/cms_themes.json` and is not written to D1.
- **Compact menu** (`Menu` with `dense` and `title`): a muted title, 30px rows, 14px labels, 12px radius, and optional tinted row icons (`tone`: primary, success, warning, info, danger, all from theme tokens). Use it for desktop pickers such as "New".
- **Composer** gains `attachments` (64px thumbnails with a remove button on hover or focus), `hint` (the quiet footer line), and `lit` (the outlined edge, which an active composer also gets from focus).
- **States** preview shows every interactive control at rest, hover, focus, pressed, selected and disabled in all three colorways. Hover is one translucent `bg-hover` step, pressed is a deeper step, focus is the 2px `border-focus` ring, disabled is `text-disabled` at reduced opacity.