# Canvas Workspace: Design Specification

Dec 1, 2026. Source of truth: the Claude Docs artifact (rev 22), https://claude.ai/artifact/F12zUfXzhtyPJWXds3Fmuy. This file is a repo copy for agents. The state diagram (Draft, Working, Needs review, Curated) is in the artifact only.

## 1. Purpose and scope

Build requirements for one workspace where several canvases of different kinds stay open at once, each with a full tool menu, while AgentSam curates them in the background.

- **Reference:** chat column left, item tabs right, a floating tool bar per item kind, a menu per item, and an Ask pill that opens a small composer in place.
- **Already built:** the workspace container, the Design canvas, the mini AgentSam. This spec sets the bar they are brought up to.
- **Gaps:** fuller tool menus, a cleaner user flow, multi-tab, several kinds open and in use together, visible active curation.

IDs: WS shell, TB tabs, TL tools, MN menu, AG agent, FL flows, ST states, VR visual rules, SS session shell. A requirement marked (new) is not visible in the recordings and was added for multi-tab curation.

**Decisions carried in**

- One canvas engine powers Design, Whiteboard and Slides. Docs, Sheets and Data are other kinds on the same shell.
- Labels: every "Claude" in the reference reads AgentSam. "Tweaks" reads Adjust.
- No new agent inside a canvas. Only existing agents appear: main AgentSam, co-worker, CMS AgentSam, mini AgentSam.
- Inside a canvas there are only tools and menus. Templates live in the Templates gallery and are chosen before a canvas opens.
- Colors come from the active theme tokens. No baked-in presets.
- Every visible control is wired. No "coming soon" or placeholder panels.
- Product name is PrimeTech. User-facing strings do not say "Design Canvas".

## 2. Reference observations

| Surface | What the recordings show | Spec |
| --- | --- | --- |
| Split layout | Chat column left, item pane right, controls to hide chat and expand the pane | WS-1 to WS-5 |
| Tab strip | One tab per open item, kind icon, active tab outlined, close X, + at the end | TB-1 to TB-5 |
| + New menu | Docs, Slides, Design, Sheets, Data, Whiteboard, each with its own icon | TB-4 |
| Inner tabs list | Per-tab menu: Rename, Duplicate, Add subtab, Copy link, Move, Delete tab | TB-7 |
| Item menu | Opens from the title chevron; Docs and Design differ | MN-1 to MN-8 |
| Docs tool bar | Text style, table, media, checklist, dropdown, more, comment, Ask | TL-1 to TL-4 |
| Doc dropdowns | New dropdown form, templates for Status and Priority | TL-5 |
| Comments panel | Right panel with filter, menu, close, empty state | MN-2, WS-4 |
| Design tool bar | Select, hand, text, frame, sticky note, pen, shape, comment, Ask | TL-6, WS-4 |
| Ask and composer | Lit Ask pill, composer above the toolbar | AG-1 to AG-3 |
| Agent activity | One status line, loading dots, author flag, working cursor | AG-4 to AG-7 |
| Chat item cards | Each created item shows as a chat card | WS-2 |
| Empty state | "Draft a plan, memo or brief" plus "Start from a file" | ST-1 |

## 3. Workspace shell

Two regions: a chat column and an item pane. Everything else lives inside the item pane.

- **WS-1 Layout.** Chat column on the left, resizable; the item pane fills the rest. The pane stacks tab strip, header row, canvas, floating tool bar.
- **WS-2 Chat column.** Conversation, one card per item created or touched (title, kind, visibility), and the main composer. Clicking a card focuses its tab and reopens it if closed. Composer: + menu, mic, the model and effort the person picked, send that turns into stop while AgentSam works. No model is recommended or defaulted in docs, rules or prompts.
- **WS-3 Pane controls.** Top right of the strip: + New, Expand, panel toggle. Expand hides only the chat column. A "Show chat" control brings it back.
- **WS-4 Header row.** Left: item name with a chevron that opens the item menu (MN), then kind controls (Docs: inner tabs list, Editing mode. Design: page switcher, grid toggle, present, Adjust). Right: Share. A right-hand side panel (Comments, Adjust) slides in beside the canvas and never covers the toolbar.
- **WS-5 Zoom.** One zoom pill per canvas kind, same place every time. Docs default 100% with a wide-page toggle. Design and Whiteboard default to fit.
- **WS-6 Responsive.** The container and viewer are fully flexfit. Layout follows the width of the container an item sits in, not fixed breakpoints, so the same item works in a 240 px side pane, a split view, full screen and on a phone. Desktop 1280, wide 1920, tablet 1024 and 768, phone 390 are test sizes only. When the container is narrow the chat becomes a slide-over, the tab strip becomes a switcher sheet, and the toolbar becomes a compact bar with a + insert menu (SS-6). (new)
- **WS-7 Errors stay inline.** Reconnect, permission and failure states appear as a banner row under the header. They never replace the screen. Tabs and the chat stay usable.

