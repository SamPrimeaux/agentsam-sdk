# HomeSurface

Desktop Home with the co-worker (pet / agent) panel open, built from `SiteStatus`, `HomeComposer`, `ResumeList`, `QuickAccess`, `TemplateRail`, `CategoryRow` and `CoworkerPanel` inside `NavRail` (rail only, no docked panel, so Home uses the width).

- Content is sample data taken from the live app (site, recents, the four Quick access cards, templates, catalog categories). The real app feeds its own.
- Close the co-worker (X) and the composer moves into the main column. With it open there is one composer.
- The co-worker is the active pet / agent: `CoworkerPanel id="meaux" state="idle"`. The model chip text and the effort badge come from the model picker, not from this system.
- Every color is a token; the previews flip with the theme toggle.
