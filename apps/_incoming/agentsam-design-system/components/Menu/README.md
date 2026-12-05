A dropdown or context menu. The trigger is yours (`trigger`, a single element) or a default button with `label`. Items are data: `{ label, icon?, shortcut?, checked?, danger?, disabled?, onSelect }`, plus `{ type: 'separator' }` and `{ type: 'label', label }`.

- Use the solid menu (`bg-elevated`, hairline `border-strong`) on solid pages and `glass` over imagery, the mobile bubble or a glass panel.
- Arrow keys move between items, Escape and an outside click close, focus returns to the trigger.
- Destructive items use `accent-danger` text and a word, never color alone, and sit last after a separator.
- A menu shows seven rows (`menu-rows`) and scrolls beyond that; it never grows taller. Mark the current choice with `checked: true`; the list opens scrolled to it. Set `rows` only for a one-off.
- `noIconGap` drops the empty icon column for plain text lists such as times.
- `align="end"` opens the menu toward the left edge for triggers at the right of a screen.

- `width` sets the popover width in px, `direction="up"` opens it above its trigger (composer + menus), and labels and separators do not count toward the seven rows.