## 4. Tab system

Two levels. **Item tabs** are the workspace strip: one per open item, any kind. **Inner tabs** are the pages inside one item: Docs tabs and subtabs, Design pages, Slides slides, Sheets sheets, Whiteboard boards.

**Item tabs**

- **TB-1 Mixed kinds.** Docs, Slides, Sheets, Design, Data and Whiteboard tabs sit side by side in one strip, in any order.
- **TB-2 Tab anatomy.** Kind icon, title (truncated, full title on hover), state badge, close X on hover and on the active tab. The active tab has an outline.
- **TB-3 States live on the tab.** See the table below. They keep updating when the tab is not focused.
- **TB-4 + New menu.** Rows in reference order: Docs, Slides, Design, Sheets, Data, Whiteboard, then a divider and "From template" (opens the Templates gallery filtered to that kind). Choosing a kind opens a new tab at once with that kind's empty state. It never injects a preset prompt into the chat.
- **TB-5 Overflow.** The strip scrolls. A tab list button lists every open item with kind icon and state. Keys: Cmd+1 to 9 jump, Cmd+W close, Cmd+Shift+T reopen the last closed. (new)
- **TB-6 Reorder and split.** Drag to reorder. Grab areas light up on hover. Dragging a tab to the right edge opens two items side by side, each with its own toolbar and header. (new)
- **TB-8 Pin.** Pinned tabs sit at the left as icon-only tabs and survive Close all. Pin is in the item menu.
- **TB-9 Persistence.** Open tabs, order, pins, the active tab, and each tab's scroll and zoom restore on reload and on another device. Inspect the existing workspace-items store first and reuse it. (new)
- **TB-10 Many tabs.** No hard cap. Past 12 open, the tab list offers "Close idle tabs" (no changes, no agent running). (new)

| State | Trigger | Tab shows |
| --- | --- | --- |
| Working | AgentSam is editing this item | Animated dots on the tab |
| Needs review | AgentSam finished and the person has not looked | Accent dot until the tab is opened |
| Comments | Open threads exist | Count |
| Unsaved or offline | Edits not yet stored | Small warning mark, hover says why |
| Idle | None of the above | Plain tab |

**Inner tabs**

- **TB-7 One pattern for every kind.** A list button opens the pages popover. Rows show the page name with a per-page menu: Rename, Duplicate, Add subtab, Copy link, Move, Delete. Footer rows: New tab, and a "Show on page" toggle where the kind has an on-page outline. Delete is blocked on the last page and says why ("A document needs at least one tab"). Design shows the same popover as the Page 1 switcher.

## 5. Item types and their tool menus

Every kind gets the same floating tool bar with the same slot order, so switching tabs never moves a hand. Only the contents of the slots change.

- **TL-1 Slot order.** Selection tools, a divider, insert tools, a divider, Comment, then the Ask pill. Always left to right in that order, centered at the bottom of the canvas.
- **TL-2 Menus open upward** from their button, one level of submenu at most. Every button has a tooltip with its name and shortcut.
- **TL-3 Contextual dimming.** A tool that cannot apply to the current selection is dimmed and its tooltip says why (the reference dims Table inside text). A control that is not wired never ships, dimmed or not.

| Kind | Selection and style | Insert | Header controls | Inner pages | Source |
| --- | --- | --- | --- | --- | --- |
| Docs | Text style: Headings font, Text font, paragraph styles | Table, Image or video, Checklist, Dropdown, More | Inner tabs list, Editing mode, Share, zoom | Tabs and subtabs | Observed, More extended (new) |
| Design | Select, Hand | Text, Frame, Sticky note, Pen, Shape | Name, Page switcher, grid toggle, Present, Adjust, Share, zoom | Pages | Observed |
| Whiteboard | Select, Hand | Text, Sticky note, Connector, Shape, Pen, Frame | Name, board switcher, Present, Share, zoom | Boards | Proposed, same engine as Design |
| Slides | Select, layout picker, theme | Text, Shape, Image, Table, Chart | Name, filmstrip toggle, Present, Share | Slides | Proposed, same engine as Design |
| Sheets | Number and date format, fill and borders, sort and filter | Dropdown chip, Chart, Formula | Name, formula bar, Share | Sheets (bottom strip) | Proposed |
| Data | Filters, data source | Chart, Metric tile, Table | Name, Refresh, Share | Pages | Proposed |

