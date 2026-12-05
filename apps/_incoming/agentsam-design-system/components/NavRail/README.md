The desktop side navigation for AgentSam Local Studio: a 56px icon rail with one icon per route. Hovering an icon slides out a glass preview of that route's menu; clicking the icon opens the route and docks its menu beside the rail. Clicking the active icon again collapses the docked menu.

Provide `routes` (default: the real AgentSam route tree, `AgentSamUI.ROUTES`: Code, PrimeTech, Home, Library, Analytics, Work, Sales channels, Apps), an `onSelect(routeId, itemId)` handler, and the page as `children` (or a function that receives `{ route, itemId, itemLabel }`). Give the component a parent with a fixed height; it fills it.

- Every route carries its own menu: groups of items with an icon and an optional shortcut. Add routes in data, never in markup.
- The preview is glass (`glass-fill`, `blur-md`); the docked panel is solid `bg-surface` and the rail itself is `bg-nav`. Never make the docked panel glass.
- Hover intent: 110ms to open, 220ms to close. Keyboard focus on an icon opens the preview too; Escape closes it.
- The active route shows an `primary-dim` fill and a 3px `color-primary` marker on the rail edge. Do not add labels to the rail; the preview names the route.
- Use `Icon` names from the glyph set. Do not substitute Lucide or Heroicons.
- Below 768px, switch to `MobileNav`; never squeeze the rail onto a phone.
