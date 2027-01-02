# WT-009 Media Foundry — Local Browser Media Workbench

> **Release:** Public alpha, 2027-01-02  
> **Route:** `/experiments/media-foundry/`  
> **Lane:** Practical automation  
> **Identity:** Analog broadcast engineering meets a professional film-editing bench (graphite control room, warm gray desk, cream labels, signal blue, oxide orange, SMPTE-style bars, timecode and waveform motifs).  
> **Standing authorization:** Production release via gated CI after validation; no new infrastructure, no paid inference calls, no sibling-repo changes.

## 1. Purpose and user outcomes

Media Foundry is a browser-native, local-first video/audio workbench. It exists because preparing recordings for downstream work — sharing, training, transcription or offline AI knowledge extraction — is usually either uploaded to a cloud service or tied to desktop tools. Media Foundry demonstrates that a substantial, deterministic media pipeline can run inside a browser tab with explicit boundaries, reusable declarative recipes and independently verified outputs.

Core user outcomes:

- Inspect local video/audio with honest measured/reported/estimated metadata.
- Prepare compressed playback files and audio sidecars with reorderable recipes.
- Run batch jobs with progress, cancellation, retry and clear per-file errors.
- Produce timestamped segments, a labelled contact sheet and a machine-readable manifest for offline knowledge pipelines.
- Preserve originals; download individual outputs or a ZIP with manifests (and optionally originals).
- Draft recipes with optional BYOK AI, reviewed against strict local validation and never auto-executed.
- Combine 2–4 compatible clips into a single review reel.

### Mandatory preset: “Prepare for AI Knowledge Extraction”

The default recipe inspects the source and produces:

1. A compact MP4 (H.264/libx264 + AAC), capped at 640×360, 15 fps, CRF 32, 64 kbps AAC.
2. An extracted normalized MP3 sidecar (LAME, 64 kbps, loudnorm target −16 LUFS).
3. Bounded MP4 segments at 5-second forced-keyframe boundaries (stream copy, no second re-encode; 3 parts for the 12 s demo).
4. A timestamped PNG contact sheet every 3 seconds (4 frames at 0/3/6/9 s, labelled with source-relative timecodes).
5. A JSON manifest (`wasmtastic.mediafoundry-manifest/v0.1`) preserving source and trimmed-output times, hashes, recipe settings, verification checks and telemetry.

The preset was inspired by the idea of preparing recordings for knowledge extraction pipelines (KnowRelay-style), but it sends **no media to any AI service or sibling repository** and changes no sibling repository. It produces local files for the user to inspect and use as they choose.

## 2. Engine decision and audit

### Candidates compared

| Candidate | Payload / license | Decision |
| --- | --- | --- |
| **FFmpeg.wasm `@ffmpeg/core@0.13.0` single-thread** | 34,716,119 B raw WASM (>25 MiB asset limit), shipped as a 12,153,409 B gzip archive + 114,239 B ESM loader. Package metadata license **GPL-2.0-or-later**. Core compiled with `--enable-gpl` and GPL codecs; `--disable-network`. | **Chosen** for broad verified codec/container/trim/audio/segment/filter support in one deterministic local engine. Compression + runtime hash verification solves the per-asset size limit without COOP/COEP. |
| `@ffmpeg/core-mt` (threaded) | Requires COOP/COEP and SharedArrayBuffer; larger package. | Rejected for first release — avoids forcing route-wide cross-origin isolation; single-thread is slower but broadly compatible. |
| Native browser APIs | 0 extra bytes for preview; codec/muxer coverage varies. | Used where simpler and appropriate: local preview, timeline, basic metadata, optional Web Audio waveform, Canvas contact-sheet composition. Not used as the sole transcode engine. |
| Server/cloud FFmpeg | Remote compute; would upload media. | Excluded — violates local-first media boundary and requires infrastructure. |

### Exact build and license findings