- **TL-4 Docs menus.** Text style opens two rows, Headings and Text, each with its font choice (Serif and Sans in the reference) and a submenu. More opens: Bulleted list, Numbered list, Date, Make page wide. Add to More: Quote, Code block, Divider, Callout, Embed item (another item from Related items). (new)
- **TL-5 Dropdown insert flow.** The dropdown button opens "Document dropdowns" with New dropdown, then a Templates group (Status, Priority). New dropdown shows a form: Dropdown name, options each with a color dot and drag handle, Add option, and a Create button that stays off until the name and one option exist. Option colors come from theme tokens.
- **TL-6 Design tools.** Select (V) and Hand (H) are mutually exclusive and the active one is a filled accent tile. Text, Frame, Sticky note, Pen and Shape each place on click or drag. Present stays dimmed while the page is empty and says so in its tooltip. Adjust opens the side panel (AG-10).
- **TL-7 Whiteboard and Slides** use the Design engine and toolbar frame, with only the insert slot changing. No second editor is built for either.

## 6. Item header menu

The reference menus differ by kind: Docs has Version history and Export, Design does not, and only Design has Storage and Related artifacts. Ours is one menu with one shape for every kind, so nothing is missing depending on which tab is open.

- **MN-1 Shape.** Opens from the name chevron. First line is a live "Edited N minutes ago". Groups are separated by dividers. Right-aligned meta shows counts, sizes and shortcuts. Delete is last, in the danger tone, and confirms.
- **MN-2 Review group.** Show all comments (opens the side panel), Version history, Share, Activity, Export, Copy link.
- **MN-3 Export per kind.** Docs: PDF, Markdown, Word. Slides: PowerPoint, PDF. Design: PNG, PDF, SVG, code bundle. Sheets: XLSX, CSV. Data: PDF, HTML. Whiteboard: PNG, SVG. (new)
- **MN-4 Organize group.** Pin, Rename, Duplicate, Turn into, Move to, Refresh.
- **MN-5 Turn into.** The submenu lists only kinds where a conversion makes sense (Design to Slides, Doc to Slides, Sheet to Data, Whiteboard to Design). It creates a new item in a new tab and keeps the original until the person deletes it. A short line says what carries over. (new)
- **MN-6 Access group.** Permissions, Storage, Give feedback, Related items.
- **MN-7 Storage** shows the item's size at the right and opens a real panel: assets, their sizes, where they are stored, and actions to move or clear them. Heavy assets live in the one shared R2 bucket, never in local folders.
- **MN-8 Related items** shows a count and lists linked items: ones created in the same chat, ones made with Turn into, ones embedded, and the template an item started from. Clicking a row opens or focuses its tab.
- **MN-9 Curate group.** Save as template (writes to the studio_templates registry) and Promote to (an explicit choice, for example a CMS component). An artboard never becomes a component automatically. (new)
- **MN-10 Status.** A status chip beside the name shows Draft, Working, Needs review or Curated (see FL-2). The person sets Curated. AgentSam sets Working and Needs review. (new)

| Group | Rows |
| --- | --- |
| Review | Show all comments, Version history, Share, Activity, Export, Copy link |
| Organize | Pin, Rename, Duplicate, Turn into, Move to, Refresh |
| Curate | Save as template, Promote to |
| Access | Permissions, Storage, Give feedback, Related items |
| End | Close tab, Delete |

## 7. Agent in the canvas

AgentSam is reached from the Ask pill at the end of every toolbar, and its work is visible on the tab, on the canvas and in the chat while the person keeps working.

