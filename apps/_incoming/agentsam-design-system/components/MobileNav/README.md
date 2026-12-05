The phone navigation: one glass bubble (44px, `radius-pill`) floats at the top left of the screen. Tapping it slides a full-screen glass panel in from the left. The panel lists every route; tapping a route drills into that route's menu with a Back control; picking an item closes the panel and calls `onSelect(routeId, itemId)`.

Provide `routes`, `onSelect`, and the screen as `children`. Mount it as the root of the mobile shell; the bubble is `position: absolute` inside it, or `fixed` if you set `--as-bubble-position: fixed` on a parent.

- Colors: dark glass on light surfaces, light glass on dark surfaces. This is already how the tokens resolve; never hardcode it.
- Every row is at least 52px tall; the bubble and the close and back buttons are 44px (`hit`).
- Respect the safe-area insets at the top and bottom; the component already pads with `env(safe-area-inset-*)`.
- Escape closes the panel; the panel is a modal dialog and the page behind it is dimmed with `scrim`.
- The panel is full width by design. Do not turn it into a narrow drawer.
- Motion is a 300ms ease-out slide. It switches off under `prefers-reduced-motion`.
