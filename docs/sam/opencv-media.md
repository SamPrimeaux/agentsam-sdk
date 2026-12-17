# SAM media intelligence

SAM media intelligence is a shared, model-neutral set of operations over the existing AgentSam Media Library. It does not create a second media database, storage service, agent, or provider registry. Deterministic engines prepare evidence; the exact selected model interprets it only when that model's provider inventory declares the required modality.

## Optional local engines

### OpenCV video processing

```bash
python3 -m venv python/.venv
python/.venv/bin/python -m pip install -e './python[opencv]'
python/.venv/bin/python -c 'import cv2; print(cv2.__version__)'
```

The Node SAM host looks for `AGENTSAM_OPENCV_PYTHON`, the SDK's `python/.venv`, and then a compatible `python3`. It never installs Python packages during a tool call.

### Tesseract OCR

Install the Tesseract executable separately:

```bash
# macOS
brew install tesseract

# Debian / Ubuntu
sudo apt-get install tesseract-ocr
```

If Tesseract is not on PATH, set `AGENTSAM_TESSERACT_BIN` to its executable. The host probes the executable at startup; without it, deterministic OCR operations are not advertised. Language data must be installed separately (English `eng` is the default). The OCR engine runs locally and does not send image bytes to a provider.

## Registered SAM operations

| Operation | Requirement | Result |
|---|---|---|
| `media.image.ocr` | Tesseract | Text, line/word boxes, confidence and a source-linked OCR JSON derivative |
| `media.image.analyze` | Exact selected model with `vision` or `image_input` | Model interpretation plus optional OCR, saved as a source-linked analysis derivative |
| `media.video.inspect` | OpenCV | Dimensions, nominal FPS, reported frames, timecoded samples and visual-change scores |
| `media.video.sample_frames` | OpenCV | Up to 12 JPEG frame derivatives with frame index, timecode, hash and source lineage |
| `media.video.analyze` | OpenCV plus Tesseract and/or selected vision model | Change-aware frames, OCR, optional semantic descriptions and a persistent JSON analysis report |
| `media.audio.transcribe` | Exact selected model with `audio_input`; currently OpenAI Responses or Gemini GenerateContent adapters | Transcript, optional provider-supplied segments, model identity, usage/cost and a persistent transcript derivative |

All operations resolve the source through the authenticated host's account, actor and installation identity. Tool input accepts an asset ID, not an arbitrary filesystem path. The source hash is verified before processing. Derivatives are written through the existing local or configured object media store with source lineage and `retain_original` preservation.

Vision and transcription calls use the exact selected provider/model. AgentSam checks the model's declared runtime capability and fails closed when the selected model cannot accept that modality. There is no Muse-specific path, hidden fallback, or provider substitution. Image payloads are translated to each supported provider's native request shape only after model capability validation.

## Video analysis behavior

`media.video.analyze` extracts at most 12 frames using change-aware sampling by default. The sampler scans a bounded set of low-resolution candidate frames, retains strong visual-change peaks with temporal spread, and fills remaining slots with uniform coverage. Set `samplingStrategy: "uniform"` when evenly spaced frames are preferred.

The decoder's presentation timestamp is used when it is available and monotonic. Otherwise the operation falls back to nominal-FPS estimates and marks `timestamp_estimated: true`. It never labels an estimated time as exact. Up to four representative frames are sent to the selected vision model per analysis; every sampled frame can still receive deterministic OCR when Tesseract is installed.

Each video analysis report includes:
- source asset ID and SHA-256;
- video metadata and sampling strategy;
- frame derivative IDs, hashes, frame indexes and timestamps;
- OCR text, bounding boxes and confidence where available;
- selected model/provider and its frame descriptions where available;
- engine names, limitations and creation time.

The JSON report is itself a derivative of the original video. Frame and report writes require host authorization. A model-assisted analysis also declares billable provider spend and passes through the host's approval boundary.

## Audio transcription behavior

`media.audio.transcribe` reads an owned audio asset (up to 25 MiB), invokes the exact selected audio-capable model and stores a source-linked transcript sidecar. The current provider adapter supports audio input through Gemini GenerateContent when the discovered model explicitly declares `audio_input: true`. OpenAI Responses and other providers are not advertised as transcription-capable until a dedicated, tested audio adapter is installed. Provider-generated segment timing is preserved; plain model text is marked `untimed` rather than inventing timecodes.

## Provider-neutral image input

The SDK's canonical message shape is:

```js
{
  role: 'user',
  content: 'Describe this screen.',
  images: [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,...' }]
}
```

The selected model record must declare `vision: true` or `image_input: true`. The shared adapters translate to OpenAI Responses `input_image`, Anthropic base64 image blocks, Gemini `inline_data`, OpenAI-compatible `image_url` blocks, or Ollama's base64 `images` field. Images are validated (PNG/JPEG/WebP, max 5 MiB each, max four per message batch). Unsupported model inputs fail instead of being dropped.

This path is wired into the desktop local-provider bridge and Local Studio chat route. It does not mean every arbitrary video upload is automatically analyzed: a video must first be imported into the authorized Media Library, then analyzed through the SAM operation.

## Resource limits and interpretation boundaries

- Video source limit: 50 MiB; maximum 12 sampled frames; JPEG width up to 960 px; two concurrent jobs; 45-second processing timeout.
- Image OCR limit: 10 MiB per image; audio transcription limit: 25 MiB per asset.
- Image chat payload limit: 20 images, 5 MiB each, 24 MiB total. The numbers live in `MEDIA_LIMITS` (`@inneranimalmedia/agentsam-assets-core`).
- OpenCV visual-change scores are numeric evidence, not scene labels, object tracking, optical flow, or proof of user interaction.
- OCR is engine output and may misread text. Vision model descriptions are model interpretations, not verified facts. UI action sequences require evidence across multiple frames and should distinguish observed states from inferred transitions.
- Variable-frame-rate video may not expose reliable decoder timestamps. Estimated values remain explicitly marked.
- Provider calls may incur cost. They are recorded in analysis receipts and routed through the normal SAM approval boundary.

## Tests

```bash
python/.venv/bin/python -m unittest discover -s python/tests -p test_opencv_media.py -v
node --test test/integration/sam-opencv-media.test.mjs test/integration/sam-media-intelligence.test.mjs test/integration/multimodal-input.test.mjs
```
