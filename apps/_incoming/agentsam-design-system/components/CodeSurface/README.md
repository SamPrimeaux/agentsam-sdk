The agent-work surface on the phone: the + menu, the approvals sheet and the workspace picker.

- `Composer` with `addMenu` (use `ADD_OPTIONS` or your own `{ label, icon }` rows) opens a glass menu above the + with a round icon chip per row. Add `approval` (`{ label, icon, onClick }`, the current mode) and the composer stacks: text on top, tools underneath, and the mic becomes send once there is text.
- `Sheet` (`open`, `onClose`, `title`, `link`, `full`, `leading`, `trailing`) slides up from the bottom over a scrim. The default sheet fits its content; `full` fills the screen below the status bar and takes close and confirm buttons (`GlassButton`, `primary` for the confirm). Focus moves into the sheet and Escape closes it.
- `ChoiceList` (`options`, `value`, `onChange`) is a rounded list of radio rows: icon, title, description, and a check on the chosen one. An option's `tone` (`warning`, `danger`) colors the whole row, and its description should say why in words. `APPROVAL_OPTIONS` holds the four real modes (Ask for approval, Approve for me, Full access, Custom); `APPROVAL_NOTE` is the line under the title; `ApprovalExtras` adds the Trusted actions row and Session approvals. `Sheet` takes `description` for that note.
- Approval choices are saved the moment one is tapped and the sheet closes; the picker keeps a Done button because it can change two things.
- Copy stays about the person's work: no file names, config keys or developer paths in rows, titles or descriptions.

- The workspace is its own round glass button above the composer, not a chip inside it. `chip`, `model` and `onSettings` still exist on `Composer` for other layouts.