- **AG-1 One entry point.** The Ask pill sits at the right end of every kind's toolbar. Clicking it lights the pill and the neighboring Comment button in the theme accent and opens the mini composer above the toolbar. Esc closes it.
- **AG-2 Composer anatomy.** Placeholder "Describe a change". Left: + menu (attach a file, mention another open item). Right: mic with a dropdown, then return to send. While AgentSam works, send becomes stop. The active composer has a lit outline edge, as in the reference. The approval mode control ("How should AgentSam actions be approved": Ask for approval, Approve for session, Full access, Custom, Trusted actions, Session approvals) lives in the composer's menu.
- **AG-3 Targets.** With a block, element or text range selected, the composer carries it as a chip and the mini opens beside the selection, not in another area. Comment and Ask are two actions on the same target.
- **AG-4 Status line.** One line above the composer: animated dots, a plain verb phrase for the current step, and elapsed time. Clicking it opens the full step log in the chat column.
- **AG-5 Presence on the canvas.** Docs: an author flag over the block being written. Design and Whiteboard: a labeled cursor chip "AgentSam is working" where the edit happens. The Ask pill shows loading dots while this item has a running job.
- **AG-6 Plan, then fill.** For a multi-section result AgentSam first places a pending block per section, each saying what will go there, then fills them one at a time. The person sees the outline before the content.
- **AG-7 The person's edit wins.** The person can type while AgentSam writes. If both touch the same block, the person's text stays and AgentSam re-reads it. AgentSam never edits a block that has the person's caret or selection. (new)
- **AG-8 Background work and review.** AgentSam keeps working in an unfocused tab. The tab goes Working, then Needs review. Opening it highlights what changed, with Accept and Revert per change and Accept all. (new)
- **AG-9 Multi-item turns.** One chat request can create or edit several items. Each appears as a chat card in creation order and as its own tab with its own status line. The chat says one line per item and never repeats the content. (new)
- **AG-10 Adjust panel.** The sliders button in Design opens the right panel. Empty state: "This design has no adjustable controls yet. Describe what you want to refine and AgentSam will add a control panel for it. The controls appear here when it finishes."
- **AG-11 Agents.** Only the existing agents appear: main AgentSam in the chat column and the mini AgentSam as the in-canvas composer. CMS AgentSam and co-worker threads keep their own surfaces. No canvas carries its own baked-in agent panel.

## 8. User flows

Every item moves through four states and the tab and header show the state at all times (TB-3, MN-10). AgentSam sets Working and Needs review. Only the person sets Curated. A reviewer can send an item back to Working any number of times. Template, Promote and Export stay in the item menu at every state.

**FL-1 Start a new item**

1. Click + New and pick a kind. A new tab opens at once with that kind's empty state and focus in the canvas.
2. A card for the item appears in the chat column.
3. Type in the canvas, or click Ask and describe what is wanted. AgentSam places pending blocks, then fills them.
4. The status chip reads Working, then Needs review.

**FL-2 Curate several items at once**

1. Ask in the chat for more than one item, or open several with + New.
2. Tabs open as items are created, each with its own status line and Working badge. The person can leave any tab and AgentSam keeps going.
3. Open a tab marked Needs review. Changes are highlighted. Accept or Revert each one, or Accept all.
4. To refine, select an element and click Ask. The tab goes back to Working.
5. When satisfied, the person marks the item Curated. The tab and its chat card update.
6. Related items links the set, so one click moves between the docs and canvases made for the same job.

**FL-3 Start from a template or a file**

1. Click + New then From template, or use "Start from a file" in an empty Docs tab.
2. The Templates gallery opens first. Choosing one opens it as a new tab. The template itself is never edited.
3. The source is listed under Related items.

**FL-4 Turn into, save, promote**

1. Item menu, Turn into, pick a kind. A new tab opens and the original stays.
2. Item menu, Save as template or Promote to. The confirm step says what will be written and where.

**FL-5 Hand off**

1. Share sets people and link visibility. Export offers the formats for that kind.
2. Activity shows who changed what. Version history restores an earlier state.

**FL-6 Recover (new)**

1. Close tab is reversible with Cmd+Shift+T.
2. Delete confirms, then offers Undo for 30 seconds.
3. A lost connection shows an inline banner and edits queue until it returns (WS-7).

## 9. States, feedback and visual rules

The workspace must look finished in every state, including empty, loading and failed.

- **ST-1 Empty.** Each kind has a working default. Docs: Title, "Start typing", a prompt line, and a "Start from a file" row (notes, a draft, a PDF or a CSV). Design: a blank page frame with the toolbar live. No developer text, key names or "not installed" messages. Ship a working default instead.
- **ST-2 Loading.** Show the page shape (pending blocks, skeleton frame), never a full-screen spinner.
- **ST-3 Blocked actions say why.** Delete tab on the last tab reads "A document needs at least one tab".
- **ST-4 Save feedback.** "Edited N minutes ago" at the top of the item menu is live. Offline or unsaved shows on the tab (TB-3).
- **ST-5 Errors, reconnect and permission** are inline banners (WS-7).
- **ST-6 Destructive actions** confirm, and Delete offers Undo (FL-6).