- Package: `@ffmpeg/core@0.13.0` (devDependency pinned in `package.json`; core code is vendored into the build output, not fetched from a CDN).
- Declared package license metadata: **GPL-2.0-or-later**. The package `LICENSE` file contains an MIT wrapper notice; that does **not** change the GPL license of the compiled core. The MIT license of `@ffmpeg/ffmpeg`/`@ffmpeg/util` wrapper utilities also does not apply to the core.
- Built FFmpeg: **9.0.2**, Emscripten **6.0.10**.
- Build configuration includes: `--target-os=none --arch=wasm32 --enable-cross-compile --disable-stripping --disable-programs --disable-doc --disable-debug --disable-runtime-cpudetect --disable-autodetect --pkg-config-flags=--static --disable-network --enable-gpl --enable-libx264 --enable-libvpx --enable-libmp3lame --enable-libtheora --enable-libvorbis --enable-libopus --enable-zlib --enable-libwebp --enable-libfreetype --enable-libfribidi --enable-libharfbuzz --enable-libass --enable-libzimg --enable-libdav1d`.
- Verified available encoders/filters/muxers include libx264/libx264rgb, libvpx (VP8), libvpx-vp9, libwebp, gif, png, mjpeg, aac, libmp3lame, libopus, libvorbis, libtheora, flac, PCM WAV; scale, fps, loudnorm, tile, drawtext, concat, setpts, volume, atrim, aresample, pad, crop, format, transpose, trim, overlay; mp4, webm, matroska, mp3, wav, ogg, gif, image2, mpegts.
- Release first-verified combinations: **MP4** = H.264/libx264 + AAC; **WebM** = VP8/libvpx + Opus; **MP3** = libmp3lame; **WAV** = pcm_s16le (48 kHz after loudness normalization); **OGG** = libopus. Input families exposed: MP4/M4V/MOV, WebM/MKV, MP3, WAV, OGG/Opus, FLAC. Other codecs are not advertised.
- **Pinned payload hashes** (verified in `tools/build.mjs` and at runtime in the worker):
  - gzip archive SHA-256 `cfac00d085033cc80fce402c118dcad40f4b01bff97b5d559594447558e1b873` (12,153,409 B)
  - decoded WASM SHA-256 `835a6df221f059011db44c2d3a77bdfc3028518e505e9deb05c380ccc6fd5996` (34,716,119 B)
  - `ffmpeg-core.js` SHA-256 `3768cf6956aed622263e073851e8fbda70fc18edf6b4daa66d04ae55ed262b5f` (114,239 B)
- License texts are preserved in `third_party/licenses/` (FFmpeg package license file, GPLv2, LGPLv2.1, x264, libvpx, LAME, Opus, libwebp, dav1d). Obligations and redistributor notes are recorded in `THIRD-PARTY-NOTICES.md`; source availability for the pinned GPL core is stated there and in the runtime manifest.
- **`@ffmpeg/core@0.13.0` ESM quirk:** the ESM core ignores `Module.wasmBinary` and fetches its sibling `ffmpeg-core.wasm` path. The custom worker therefore intercepts only that runtime path and serves the already SHA-256-verified decompressed bytes from memory with `Content-Type: application/wasm`; no 34 MB decompressed asset is stored or transferred over the network.

## 3. Architecture and security boundary

Files:

- `experiments/media-foundry/index.html`, `styles.css`, `app.js` — UI, preview/timeline/waveform, recipe editor, batch runner, results, AI drafting, combine, benchmark, onboarding.
- `src/recipe.js` — recipe schema, validation, presets, safe command compiler, PNG check, timecode helpers.
- `src/media-info.js` — FFprobe normalization and plain-language labels.
- `src/worker.js` — isolated module worker that verifies the gzip/decoded hashes, decompresses via `DecompressionStream('gzip')`, instantiates the core and runs fixed plan commands in MEMFS.
- `src/engine-client.js` — main-thread request correlation, progress, timeouts, cancellation by worker termination and restart.
- `src/zip.js` — dependency-free STORE ZIP writer.
- `src/contracts.js` — typed capability contracts for future Flow Foundry composition.
- `demo/` — original synthetic test footage/tones + `ground_truth.json`.

Security / privacy boundaries:

- Lazy loading: the FFmpeg core is fetched only on the first inspect/process/benchmark action. The worker validates the archive URL, origin, path, size and hashes. The manifest and payload are same-origin only.
- Worker isolation: the module worker disables `WebSocket` and `EventSource`; its fetch shim blocks external origins and any path outside `/assets/lib/media-foundry/`; only the gzip archive and the verified in-memory core path are allowed.
- CSP: `default-src 'none'`; adds `media-src 'self' blob: data:` for local preview playback. No `unsafe-eval`, no `unsafe-inline`, no external scripts. COEP remains scoped to Constraint Engine; Media Foundry does not use SharedArrayBuffer or threaded WASM.
- Recipe safety: recipes are closed JSON data (schema `wasmtastic.mediafoundry-recipe/v0.1`). Unknown fields, unknown operations, raw FFmpeg args, execution code, out-of-range numbers and incompatible operation combinations are rejected before any command runs. Commands are built only from fixed templates and validated parameters; no shell strings.
- Media privacy: no media bytes or filenames are uploaded; processing, verification and ZIP generation are local. Optional AI drafting sends only typed request text and (when explicitly checked) the current recipe JSON (operation names/numbers); media bytes, filenames and media metadata are never sent. AI candidates require strict local validation and explicit Apply and never auto-run.
- Limits: 6 files per batch, 100 MiB per file, 180 MiB total batch bytes, 600 s max duration, 12 operations, 12 segments, 12 contact-sheet frames, 4 combine clips, 90 s per command, 24 KiB recipe limit, 320 MiB ZIP estimate guard.

