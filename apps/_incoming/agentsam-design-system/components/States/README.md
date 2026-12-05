Interaction states for the shared controls, in all three colorways (Slate, Light, Graphite).

- Rest: `text-secondary` or `text-muted` on the surface.
- Hover: one translucent `bg-hover` step and `text-primary`.
- Focus: a solid 2px `border-focus` ring (offset 2px on buttons, inset on rows).
- Pressed: a deeper wash of `text-primary`, plus a 1px nudge on buttons.
- Selected: `bg-hover` with weight 500; a check sits at the right in menus.
- Disabled: `text-disabled`; never used for text a person must read.

`is-hover`, `is-focus` and `is-pressed` force a state for docs and previews. Real controls use `:hover`, `:focus-visible` and `:active`. The preview also shows the compact menu (`Menu dense title`) and the composer at rest, lit, and with attachments.
