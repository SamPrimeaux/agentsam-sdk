The phone surface: the pieces that make AgentSam's phone layout flat and quiet. Three dock destinations, a More grid that holds everything else, glass buttons at the top corners, one drawer, and a floating search or composer above the dock.

Compose a screen as `PhoneFrame` > `TopBar` + body + `Dock` (and `FloatingSearch` or `Composer`). Each piece is data in, event out:

- `Dock` `items`, `value`, `onChange(id)`; `DOCK_ITEMS` is Home, Code (the cloud-code symbol), More. Hide it on settings screens.
- `DestinationGrid` `destinations` (`{ id, label, icon, tone, hint }`, default `DESTINATIONS`: the real groups PrimeTech, Library, Analytics, Work, Sales channels, Apps), `onOpen(destination)`.
- `TopBar` `leading`, `title`, `trailing`. Use `GlassButton` (`icon`, `label`, `dot`, `onClick`) or `GlassPill` (`actions: [{ icon, label, menu?, width?, onClick }]`).
- `PillTabs` `tabs`, `value`, `onChange`. `FileGrid` `items` (`{ id, name?, kind?, icon?, tone?, thumb?, height? }`), `onOpen`. `ListRow` `title`, `meta`, `icon`, `tone`.
- `FloatingSearch` `placeholder`, `value`, `onChange`, `onSubmit`, `onMic`. `Composer` `placeholder`, `addMenu`, `onSubmit`, `onMic`.
- `SideDrawer` `open`, `onClose`, `primary`, `sections`, `onPick`, `onNew`, `onSearch`, `onSettings`.

- Glass sits over content only. The pill's blur is a layer behind its buttons so the menus it opens keep their own blur.
- Colors come from tokens; icon chip tones are theme tones, never literals.
- Tap targets are 44px or more. Menus open at 52px rows in the phone frame.
- Do not add a fourth dock item, a second drawer level, or a destination that does not open a real screen.

See `CodeSurface` for the stacked composer, the icon-chip add menu and the sheets.

Home and the co-worker screen use `SiteStatus`, `ResumeList`, `QuickAccess`, `TemplateRail` and `CoworkerPanel`; see `HomeSurface`.