## 4. Recipe model and backpressure/error handling

- Operations are declarative and reorderable: `trim`, `resize`, `fps`, `format`, `removeAudio`, `extractAudio`, `normalizeAudio`, `thumbnail`, `contactSheet`, `segments`. For repeated operation types, the **later enabled operation wins**. Output-affecting operations compile into one re-encoded pass; sidecar audio, segments, thumbnail and contact sheet are derived afterwards from the processed video. Contact-sheet labels and segment timing use source-relative timestamps (after trim); the manifest records both source and trimmed-output times.
- Re-encoding vs stream copy: trim/resize/fps/format/audio work re-encode (frame-accurate within a frame). Segment splitting forces keyframes at segment boundaries during the primary encode and splits via `-c copy`, so no frames are re-encoded twice and cuts are keyframe-boundary accurate.
- Verification is independent of the encoder exit code: each generated media output is read back and probed with FFprobe for container, stream presence, codec, dimensions, fps and duration; PNGs are checked by signature/IHDR dimensions and deterministic contact-sheet layout; segment duration totals are compared with the processed primary; ZIPs are structurally valid. Verification results and SHA-256 hashes are shown in the UI and stored in the manifest.
- Batch runner maintains per-file status (`ready`, `processing`, `done`, `error`, `cancelled`), progress updates, retry of failed/cancelled files, and cancellation by terminating the worker. Failed items remain isolated so other files can finish. One command runs at a time; a second process/combine call is ignored while busy. Malformed inputs, unsupported extensions, empty files, size limits, incompatible recipes/sources and probe failures produce explicit messages.
- Resource exhaustion / browser limits: exact WASM linear memory is not exposed by the core; the benchmark reports JS heap only where the browser exposes `performance.memory` and says explicitly that linear memory is unavailable. Large files remain in memory; the UI warns and caps intake/ZIP.

## 5. Synthetic demo fixtures and verification

Original synthetic fixtures generated locally (no third-party footage/music/voice/trademarks), pinned by SHA-256 in `experiments/media-foundry/demo/ground_truth.json`:

| File | Contents | Bytes |
| --- | --- | ---: |
| `broadcast-test-card.webm` | 12.008 s SMPTE-style bars/moving sweep/timecode slate, 440+660 Hz stereo tones; VP9/Opus 960×540 24 fps | 706,363 |
| `second-reel.webm` | 6.008 s synthetic color-block reel, 880 Hz mono tone; VP9/Opus 640×360 24 fps | 80,255 |
| `field-tone.wav` | 4.0 s 330 Hz mono reference tone; 44.1 kHz 16-bit PCM WAV | 352,878 |

Generation script: `tools/generate_media_foundry_fixtures.py` (lavfi sources only). Edge fixtures under `tests/fixtures/media-foundry/` cover non-media files and truncated WebM; browser verification exercises malformed files, unsupported extensions, oversize/batch limits, invalid recipes, AI interception and cancellation.

Measured in headless Chromium verification (local preview server; synthetic data; not universal speed claims):

