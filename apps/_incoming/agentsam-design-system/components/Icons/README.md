The AgentSam UI glyph set and the official AS mark.

`Icon` draws a glyph by `name` on a 24px grid with a 1.75 stroke (2.2 for `terminal`), round caps and joins, one ink (`currentColor`): it takes its color from the text color of its parent, so set `color` with a token (`text-muted` by default, `text-primary` active, `accent` for emphasis). `Icons` shows the whole set; `Mark` draws the AS mark in `currentColor` at any size from 16px.

- Draw every nav, menu and dialog glyph from this set. Do not mix Lucide, Heroicons or OS symbols into AgentSam chrome.
- Glyphs are quiet and architectural: one dominant shape, no fills, no text, no emoji.
- The AS mark is the only product mark in app chrome. Put it in `accent` on the rail and in `glass-ink` on glass. The companion kit is for the chat slot and agent states, not navigation.
- Status icons are a separate semantic layer from these navigation glyphs.
