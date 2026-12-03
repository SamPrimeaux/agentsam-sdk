# Design project reads in the CLI, SDK and GUI

A **Work project** can organize multiple deliverables. A **canvas or scene ID**
identifies one saved deliverable. A **CAD project ID** identifies a revisioned
CAD model project. These IDs are not interchangeable.

| Saved source | Read path | What it returns |
| --- | --- | --- |
| Design Canvas: pages, docs, spreadsheets, slides, designs, design systems, whiteboards, and legacy code artifacts | `agentsam design list/get/history`; same `/api/work/canvases` API as the GUI | Canvas summary and its native saved document. Legacy artboard-only canvases remain readable. |
| SamSketch and IAMScene saved in SamSketch | `agentsam design list/get`; same `/api/work/samsketch/scenes` API as the GUI | Current saved scene document, not separately stored model assets or edit history. |
| Local CAD | `agentsam cad project get <request.json>`; existing `design_project_get` / `cad.project.get` contracts | CAD project snapshot, revision and content hash. No Canvas fallback. |

```sh
agentsam login
agentsam design list --kind slides
agentsam design get canvas_aaaaaaaaaaaa --json
agentsam design history canvas_aaaaaaaaaaaa
agentsam design get canvas_aaaaaaaaaaaa --revision 1 --json
```

The SDK entry point is `@inneranimalmedia/agentsam-sdk/design-client`.
`createDesignClient()` provides `list({source, kind})`,
`get({id, revision, expectedContentHash})`, and `history(id)`.
Canvas revisions are read from existing saved history and verified bytes.
Historical reads require a Local Studio version that honors `?revision=`; the
client refuses a different revision, including when an older server returns
the latest document instead. No new database or ownership rules are introduced.
List covers the same latest (up to 200 per source), non-archived documents
visible through the existing private endpoints. A saved Work project reference,
when present, is preserved in the Canvas document; an unlinked canvas is valid.

This is read parity, not a universal authoring or import layer. A new editor
or file family should keep its existing storage and permissions and supply its
own native read capability. Do not infer conversion or edit support from a
document being readable. Workflow graphs still use `agentsam workflows`.