- Engine initialization: ~166–233 ms total (fetch ~20–35 ms from local server + decompress ~76–101 ms + instantiate ~46–72 ms); **12,153,409 B gzip archive / 34,716,119 B decoded WASM**, hashes verified. Final verification run measured 176 ms init (fetch 20.7 ms, decompress 75.2 ms, instantiate 56.3 ms).
- “Prepare for AI Knowledge Extraction” on the 12.008 s demo (~3.8–4.5 s wall including 6 outputs): primary `output.mp4` ~350–358 KB vs 706,363 B source (~49% smaller; final run 355,255 B, 3,757 ms encode commands, throughput ~3.19× realtime), audio sidecar ~94–96 KB, 3 segments (~5.011 s / 5.0 s / 2.0 s), 4-frame contact sheet ~163 KB, verified independently.
- “Compact web video” variation on the same clip (~5.3–5.4 s): 960×540 @ 24 fps MP4 CRF 26, ~1.48 MB (+81,450 B thumbnail PNG) — sharper, larger and slower than the extraction recipe. Source was below the 1280×720 cap, so native dimensions were retained.
- Combine two video demo clips (~6.6 s): 18.000 s 960×540 MP4, ~1.285 MB, verified. Final run 1,285,404 B, sha256 `b78a8759…a64441c`.
- Audio-only exports (4 s synthetic tone, normalized 48 kHz): MP3 (LAME) ~81 KB, WAV 16-bit PCM ~384 KB (resampled from loudnorm’s 192 kHz), OGG/Opus ~87 KB. WebM VP8+Opus on the 6 s second reel ~142 KB.
- Native vs FFmpeg comparison benchmark (browser-dependent): native metadata ~17 ms vs FFmpeg probe ~5.1 ms (final run 17.2 ms vs 4.9 ms); native Canvas thumbnail ~19–24 ms vs FFmpeg frame+PNG ~55–58 ms (final run 19.2 ms vs 54.5 ms). The workloads differ (browser decoder/Canvas vs codec-independent container parsing/PNG encode) and are labelled as such; no claim that WASM is universally faster.
- Browser-side benchmark reports init phases, archive/decoded sizes, per-file wall/command/probe times, throughput, output sizes and successful/unsupported codec observations. Memory: exact WASM linear memory unavailable; JS heap reported when exposed.
- Network: processing, verification and ZIP generation make zero external requests; only optional explicit AI drafting calls the configured OpenRouter endpoint. Browser preview tests confirmed no external requests during demo, batch, combine, benchmark and ZIP flows.

## 6. Optional AI drafting

Uses `@wasmtastic/ai-runtime` (`<wt-ai-config>` + BYOK OpenRouter provider) and `@wasmtastic/workbench-kit` (`createCandidateReview`, exchange helpers). The prompt includes the closed operation/parameter schema and generic preset examples. Request sent is typed request text plus optional current recipe JSON (only enabled operations and params). Response must match strict schema `media_foundry_recipe_candidate`, then the candidate recipe is locally validated (schema, operation types, parameter ranges, cross-operation conflicts) before display. Invalid candidates show errors and cannot be applied. Applying only loads the recipe into the editor; the user still must press Process. No AI is invoked during processing, verification, replay, ZIP export or share. Untested/experimental status is displayed; verification intercepts OpenRouter and makes zero paid calls.

## 7. Flow Foundry capability contracts (future inclusion)

`experiments/media-foundry/src/contracts.js` declares two typed contracts without expanding the Flow Foundry editor/runtime in this release:

- `wt/media-foundry.inspect-media@1.0.0` — input `media-file-set`; output metadata object; limits max 1 file/100 MiB/600 s.
- `wt/media-foundry.process-media@1.0.0` — inputs `media-file-set` + validated recipe; outputs artifacts + manifest; limits 6 files/100 MiB each/180 MiB total/600 s/12 ops/12 segments/12 frames/90 s per command; deterministic, remote AI not required at runtime.

They are validated by unit tests and would require an explicit adapter plus Flow Foundry contract registration in a future release. Flow Foundry's flagship accounts-payable workflow itself remains Paper Signal → human approval → AgentForge → Local Audit Desk SQL → consolidated export (three labs); Pixel Foundry belongs to the Scan Prep template, and TerraScope to the Spatial template.

## 8. Portfolio refinements shipped with WT-009

- **A. Experiment choices near the top:** added a task-oriented quick-pick strip immediately after the homepage hero, linking directly to Media Foundry and five other common outcomes while preserving the editorial vision and catalog below.
- **B. Local model inference vs remote AI wording:** corrected statements implying no model inference ever runs locally. Documentation now distinguishes local offline ONNX inference (Paper Signal OCR/classifier) from optional paid remote AI drafting (OpenRouter) and states that no remote AI call occurs during execution/replay.
- **C. Flow Foundry flagship AP participation:** corrected descriptions of the flagship accounts-payable graph (three labs: Paper Signal, AgentForge, Local Audit Desk) and explicitly separated Pixel Foundry (Scan Prep) and TerraScope (spatial template) participation.
- **D. Registry/docs/catalog:** added WT-009 manifest/registry entry; homepage, `/guide/`, `/docs/`, `/reference/`, `/vision/`, README, backlog, sitemap (via registry), social card and tests updated to nine experiments.
- **E. Backlog:** marked shipped candidates and left unexplored candidates (PGlite, local embeddings, wllama, OpenCV.js, Pyodide, Rapier, BirdNET, CFD, Replicad/OpenCascade, v86, multi-thread FFmpeg, broader codecs) clearly separated.