**Visual rules**

- **VR-1 Theme tokens only.** Every color, including kind icon colors, status chips and dropdown option dots, comes from the active theme tokens. Kind icons use quiet, distinct accents derived from the theme.
- **VR-2 Light and move affordances.** The active composer has a lit outline edge. Anything meant to be moved (tabs, resize handles, the chat divider, page edges) lights up on hover.
- **VR-3 Toolbar.** A floating pill, dark glass on light surfaces and light glass on dark ones. The active tool is a filled accent tile. Dividers separate the slot groups (TL-1). Tooltips carry name and shortcut.
- **VR-4 Hit targets.** 32 px minimum on desktop, 44 px on touch. Glyphs 16 to 18 px.
- **VR-5 Menus.** Rows grouped by dividers, at most seven rows per group, a chevron for a submenu, meta right-aligned, the destructive row last in the danger tone.
- **VR-6 Real logos.** Integration rows (Gmail, Drive and similar) use the real provider logo, not a generic icon.
- **VR-7 One string table.** Every label comes from a single table so "Claude" never appears. The names are AgentSam, Adjust and PrimeTech.

## 10. Build slices and acceptance

Seven slices, each small enough to prove end to end by clicking. The clicks column is the proof you run on the merged result.

| Slice | Delivers | Clicks that prove it |
| --- | --- | --- |
| 1. Shell and tab strip | Chat and item split, strip, + New opening a real tab per kind, reorder, pin, close, reopen | + New, Docs. + New, Design. + New, Docs. Drag Design to first. Close one. Cmd+Shift+T brings it back. |
| 2. Item menu | One menu shape on every kind with Version history, Export, Storage, Related items live | Open the menu on a Docs tab and a Design tab and compare rows. Export a PDF. Open Storage. |
| 3. Docs toolbar | Text style, table, media, checklist, dropdown, More with extended rows, contextual dimming | Insert each. Create a Status dropdown with three options. Put the cursor in a table and see Table dim with its reason. |
| 4. Design toolbar and header | Select, Hand, Text, Frame, Sticky note, Pen, Shape, pages popover, Present, Adjust | Draw a frame, add a sticky note, add a page, open Adjust and read the empty-state copy. |
| 5. Agent presence | Ask pill, composer, status line, working cursor, per-tab states, review changes | Ask for two docs. Switch tabs while they run. Come back to Needs review. Accept one change, revert one. |
| 6. More kinds | Whiteboard and Slides on the Design engine, Sheets and Data toolbars | + New, Whiteboard. Confirm the toolbar frame matches Design. |
| 7. Persistence, split, curation | Restore on reload, split view, status chip, Related items | Reload and see the same tabs. Drag a tab to the right edge. Mark an item Curated. |

**Acceptance**

- [ ] Docs, Design and at least one more kind are open together and each tab shows its own state.
- [ ] Every kind's item menu has the same groups in the same order (MN-1 to MN-10).
- [ ] Every toolbar follows the same slot order (TL-1) and every button has a tooltip with its shortcut.
- [ ] AgentSam works in a background tab and the tab moves from Working to Needs review without the person touching it.
- [ ] No control is labeled "coming soon" or left dimmed because it is unwired, and no developer text shows in the UI.
- [ ] No color in the workspace is hard-coded, and the word "Claude" appears nowhere.

**Open decision.** + New should list only kinds that have a working editor. Sheets has no UI yet, so either the Sheets slice moves ahead of slice 1 or + New shows five kinds until it lands. Say which you prefer.

## 11. Session shell and Creatives

The newer recordings add the layer above the item pane, the session, and show where Typeface Studio and the other creative tools belong.

