# Byte Boxes

A single-file interactive lesson: type text and watch it become UTF-8 bytes, then break a staleness guard on purpose and see why two identical-looking strings compare as different. No build step, no dependencies, no network calls.

Serve the repository root and open the page (the animated hosts load from the canonical companion art, so there is one copy of the art):

    npx serve .
    # open /examples/byte-boxes/

To host it somewhere else, copy `index.html` and the two APNGs it references (`meaux/workstation/v1/meaux-easel-signature.png`, `engineer/workstation/v1/bridge-signature.png` under `assets/brand/inneranimal-companions/v1/`) and fix the two `src` paths.

Licensing: see [LICENSING.md](../../LICENSING.md). The characters' names and art are not licensed for reuse.
