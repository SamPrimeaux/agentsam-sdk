# 8 · Canvas, all artboards — design reference

This is a design mockup created in a visual design tool, exported as a
standalone page. Treat it as a REFERENCE MOCKUP, not production code:
the markup and inline styles carry the design's precise values — colors,
font sizes, spacing, radii, shadows, layout — which an implementation
should replicate faithfully in its own components and styling system
rather than copy wholesale.

## Contents

- `MsCanvas.dc.html` — the artboard (a Design Component: an `<x-dc>`
  template + a small logic class). The values to replicate live in its
  inline `style="…"` attributes and the `<helmet><style>` block.
- `AgentSamMobile.dc.html` — referenced resource
- `AppInstall.dc.html` — referenced resource
- `AppInstalled.dc.html` — referenced resource
- `AppListing.dc.html` — referenced resource
- `ButtonVariants.dc.html` — referenced resource
- `ButtonVariantsLight.dc.html` — referenced resource
- `CanvasEditor.dc.html` — referenced resource
- `CanvasLibrary.dc.html` — referenced resource
- `Checkout.dc.html` — referenced resource
- `ComponentSourceMap.dc.html` — referenced resource
- `ComponentSourceMapLight.dc.html` — referenced resource
- `DesignCanvas.dc.html` — referenced resource
- `DesignCanvasJump.dc.html` — referenced resource
- `DesignCanvasLight.dc.html` — referenced resource
- `DesignCanvasPlay.dc.html` — referenced resource
- `DesignCanvasPublish.dc.html` — referenced resource
- `DesignCanvasSettings.dc.html` — referenced resource
- `DesignCanvasSizes.dc.html` — referenced resource
- `EditorEmbeds.dc.html` — referenced resource
- `LoadingStates.dc.html` — referenced resource
- `LoadingStatesLight.dc.html` — referenced resource
- `Main.dc.html` — referenced resource
- `MiniAgentSam.dc.html` — referenced resource
- `MiniAgentSamLight.dc.html` — referenced resource
- `MiniAgentSamPublish.dc.html` — referenced resource
- `MiniAgentSamSettings.dc.html` — referenced resource
- `Onboarding.dc.html` — referenced resource
- `SetupGoals.dc.html` — referenced resource
- `Shell.dc.html` — referenced resource
- `ShellCollapsed.dc.html` — referenced resource
- `ShellLight.dc.html` — referenced resource
- `ShellModelMenu.dc.html` — referenced resource
- `ShellThreadMenu.dc.html` — referenced resource
- `SideAssistant.dc.html` — referenced resource
- `SideAssistantCollapsed.dc.html` — referenced resource
- `SideAssistantLight.dc.html` — referenced resource
- `SideAssistantMobile.dc.html` — referenced resource
- `SideAssistantWorkspace.dc.html` — referenced resource
- `StoreToLibrary.dc.html` — referenced resource
- `StyleSpec.dc.html` — referenced resource
- `WelcomeHome.dc.html` — referenced resource
- `support.js`, `vendor/react*.js` — the runtime that renders the
  component in a browser; not part of the design.

## Viewing

Serve the folder (e.g. `python3 -m http.server`) and open `MsCanvas.dc.html`;
some browsers block the scripts over file://.
