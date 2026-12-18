# Desktop readiness · December 18

## Priority

Make navigation responsive and dependable before the next feature release. Preserve the desktop shell, work surfaces, and account ownership already in place.

## Evidence and findings

| Area | Evidence | Finding |
| --- | --- | --- |
| Navigation | 8.39 recording, route changes and blank panels | Several surfaces show empty or delayed content. Growth currently opens the embedded Commerce CMS, and the direct Subscribers URL was a packaged Commerce document. |
| Settings | 8.44 recording, settings and keys | The shared Settings page waits for a full snapshot across unrelated services. Custom views can remount when the snapshot arrives. |
| Credentials | User reported macOS password prompts on opening Keys | Device provider checks and discovery run on mount and window focus. The native vault already caches its read. The precise source and number of OS prompts still need validation on the signed desktop build. |
| Intelligence | 8.46 recording and Health/Security reference images | Reference images show a consistent header, tabs, metrics, charts, evidence tables and explicit unknown states. They are design references with illustrative data. |
| Desktop | 8.50 recording | A settings navigation can remain on a loading screen. The recording alone cannot identify the network or rendering bottleneck. |

## Today

1. **P0 — Measure navigation.** Instrument click to first shell paint, first useful content, and data-ready time. Record cold and warm p50/p95 for Home, Work, Projects, Settings, Keys, Analytics and Subscribers. Capture request counts, failures and long tasks. Compare the same hardware and network conditions. Proposed targets are 100 ms navigation feedback, 500 ms warm useful content and 2 s cold useful content. Validate targets against measurements.
2. **P0 — Remove avoidable waits.** Keep custom settings pages mounted independently of the global snapshot. Start independent requests together and share in-flight snapshots. Add per-service timeouts and partial failure states for the remaining settings pages. Audit each route for redundant work, cancellation and stale responses.
3. **P0 — Protect credential access.** Require an explicit device check before reading or reconciling device provider keys from the Keys page. Verify no new Keychain prompts on navigation, focus, or refresh of unrelated settings. Check signed and development builds separately. Retain secure session storage.
4. **P1 — Repair navigation.** Give the Studio Subscribers route a single owner and keep the embedded Commerce console available within its app. Verify direct URLs, sidebar selection, back/forward and legacy aliases. Audit Growth, Analytics and Settings destinations for matching labels and actual owners.
5. **P1 — Polish first-run screens.** Apply the Health/Security reference hierarchy to each route. Show useful empty states and setup actions with real data. Clearly label unverified data and errors. Cover light/dark themes, narrow windows and keyboard navigation.
6. **P1 — Subscribers.** Provide account-scoped audience metrics, daily record counts, search, status filters, pagination, CSV export, consent recording and unsubscribe. Apply the D1 migration before enabling the service. Connect public signup and confirmation delivery through the existing Forms and email systems before promoting a signup link. Keep consent evidence and suppression status intact.

## Acceptance

- Capture cold and warm timings and request traces on the packaged desktop. Compare before and after on the same machine.
- Navigate the listed routes repeatedly, including with an unavailable service. The shell should remain usable and each failure should offer a retry.
- Open Keys without interacting with device controls. Verify zero unexpected OS prompts. Then verify explicit check and sync behavior.
- Open Subscribers directly and from navigation. Verify account isolation, consent evidence, filtering, export, unsubscribe and empty/error states.
- Review the actual hosted route and deployed revision after migration and deployment. Record outstanding failures before release.

## Implementation and verification

The current branch splits settings and canvas loading, keeps custom settings views mounted without waiting for the global snapshot, shares concurrent settings snapshots, and starts theme discovery in parallel. The Keys device check and reconciliation now require explicit actions. The navigation change separates query parameters from route paths and makes Subscribers a Studio-owned route.

The Subscribers interface uses account-scoped D1 records. It supports manual recording of existing consent, filtering, export and unsubscribe. Public signup, confirmation delivery, suppression integration and import of existing audiences remain open. Apply migration 1484 before enabling the API in a deployed environment.

The desktop production web bundle built successfully. The main entry chunk fell from approximately 3.39 MB to 3.17 MB in the measured builds. This is a bundle-size observation and does not establish a native startup or navigation latency improvement.

Focused subscriber and route tests passed. The desktop auth smoke passed. A Chromium-rendered desktop bundle opened the subscriber and key routes and submitted the consent form with a mocked API. The available serverless Chromium cannot produce the DOM output required by the desktop smoke runner, which therefore failed in this environment. Run that smoke with full Chrome or Chromium. Type checking still reports 124 baseline errors, with no new errors in the normalized comparison against the unchanged checkout.

Native macOS Keychain behavior, real account data, cold and warm route latency, signed desktop packaging and hosted deployment remain unverified. The full Health and Security dashboard redesign and remaining first-run screens are planned work. Do not release until the native acceptance checks above have passed.
