# Slides surface spec (PrimeTech)

Source of truth for the Slides surface. Built ONLY from the reference captures below. Anything not captured is marked [GAP] and is not built from memory or guesswork; it waits for a screenshot.
Naming: "Claude" -> "AgentSam", "Tweaks" -> "Adjust". Colours below are sampled for reference only; the app must resolve every colour from the active theme tokens (--dcx-*), never bake these in. Model label must bind to the user's selected model, never a hardcoded name.

## Reference captures (session uploads, 2026-11-30)
- LIVE-1 empty deck in chat: 8e39b33b (5120x2880)
- LIVE-2 generating: 56e1eb83
- LIVE-3 generating, wide-chat split: 19fb92f5
- LIVE-4 artifact menu open: b956fd01
- LIVE-5 generated deck, still building slide 8: 13e2a0d4
- EDIT-1/2/3 expanded editor, text selected: 6e3f003c, 2ec9d28f, 2f3f1451 (5002x2624)
- Screen recordings (motion): 0f623335 (2.09pm), 0d0d29af (2.12pm)
- NOT references (old PrimeTech UI, do not copy): 4e435c11 and anything with "Create / Show chat / Slides|Layers tabs".

## Two modes of the same surface
1. DOCKED: the deck inside a chat/work split (LIVE-1..5).
2. EXPANDED: full-window editor opened with the expand icon; X returns to docked (EDIT-1..3).

## 1. Docked mode layout (LIVE-*, viewport 2576x1449)
- Two panes, 1px divider, chat LEFT, artifact RIGHT, for every document type.
- Divider is draggable. It lights blue while hovered/dragged. Seen splits: 22% chat / 78% artifact (empty + generating), 44% / 56% (deck exists), 81% / 19% (user dragged wide).
- Chat column content is centred, max width about 772px (657..1430 in LIVE-3).
- Chat header, 44px tall (y 123..167): left = sidebar-toggle icon, chat title with chevron (e.g. "Untitled presentation", later "Slide generation request"); right = outline/list icon.
- Artifact header, same 44px row: easel icon + artifact title + chevron (opens the artifact menu, section 2). Right cluster: "+" (new tab), expand arrows, panel-close icon. When the menu is open an X (close tab) appears next to the title.
- Artifact action row (y about 186): left "View" with chevron, shown only when slides exist. Right, in order: "+ Add slide" (only when slides exist), play triangle (disabled until a slide exists), sliders icon (Adjust), Share (upload icon + label).
- Bottom dock, centred, rounded bar: Text (T), Image, Video with chevron, Table, Shapes with chevron, divider, Comment bubble, "Ask AgentSam" pill (filled, lighter than the bar).
- Bottom-right: zoom "100%" with chevron. Once slides exist a pager "<  1/7  >" sits left of the zoom.
- Pane backgrounds: chat #191919, artifact #181818, dock #1f1f1f, Ask pill #404040, composer #303030, start-from-file card #202020.

## 2. Artifact menu (LIVE-4), opened from the title chevron
Header line (muted): "Edited 29 minutes ago". Then, top to bottom:
Share | Activity | Export (disabled while the deck is empty) | Copy link | divider | Pin | Rename | Duplicate | Turn into > | Move to... | Refresh | Storage (right-aligned "0 B", chevron) | Permissions | Give feedback | Close tab | divider | Delete (red).
Every row has a leading outline icon; submenu rows have a trailing chevron.

