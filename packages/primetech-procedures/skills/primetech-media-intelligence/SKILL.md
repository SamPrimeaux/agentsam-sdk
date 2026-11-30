---
name: PrimeTech · Media intelligence and recording analysis
description: Analyze owned screenshots, recordings and audio with deterministic OCR, change-aware frame sampling and explicitly selected multimodal models.
---

## Trigger conditions

Use when asked to inspect screenshots, screen recordings, product demos, UI walkthroughs, video clips, voice recordings, audio or media evidence. Use for extracting what appeared, what changed, visible text, sequence of states and reproducible observations.

## Inputs

Identify the original media asset ID, media kind, desired question, relevant time window, language if known, and whether the task needs OCR only, visual interpretation, transcription or a combined report. For UI recordings, clarify the application or workflow only when the recording itself does not establish it.

## Prerequisites

1. Confirm the media is imported into the authenticated AgentSam Media Library and the current user has access.
2. Preserve the original source and record its asset ID and SHA-256.
3. Discover the exact selected model and its runtime modalities. Use a model with vision or image_input for visual interpretation and audio_input for transcription.
4. Never assume Muse, OpenAI, Gemini, or any other provider is available. Do not switch models silently. If the selected model lacks the required modality, use available deterministic OCR/metadata or ask for an explicit model selection.
5. Confirm any billable model operation through the host's normal approval boundary.

## Workflow

1. Inspect the source asset and verify its type, size, duration, dimensions and hash.
2. For images, call media.image.ocr for deterministic text extraction when Tesseract is installed. Use media.image.analyze when a vision-capable model is explicitly selected; include OCR as corroborating evidence.
3. For video, call media.video.inspect for metadata or media.video.sample_frames for frame derivatives. Use media.video.analyze for change-aware timecoded sampling, optional OCR and selected-model frame descriptions.
4. For audio, call media.audio.transcribe only when the exact selected model supports audio input. Preserve provider-supplied timestamps; do not invent segment timing when the result is untimed.
5. Build a chronological observation sequence. Link every observation to its source frame, frame index and timestamp. Distinguish direct observation, OCR output, numeric visual-change evidence and model interpretation.
6. For UI recordings, identify visible application regions, text, controls, selected tabs, dialogs, menus and state changes. Describe actions only when a sequence of frames supports them; otherwise label them as hypotheses.
7. If comparing a before/after render, use primetech.visuals.compare only when dimensions and capture state match. Pixel metrics and semantic review are separate evidence.
8. Save the source-linked analysis or transcript derivative. Keep the original immutable and make the resulting report discoverable with the source asset.

## Artifact contract

Return the source asset ID and hash, analysis derivative ID and hash, engine/model identity, frame indexes and timecodes, OCR text and confidence, visual descriptions, transcript and segment timing where available, limitations, and a concise chronological narrative. Use the versioned report schemas emitted by the SAM operations:
- agentsam.media.ocr.v1
- agentsam.media.image-analysis.v1
- agentsam.media.video-analysis.v1
- agentsam.media.transcript.v1

## Quality gates

- Do not describe a frame as proof of an action that it does not show.
- Do not treat OCR confidence as semantic correctness.
- Do not present estimated timestamps as exact; preserve the timestamp_estimated flag.
- Do not infer hidden application state, user identity or intent from filenames or appearance.
- A video analysis is incomplete if its source lineage or frame references are missing.
- Pixel difference is not semantic quality, accessibility or workflow correctness.
- Multi-model disagreement must be preserved as disagreement, not averaged into an invented fact.

## Persistence

Store reports and transcripts as derivatives of the original asset in the existing Media Library. Preserve source hash, model/provider identity, tool receipts, OCR and frame evidence. Never replace the source recording with extracted frames or an analysis report.

## Iteration

When the user requests more detail, increase sampling deliberately, inspect the relevant time window, or ask for an explicit second model review. Preserve prior reports as revisions and compare observations without overwriting the source. If two models disagree, record both outputs and their exact model identities.

## Handoff

Deliver a timestamped narrative, key observations, visible text, important state transitions, supporting frame links, transcript when relevant, confidence/limitations and persistent artifact references. For UI walkthroughs, organize findings by sequence rather than dumping an unstructured list of frames.

## Failure handling

If the source is inaccessible, the model lacks the required modality, Tesseract/OpenCV is unavailable, transcription fails, or an operation is denied, state exactly which stage is blocked. Continue only with supported deterministic evidence. Never silently omit media, substitute a model, fabricate timestamps or claim that a recording was analyzed when only metadata was inspected.
