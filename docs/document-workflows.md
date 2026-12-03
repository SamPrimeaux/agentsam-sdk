# Local PDF workflows

First document adapter: local, deterministic extraction. Install Poppler separately (pdfinfo, pdftotext, pdftoppm on PATH); optional Tesseract reuses the existing SAM OCR engine. No model provider, upload or index is required.

    agentsam document doctor
    agentsam document inspect report.pdf
    agentsam document extract report.pdf --output ./report-extracted --render
    agentsam document extract report.pdf --output ./report-part2 --start-page 201 --end-page 300

Extraction requires a new output directory, caps input at 128 MiB and a run at 200 pages, and never overwrites existing output. Original bytes, manifest, separate page units, optional previews, and page-grounded segment candidates are saved. PDF point coordinates are top-left; OCR coordinates are image pixels. The source SHA-256 and page/segment identities are repeatable. Low-text pages in auto mode request OCR when available; absent or ambiguous OCR is reported as needs_review. The CLI exits nonzero for partial/failed/review-needed runs.

SDK: import discoverPdfRuntime, inspectPdf and extractPdf from @inneranimalmedia/agentsam-sdk. These are local explicitly invoked functions, not remotely advertised SAM operations. The current implementation does not perform malware scanning, table reconstruction, embedded image extraction, persistent ingestion, source ACL resolution, vector writes, or Studio UI integration. The local manifest is agentsam.pdf.extraction.v1, not the legacy workspace-scoped ingestion schema. Manifest artifact references are relative to the output directory; a future authorized host must resolve and register them, validate scope/grounding, then call the canonical knowledge writer. Do not send them directly to a vector backend or treat the manifest as a verified production index receipt.

The old InnerAnimalMedia document contracts inform the manifest/segment design. The old writer has not been copied into the portable SDK. This first slice uses page-level segments; structure-aware chunking and cross-page relationships remain follow-up work.
