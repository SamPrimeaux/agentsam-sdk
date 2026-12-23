# SamSketch browser OCCT profile

This is a reduced OpenCascade.js WebAssembly build for the Boolean preview operations used by SamSketch. It is not the full OpenCascade API surface. The native AgentSam OCCT engine remains the full-featured CAD execution profile.

- Builder image: `donalffons/opencascade.js@sha256:3069f4c2e3ab62bb82d81843bad2c0f8552ee92373208f8f655ef9bf71c0524d`
- Build configuration: `apps/samsketch/scripts/occt-browser.yml`
- Regeneration command: `npm --prefix apps/samsketch run build:occt-browser`
- Exposed bindings: sphere primitives, Boolean cut, transforms, tessellation, XCAF document/shape tools, and GLB export.
- License notices: `LICENSE.opencascade-js.txt` and `LICENSE.opencascade.txt`.

The generated JS and WASM are kept together so normal application builds do not require Docker or an Emscripten toolchain.
