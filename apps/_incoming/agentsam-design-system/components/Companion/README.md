The companion: the AgentSam character that floats at the top centre of the chat thread, with its name in a small glass pill underneath. `CompanionSlot` is the placed version; `Companion` is the bare animated image for anywhere else (a composer, an empty state, an error panel).

Provide `id` (`geaux` or `meaux` ship here) or a full `companion` object (`{ id, name, animal, avatar, states }`, the shape of the kit's `companion.json`), and `state`: `idle`, `thinking`, `working`, `waiting`, `attention`, `success`, `error` or `resting`. Each state is the kit's own APNG, so animation costs no code. Place `CompanionSlot` inside a positioned thread container and fade the thread beneath it (`.as-chat-thread` does).

- Size is `companion-size` (`clamp(72px, 9vw, 112px)`), so it adapts to the window. Pass `size` only inside a small preview frame.
- Map agent events to states: `thinking` while a reply is pending, `working` while tools run, `success` or `attention` briefly after, `error` on failure, then back to `idle`. Add `nonce` to replay the same state.
- Under `prefers-reduced-motion`, and when an animation fails to load, it shows the still avatar. An unknown id falls back to Geaux, the brand default.
- The slot announces its state politely to screen readers ("Meaux is working") and is not interactive unless you pass `onClick`, which turns it into a button for choosing a companion.
- Characters are art from the InnerAnimal kit, used unchanged. Never redraw, recolor or crop them.
- It sits straight on the canvas: no glow, halo or backlight behind it, in any theme.
