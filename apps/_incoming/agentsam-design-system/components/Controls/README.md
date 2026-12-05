The control set for the new surface: `Button` (`variant`: primary, danger, ghost or default; `size`: sm, md, lg; `icon`; `block`), `GlassButton` and `GlassPill` for controls over content, `Switch` and `Select` inside a `SettingsCard`, `Menu`, and `PillTabs`.

- One primary button per view, on the right on desktop and full width on the phone. A destructive button names what it deletes.
- Toggle rows (`SettingRow` + `Switch`) put the label left and the switch right; a `Select` row puts the current value muted at the right. All rows share one height, and every list shows seven rows before it scrolls.
- Use solid menus on solid pages and `glass` menus over content. Mark the current choice with `checked`.
- Disabled buttons use `text-disabled`; do not hide a control that cannot be used, make the next step clear instead.