- **SS-1 Three layouts, one session.** Chat plus item pane (default). Chat only with a right rail (item pane closed). Item only (expanded). The rail button at top right switches the rail on and off.
- **SS-2 Right rail.** Three collapsible sections. Progress: the agent's task list with a live dot on the current step. Outputs: a thumbnail card per item created, with title and kind, opening its tab on click. Used in this session: uploads with a count, and the context and connectors read. When narrow, the rail becomes a popover from the list button.
- **SS-3 Session menu.** Opens from the session title chevron: Pin, Rename, Add to project, Share session, Archive, Delete (danger, last). Single-key shortcuts at the right (P, R, A, D). It acts on the conversation. The item menu (MN) acts on the item. They never share rows.
- **SS-4 Add to project.** A submenu with a search field, New project, and the project list. Sessions, items and tickets then show under Work, Projects. That Projects surface needs its own fix (scrolling and layout), outside this spec.
- **SS-5 Source blocks in Docs.** A collapsible "Source" block holds code or an artboard's code, with copy and comment buttons in its corner. Its block menu: Comment, Add reaction, Copy code, Delete block. Template and SOP docs use this block for their skeletons.
- **SS-6 Phone pattern.** Top bar: back, comment count badge, share, overflow. Compact toolbar: page count, select, + insert menu, present, Adjust, zoom. A horizontal filmstrip of pages. Comments in a draggable bottom sheet with threads, resolve, add, and a "Send to AgentSam" toggle. A "Tap anywhere to comment" pill. The desktop side stage never shows on phone. This is the compact form of TL-1, not a second design.
- **SS-7 Creatives are kinds, not apps.** Design, Design system, SamSketch, Typeface Studio, SamSculpt and MovieMode register as Creative kinds in this workspace. They open as tabs, share the toolbar slots (TL-1), the item menu (MN) and Ask (AG). A kind may add docked panels.
- **SS-8 Typeface Studio layout.** Left: glyph inventory with A-Z, a-z, 0-9, Symbols. Center: glyph canvas with ascender, cap height, x-height, baseline and descender guides and node editing. Right: glyph properties, selected node, font metrics, construction source. Below: a live specimen strip. Header actions: Browse fonts, Source JSON, Export TTF, Export package, Import source. Docked panels collapse into sheets when the container is narrow.
- **SS-9 Typeface Studio data.** It reads the shared fonts table (the reference shows 249 of 249 licensed families). Its seed and migration are reconciled with the live table first, in D1, before any code. "Saved in this browser" becomes cloud-backed through Storage (MN-7).
- **SS-10 App identity.** The sidebar and the Apps manager show each app's real icon from its catalog entry, not fallback glyphs. PrimeTech shows a generic cube and GoalGuru has no icon in the reference. Source artwork is 256 by 256.

## 12. Swarm plan: ground truth, gates, lanes

Run the swarm as lanes that each own one folder and one slice of this spec, merging to main in a fixed order, because the audit found several competing versions of the same work.

**Ground truth from the audit**

- The consolidation branch `feat/agentsam-consolidation-20261201` is at `0e6d4c171`: 52 commits ahead of main, 260 files changed, clean tree, never pushed.
- PR #953 (Design Canvas surfaces, shared side stage, phone layout) merged and deployed as `c27f7e00` after that branch was cut. The consolidation branch must be rebased onto main before any PR.
- Overlaps remain: Code and Composer exist in two places (43 commits on one branch, uncommitted work in the primary checkout), and the settings worktree overlaps 39 paths with the credentials work and 37 with the PrimeTech workflow branch.
- Migration `1391_cloudflare_permission_plugin_families` in an old worktree collides with `1404_...` already on main. The fonts seed (748 lines) collides with the live fonts table (249 active slugs).
- The baseline is red: 81 TypeScript CSSProperties errors, 2 outdated companion tests, and the `copro_storage_local_unavailable` SSR diagnostic.
- The App Store install still lands on `/admin/sites` instead of the app's own destination.
- Three commits appeared in the checkout's reflog during the audit that the audit did not make, so another process was writing to the same checkout.

**Gates for every lane**

1. One integration target: the clean main worktree. Each lane works in its own dated worktree (`<slug>-<YYYYMMDD>`), finishes there, merges its own PR and prunes it.
2. One writer per checkout. No two agents share a working tree.
3. No two lanes touch the same file. Shared files (nav, shell, kind registry) belong to lane 0 until slice 1 merges.
4. D1 first, code second. New migrations are numbered from main's highest, never from an old worktree.
5. The baseline is fixed or ratcheted at 81 before lanes start, so no lane can add errors unseen.
6. The deploy guard stays: deployed source must equal origin/main. Acceptance is a deploy, then the person gets the URL and the exact clicks.
7. Nothing in an old branch, worktree or stash is deleted until the ledger marks it KEEP, MERGE, SALVAGE or SUPERSEDED.

**Lanes**