## 3. Chat pane
- Empty state (LIVE-1): stacked-cards illustration, heading "Paste your ideas and turn them into slides", row button "Start from a file" with subtitle "Notes, a doc, a PDF, or a spreadsheet", pill "Design system: <name> v" (dropdown of imported design systems).
- Composer: single "Reply" field with enter icon; footer = "+", mic, waveform with chevron, design-system chip, disclaimer "AgentSam is AI and can make mistakes.", model label (model / effort / mode, e.g. "Medium  Auto").
- Composer while the agent works: blue focus outline and the enter icon becomes a stop square.
- Transcript: artifact card (easel icon, title, "AgentSam Slides" subtitle, warm-tinted fill #2a2523, rounded) at top and again at the end; user bubble with image attachments plus text; collapsed activity rows ("Reading the empty slides artifact and the design system notes >", "Used artifacts, updated tasks 11s >", "Created 10 files, read 2 files, and 20 more steps 3m 23s >" with a strip of mini thumbnails at the right); while running, a three-dot pulse.

## 4. Canvas pane once slides exist (LIVE-5)
- Filmstrip column at the left edge of the artifact pane: slide number to the left of each thumbnail, thumbnail about 136x82, vertical pitch about 93px, tiny corner radius, selected thumbnail gets a 2px blue border (#79a9eb). A trailing placeholder tile sits under the last slide while building.
- Main slide is centred in the remaining area at the shown zoom (62% in LIVE-5, 91% in LIVE-2), no chrome frame, faint edge against #181818.
- Tab title and artifact title become the deck title as soon as it is named (e.g. "PrimeTechPy - Companion Pack Expansion").

## 5. Agent-working state (the loader to build, shared by every surface)
Seen in LIVE-2, LIVE-3, LIVE-5:
- Before content exists, the filmstrip shows a grey placeholder thumbnail (#353540-ish, about 136x78) and the canvas shows a grey rounded placeholder slide (#292929, the full slide rectangle).
- An agent cursor (outlined arrow, warm cream stroke) travels over the surface. A pill label follows it, amber fill (about #936722) with light text, fully rounded.
- The pill text describes the action: "Claude is working..." in the canvas, "Invite people to view, comment, or edit." when the cursor hovers Share (it uses the control's own tooltip text), and just "Claude" when parked on the newest filmstrip placeholder. In AgentSam the name reads "AgentSam".
- Slides fill in one by one in the filmstrip; one placeholder always trails while the run is active; the main slide follows the slide being built.
- Chat composer shows the stop square and a blue focus outline for the whole run.
- Motion/timing: take from the two recordings (frame extraction pending), not from guesses.
Build as one reusable overlay (AgentCursor) driven by run events (target element, label, state), hidden when idle, respecting reduced motion.

## 6. Expanded editor (EDIT-1..3, viewport shown at 2000 wide)
- Page background #282b32; every control floats in a rounded pill or card #353840; no full-width toolbar.
- Top-left, pill A: deck-frame icon + deck title + chevron. Pill B: add-slide icon (rectangle with plus), Text (T), Image, Add chart (pie with plus), divider, cursor-comment icon + "Add comments".
- Top-right, left to right: pill C = Adjust icon (brush) in a blue-ringed circle when active + feedback/comment icon; pill D = "Fit" with chevron | divider | play icon "Present" with chevron; round "..." button; pill with avatar + "Share"; round X (back to docked).
- Left floating card, vertically centred-low: header "6 slides" + panel-toggle icon; rows = number + thumbnail (about 90x52, selected = blue border), then a "+" add tile at the bottom.
- Slide area: slide fitted with margin; selected text box = 1px blue outline with square handles on edges and corners.
- Bottom right: "Speaker notes" collapsed toggle with chevron, centred in the lower strip. Round comment button at the very bottom right of the properties panel.

### 6a. Right properties panel (title changes with selection; "Text" captured)
Card #353840, header "Text" + X. Sections in order:
1. Layout: two segmented groups of three icon buttons: align left / centre / right; align top / middle / bottom.
2. Typography: font family dropdown ("Helvetica Ne..." v) + size dropdown ("120 pt" v); row Bold, Italic, Strikethrough, Underline (Bold shown active); row align left / centre / right | clear-formatting (outlined) | bulleted list | numbered list.
3. Background: dropdown with empty-circle swatch + "None".
4. Text colour: swatch + hex dropdown ("FFFFFF") + opacity dropdown ("50 %").
5. Collapsed rows with trailing "+": Corners, Border, Shadow.
Implication for the data model: every element carries text colour + opacity, background, corners, border, shadow.

### 6b. Floating text toolbar (EDIT-2) above a selected text box
Font family v | size v | Bold (active) | Link | colour dot | Align | "..." | divider | "Comment" (bubble icon + label). One pill, #353840.

## 7. [GAP] Not in any reference. Nothing below is built until a screenshot exists
1. Present dropdown (open) and Present mode itself.
2. Fit dropdown (open).
3. The "..." menu in expanded mode.
4. Share dialog.
5. "Add slide" / layout picker (open).
6. Dock dropdowns: Video v and Shapes v (open).
7. "View" dropdown (open) and Overview.
8. Adjust (sliders) panel (open).
9. Properties panels for Image, Shape, Table, Chart, SVG, Media, and the floating toolbar for a selected shape/image.
10. Speaker notes expanded.
Old-app items with no reference and therefore removed: Slides/Layers tab switch, the Select/Hand dock, the cramped single toolbar row.
