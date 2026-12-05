The six `@` plugin icons, used unchanged as supplied.

| File | Plugin (name in the `@` list) |
| --- | --- |
| `design-system.svg` | Design System |
| `design-in-code.svg` | Design in Code |
| `agentsam-browser-tabs-512.png` | Browser Tabs |
| `agentsam-sketch-512.png` | Sketch |
| `agentsam-create-image-512.png` | Create Image |
| `agentsam-deep-research-512.png` | Deep Research |

Each is a full-colour tile with its own ground, so it reads the same on light and dark and needs no recolouring. Served by blob id (`PLUGINS[i].src`). Draw it at 32px in the `@` list (rounded 8px) and 20px in chips. Never tint it, and never put a different glyph in its place. `MentionList` in `AgentSamUI` renders them from the `PLUGINS` list.