| Lane | Owns | Spec | After | Done when |
| --- | --- | --- | --- | --- |
| 0. Integration and ledger | Rebase consolidation onto main, ledger of 64 branches, 12 worktrees, 23 stashes, kind registry, baseline ratchet | Gates | None | Consolidation merged. Ledger complete. Typecheck ratchet in place. |
| 1. Shell, tabs, item menu | Workspace container, tab strip, session menu and rail | WS, TB, MN, SS-1 to SS-4 | 0 | Slices 1 and 2 |
| 2. Docs, Pages, Slides | Editors and toolbars | TL-4, TL-5, TL-7, SS-5 | 1 | Slice 3 |
| 3. Design and Whiteboard engine, phone | One canvas engine, phone pattern | TL-6, TL-7, SS-6 | 1 | Slice 4 plus a real-device pass |
| 4. Sheets and Data | Land the Design Studio sheets. Build Data new. | TL-1 table | 1 | Sheets usable. Data first build. |
| 5. Creatives | Typeface Studio, SamSketch, MovieMode as kinds, fonts migration reconciled | SS-7 to SS-9 | 1 | Typeface Studio opens as a tab and reads the live fonts table |
| 6. Agent presence | Ask pill, status line, background states, review | AG-1 to AG-11 | 1 and 7 | Slice 5 |
| 7. Code, Composer, IDE | Merge the two Code implementations into one | Outside this spec | 0 | One Code workspace |
| 8. Apps and install | Install and open lifecycle, manifest routing, real icons | SS-10 | 0 | Install, open, disable and remove work logged out and logged in |
| 9. Credentials, runtime, plugins | Key manager, runtime separation, Cloudflare permissions | Outside this spec | 0 | Reconciled migration, one proven plugin end to end |

Order: lane 0 alone first. Then lanes 7, 8 and 9 beside lane 1. Then lanes 2, 3, 4 and 5 together once lane 1 is on main. Lane 6 last.

**Destinations, from the repo trace.** The Design Canvas app has eight destinations: Page, Document, Spreadsheet, Slides, Design, Design System, Whiteboard and Code. Code hands off to the Work IDE and is not stored as a canvas. Page is its own destination (blocks, callouts, tasks). Data is not built. Brand and Workflows appear in the home's Make something new row and still need a lane.

## 13. Briefing the agents

The live app is mostly built and mostly inconsistent: three header layouts, two canvas engines, a home full of empty items, a composer that covers the toolbar and, per the repo trace, saves that fail. Brief the swarm to unify and finish what exists, not to add more.

This section comes from the recordings and the pasted repo trace. The repo itself has not been read here, so each agent starts with its own read-only check.

| Surface | Seen in the recordings | Directive |
| --- | --- | --- |
| Home | "Make something new" row (Design, Slides, Create in Code, Design System, Brand, Workflows, Whiteboard Beta), tabs All, Pinned, Yours, Shared, Brands, Templates, and a Recent grid that is mostly "Untitled" and "Empty design" cards | Create the item on the first real edit, not on click. Keep empties out of Recent. The trace counts 147 live canvases, and 48 of the 68 legacy ones are blank "Untitled Canvas". Archive blanks through the ledger, never by blind delete. |
| Mini composer | Docked at the bottom, labeled "New code session" while the Design chip is active, and it sits over the home grid and over the bottom toolbar | Label it from the active kind. Dock it above the toolbar (AG-1). It never covers content or tools. |
| Headers | Design: Artboard, Insert, Source library, Comments, Ask AgentSam, Create. Slides: its own row. Reference viewer: artboard switcher, grid toggle, play. Three grammars | One header (WS-4). Kind controls fill its slots. |
| Side panels | Design: Structure and Layers on the left. Right: Properties, Code, Adjustments, and a Comments panel | Keep. Rename Adjustments to Adjust and make it the one panel for AG-10. |
| Reference viewer | "PrimeTech - Reference" with 1440 by 900 artboards (Workspace shell, Thread menu open) and an "Open Shell source" button | It stays a read-only reference. "Open source" opens a Source block (SS-5), not another editor. |
| Blank design | "Start with a blank artboard" with an Artboard menu and "Browse source artboards" | Browse routes to the Templates gallery filtered to that kind (TB-4). The canvas itself holds only tools and menus. |
| Narrow container (the last recording) | Pane dragged to about 160 px: the toolbar drops the Ask label and moves secondary buttons into More, the title truncates, the pane collapses to a top-right toggle. The doc table does not reflow and breaks into one word per line | Chrome degrades in order: labels, then secondary buttons into More, then a sheet. Content must reflow: tables stack as cards, panels become sheets. Test every kind at 160, 240, 390, 768, 1280 and 1920 px. |

