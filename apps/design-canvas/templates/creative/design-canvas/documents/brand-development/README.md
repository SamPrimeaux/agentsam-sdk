# Brand Development document templates

This pack adds nine editable `TextDocument` templates to the existing `studio_templates` catalog. The templates share the Design Canvas Document Editor and retain their document identity, sequence, dependencies, required inputs, outputs, evidence policy and approval requirement in the catalog's `specs_json.document_profile`.

## Sequence

1. Vision Statement
2. Mission Statement
3. Brand Strategy
4. Brand Positioning
5. Brand Story
6. Brand Messaging & Verbal Identity
7. Creative Direction
8. Marketing Plan
9. Brand Guidelines & Style Guide

The dependency metadata is deliberate: strategy builds on vision and mission; positioning builds on strategy; story and messaging build on the organizational and strategic foundations; creative direction builds on strategy and positioning; marketing builds on strategy, positioning and messaging; guidelines build on creative direction and approved brand assets/tokens.

Templates are scaffolds, not pre-approved brand facts. The document profile instructs AgentSam to preserve evidence, distinguish assumptions and avoid inventing market claims, proof points, logo specifications or color/type tokens.

For this release, each template is a standalone prebuilt document. Sequence relationships in `document_profile.dependencies` are informational only: they do not create live links, block opening/editing, or trigger upstream document retrieval. Automatic brand-context hydration, connected-source retrieval and upstream document linking are explicitly deferred until the templates have been tested in the application and approved.

## Release order

1. Upload the nine `document.json` files to the `theme-store` R2 bucket using the keys recorded in migration `1429_brand_development_document_templates.sql`.
2. Verify each object hash against `payload_sha256`.
3. Apply migration `1429_brand_development_document_templates.sql` after earlier pending migrations have been reconciled.
4. Apply the `studio_templates` storage-authority migration. Each Brand Development row carries its own R2 bucket, object key, Cloudflare account, access mode, and canonical Cloudflare plugin installation reference. The catalog reads the payload through that row and verifies its digest; it does not use `PLATFORM_TEMPLATE_PAYLOADS`, `r2_buckets`, or `r2_storage_routes` at runtime.
5. Open Design Canvas → Templates → Docs → Brand Development and create a copy of each document.

Created documents continue through the existing `/api/work/canvases` persistence path. This pack does not create a second document table or workflow engine.

The nine versioned cover.svg assets use the same R2 authority as the corresponding document. Upload and verify the cover objects before applying migration 1455. Account-owned copies and revisions continue through the shared catalog CRUD routes.
