The official AgentSam marks, copied unchanged from agentsam-sdk.

- `AgentSam-Mark.svg` is the official AS mark, black ink, for light grounds. `agentsam-mark-on-light.svg` is the same mark in ink #202020 and is what Local Studio ships on light surfaces.
- `AgentSam-Mark-White.svg` is the same mark in white ink for dark grounds and glass.
- `agentsam-terminal.svg` is the terminal glyph (single ink, `currentColor`; it draws black through `<img>`). Inline it, or use the `terminal` glyph in `Icon`.
- `agentsam-code.svg` is the cloud-terminal "AgentSam Code" identity, #f5f5f5 stroke for dark grounds.

Every file is single ink and cannot recolor through `<img>`; pick the file that matches the ground, or draw the mark in code with `AgentSamUI.Mark`, which inherits `currentColor`. Never place the mark on a busy photo without a `scrim` or glass behind it, and never redraw or recolor it with a gradient.

`custom-cloud-code-si-mono-white.svg` and `custom-cloud-code-si-mono-black.svg` are the InnerAnimal cloud-code symbol (agentsam-brand, inneranimal-cloud v1), used unchanged. It is the middle dock icon (`Icon name="cloud"` draws the same shapes in `currentColor`). Use the white file on dark and the black on light.