**Directives**

1. **Make saves work first.** The trace reports that every edit in the creative stage returns 409: the server compares a strong ETag while the edge returns the weak form (`W/"..."`), so no edit persists after create. The proposed fix is one server helper that accepts the weak prefix and `*`, plus the client preferring the body `contentHash`. `work-cad-models.js` and `work-samsketch-scenes.js` may compare the same way. Reproduce it read-only before patching. This is lane 0's first PR. No editor lane counts as done until a save survives a refresh.
2. **One engine, one host list.** The route and the creative stage each keep their own list of destinations and they disagree, so a second writer on one canvas is possible. The list moves to the app manifest and both read it. The older native stage retires after the 68 legacy canvases migrate. They are layout plans, 40 of them with zero artboards, so the mapping is cheap. Keep `purpose` and `dataRequirements` as notes. Data migration first, code second.
3. **Registry before new kinds.** Lane 0 builds the kind registry: the eight destinations, the Creatives (Typeface Studio, SamSketch, MovieMode), Brand and Workflows. Every lane registers into it. No lane builds a kind outside it.
4. **Every handoff is a task card.** Task (one slice, one sentence), Target (ref, file stem or page), Read first (files, sections), Done when (a testable result). The next agent never asks what the last one did.
5. **Start read-only.** Each agent's first step is a ground-truth check of the code and D1 for its own lane, written into its task card. No agent plans from this doc alone.
6. **Verify by deploy and clicks.** After a lane merges and deploys, the person gets the URL and the exact clicks from section 10. Automated browser runs are optional and never the gate.
7. **Ledger before cleanup.** Branches, worktrees, stashes and blank canvases are marked KEEP, MERGE, SALVAGE or SUPERSEDED before anything is removed.

## 14. Gallery recording (Dec 1, 1:53 pm)

A walk through `/admin/canvas?workspace=creative`, the PrimeTech gallery. It confirms that Code is intentional and adds the template model and four defects.

**What it confirms**

- **Code is a first-class kind.** Templates has a Code & UI filter. Its Source projects row holds an editable code project ("Inner Animal Media · Onboarding & Offers", an imported design source, private draft). Below it sit ten HTML source references in Onboarding & offers. Each is "Interactive source · preview, inspect and export HTML". These are the Source blocks of SS-5.
- **Templates has its own filter row.** For you, Design, Pages, Docs, Slides, Sheets, Images, Code & UI, Automations, with a search field and a count (80 templates). This is the "From template" target in TB-4. Home tabs are All, Pinned, Yours, Shared, Brands, Templates.
- **Home mixes every kind in Recent.** Document, document copy, spreadsheet, design, whiteboard, design system and presentation cards sit side by side. The kind label and edited date sit under each card. Keep this as the shared item card.
- **The sidebar is the app shell.** PrimeTech, Forms, SamSketch, MovieMode and GoalGuru sit under Apps beside AgentSam and Database Editor. PrimeTech and Forms show generic icons (SS-10).
- **The approval control is real.** "How should AgentSam actions be approved?" offers Ask for approval, Approve for session, Full access, Custom, plus Trusted actions and Session approvals. It belongs in the composer's menu (AG-2), not in a canvas.

**Defects to fix**

1. **Full-screen loader.** Opening a canvas shows "Opening Creative Workspace" over a blank dark screen for several seconds, and it repeats on each open. This breaks ST-2. Show the item's shape and skeleton in place.
2. **Wrong landing.** Clicking PrimeTech in the sidebar flashes the Code page ("What should we build?") before the gallery. Its mini composer carries a Design chip there, and the Code page is also labeled "New code session". Routing and the chip are out of sync. The chip follows the active kind (section 13), and the sidebar item goes straight to the gallery.
3. **Create in Code tile.** The "Create in Code" tile on the home row and the sidebar Code entry both end at the same page. Decide in lane 7 whether the tile opens a Code item inside the workspace (a tab) or hands off to the Work IDE, and make both entries do the same thing.
4. **Blank items.** Recent still fills with Untitled cards (see section 13, Home).

**Directive.** Lane 7 owns the Code destination and its two entry points. Lane 0's registry marks Code as a handoff kind: it opens in the Work IDE but still appears in + New, Templates and the item card.
