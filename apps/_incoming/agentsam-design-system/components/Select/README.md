A setting row (or boxed field) that opens the same scrolling list as every menu: seven rows, then it scrolls, opening on the current choice with a check at the right. Use it for Repeat, Time, Time zone, Model, Effort and any other pick-one setting.

Provide `options` (`{ value, label, hint? }`), `value` and `onChange(value, option)`. `variant="row"` (default) lays out `label` on the left and the current value muted at the right with a chevron, for use inside `SettingsCard`; `variant="field"` is a boxed input for forms. Add `glass` over imagery and `rows` only for a one-off height.

- Compose a settings form from `SettingsCard` (a hairline card whose children are divided by hairlines), `SettingRow` and `Switch` (an on/off row, `role="switch"`), and `Select` rows. Put the on/off row first and hide the rows it controls when it is off.
- Arrow keys move through the options, Escape closes and returns focus to the row, an outside click closes.
- Option labels come from data (a model catalog, a time list), never from the component.
- Values that name a model or provider belong to the app's own catalog; this system ships no model names.
