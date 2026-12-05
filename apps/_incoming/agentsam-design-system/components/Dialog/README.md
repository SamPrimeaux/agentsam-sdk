A modal dialog with three variants. `default` is a solid `bg-elevated` card with `radius-xl`. `glass` uses `glass-fill-strong` with `blur-lg` and is for confirmations over rich content. `sheet` is the mobile bottom sheet: glass, full width, rounded top corners, a grab bar, and full-width 48px stacked buttons.

Provide `open`, `title`, optional `description`, `actions` (`{ label, variant: 'primary' | 'danger', onClick }`), and form fields as `children` (use `.as-field-label` and `.as-input`). Pass `onClose` to show the close button and to close on Escape or a backdrop click. Use `contained` to place the dialog inside a positioned parent instead of the viewport. Pass `width` (px) for a wider form; the body scrolls if the form is taller than the window. Settings forms use `SettingsCard`, `Select` and `Switch` as children.

- One primary action, on the right (stacked first on the sheet). A destructive dialog has an `accent-danger` button and a plain cancel; name the action ("Delete pages"), never "OK".
- Focus moves into the dialog on open, Tab is trapped, and focus returns to the opener on close.
- Write the title as a sentence of what happens; keep the description to one or two lines.
- Use the `sheet` variant below 768px and `default` or `glass` above.
