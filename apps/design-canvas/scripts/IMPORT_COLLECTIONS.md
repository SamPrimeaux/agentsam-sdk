# Local source template collections

Use the existing artboard importer for a project ZIP containing `canvas.json`:

```sh
node apps/design-canvas/scripts/import-artboards.mjs /path/to/project.zip \
  --collection my-project-v1 --title 'My project' --dry-run
```

Remove `--dry-run` to register the collection, then run `npm run build --prefix apps/design-canvas` for the local standalone bundle. This does not deploy or upload anything.

The importer preserves all archive files unchanged under `public/sources/<collection>`, including original page structure, annotations, artboard positions, assets, runtimes and design tokens. It appends source references to the existing manifest, generates a checksum catalog, and regenerates bundled editable HTML. Reimporting the same bytes is a no-op; a changed archive needs a different collection id. Existing artifacts and browser drafts are not replaced.

For standalone HTML exports without `canvas.json`, dimensions come from each file's `$preview` metadata. If a supporting reference omits dimensions, `--project-metadata /path/to/canvas.json` supplies the matching original project's artboard dimensions. Such exports appear in their own collection; they do not acquire invented pages or annotations.

Open **Templates → Code & UI**, search the collection title, and open an individual reference. The reference library's **Collection** selector and page list navigate the set. HTML source and source-backed properties remain editable; saved drafts belong to this browser and can be exported through **Export changes**. These are editable HTML references, not a conversion into native slide or vector objects. Shared imported components retain their original source files.

The reference editor uses the native workspace's shared `--dcx-*` semantic palette, which inherits host theme tokens (`--background`, `--card`, `--foreground`, `--border`, `--primary`, etc.). Its controls, focus indicators and selection colors use aliases, not independent color literals. Imported design tokens remain inside their sandboxed source documents and do not become host theme defaults.