## 9. Honest limits and failed/rejected alternatives

- Not a universal converter: only verified input families and output combinations are exposed; unsupported codecs/containers fail explicitly. Browser preview depends on browser codecs; FFmpeg processing may still work when preview cannot decode.
- No H.265/HEVC, AV1 output, GIF output, arbitrary filters or raw FFmpeg arguments. WebM VP8 encoding is slower than MP4/H.264 in WASM.
- Segment splitting is verified only for MP4 output. Combine requires 2–4 video clips with the same audio presence and re-encodes them to a common 24 fps canvas capped at 1280×720 (first clip's aspect fit).
- Single-thread WASM is slower than native FFmpeg, especially for long/high-resolution or WebM encodes. Long clips can be slow or memory-heavy; 600 s and 100 MiB/file caps are deliberate.
- Audio loudness normalization is single-pass loudnorm toward a target; it cannot restore clipped or damaged audio. “Prepare for AI Knowledge Extraction” produces files for external pipelines; it does not call or guarantee any AI extraction service.
- Synthetic demo size/timing results are not real-footage compression or performance guarantees. H.264/AAC MP4 verification in headless Chromium may rely on FFprobe + independent header parsers because some Chromium builds lack H.264 playback in automated environments.
- AI drafting is experimental and not live-verified with a paid provider request in the public alpha; verification intercepts OpenRouter and performs no paid inference.
- GPL core obligations: users/redistributors must assess GPL-2.0-or-later compliance for their use; the MIT wrapper license does not cover the core. No legal advice is provided.

## 10. Validation record

- `npm test` — 117 tests passing, including new `tests/media-foundry.test.mjs`: recipe schema/validation, preset compilation, operation semantics, limits/errors, metadata helpers, PNG/ZIP checks, fixture hashes, capability contracts, worker/CSP/build-hash wiring, edge fixtures.
- `npm run security:check`.
- Preview and production builds; browser `tools/verify_preview.py` with fresh-context Media Foundry walkthrough (Try it now + variation), portal/guide/docs checks, malformed/oversize/unsupported inputs, invalid recipe rejection, AI interception (valid + invalid candidate, leak checks, explicit Apply, no auto-run), cancellation/recovery, combine, benchmark, ZIP content/CRC validation, independent output inspection, contrast/overflow/heading checks and production metadata/sitemap checks.
- WPS `web_standard_check.py check-build --browser` across `/`, docs pages and all nine experiment routes: **0 errors / 0 warnings** (after fixing homepage meta length and op-card checkbox label targets to 44 px).
- No paid inference calls; no sibling repository edits; no new infrastructure; analytics remains CFLab production-only with preview zero analytics.

## 11. Unpublished case-study outline — Flow Foundry as evidence

**Working title:** *From separate browser tools to an inspectable workflow: what Flow Foundry demonstrates about AI-authored, deterministic software.*

1. **Question:** Can AI help design an automation once and deterministic software execute it repeatedly, without inference calls at runtime?
2. **Artifacts:** nine browser-native labs with federated visual identities; declarative recipes/workflows; local engines in isolated workers (DuckDB, Z3, Photon, ONNX, FFmpeg, custom WASM); synthetic ground truth and independent verification.
3. **The Flow Foundry test:** typed capability contracts, bounded acyclic graphs, human approval gates, artifact integrity digests, replay signatures and receipts separating same-origin asset downloads from zero workflow data egress.
4. **Flagship accounts-payable graph:** Paper Signal extraction → approval pause → AgentForge exact-cent reconciliation → Local Audit Desk read-only SQL → consolidated export; honestly distinguishing other templates (Scan Prep uses Pixel Foundry; Spatial uses TerraScope).
5. **Media Foundry as the next proof point:** a local media pipeline with a mandatory knowledge-extraction preset, declarative recipe compaction, independent output verification, GPL core audit and zero-egress media processing — demonstrating both the pattern and its costs (large engine payload, slower single-thread WASM, browser memory limits).
6. **What the evidence does and does not show:** synthetic reliability, local egress transparency, UX onboarding and honest performance measurements; it does not prove real-world business accuracy, universal speedups or legal/compliance fitness.
7. **Limitations and open questions:** experimental optional AI drafting not live-verified, decomposition into future Flow Foundry capability nodes, browser cross-engine parity, and where native/edge runtimes remain preferable.
8. **Takeaway:** the durable value is not WebAssembly by itself; it is the combination of inspectable declarative plans, local execution boundaries and receipts that make AI-assisted authoring accountable.
