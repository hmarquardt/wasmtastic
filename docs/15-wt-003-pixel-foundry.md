# WT-003 — Pixel Foundry

> **Status:** Public alpha (browser-native experiment, `/experiments/pixel-foundry/`)  
> **Positioning:** *Author a reusable image recipe once. Process hundreds of photographs locally with Photon/Rust WASM and native browser canvas, then export optimized batches with originals preserved.*  
> **Creative direction:** **Analog darkroom meets industrial print studio** (warm photographic black `#1A1714`, cream contact-sheet paper `#F1E9DA`, oxide red `#A33B2A`, muted brass `#B08D57`; Playfair Display display, Archivo body, Space Mono instrument readouts). Independent identity from Direction C portal, Direction B1 AgentForge and Direction D Local Audit Desk.

## 1. Functional Scope Delivered

1. **Batch ingestion & contact sheet**
   - JPEG, PNG and WebP uploads via file picker or drag-and-drop; up to 300 images per batch.
   - Preflight parsing of dimensions, format, alpha flag, EXIF orientation and metadata kinds (EXIF/XMP/ICC/IPTC/COM/TEXT) before decoding.
   - Bounded safety limits: 40 MiB per file, 40 MP / 10,000 px per side, 120 MiB total batch input budget, 2 isolated batch workers.
   - Synthetic deterministic demo batch auto-loads 5 images: studio JPEG, gallery JPEG, RGBA transparency PNG, WebP, and a 640×420 JPEG with EXIF Orientation 6 (rotates to 420×640).
   - Contact-sheet cards show index, thumbnail, dimensions, format, size, alpha/EXIF flags, metadata kinds, per-item status, error text, and per-image download once processed.
2. **Reorderable recipe pipeline**
   - Versioned declarative JSON only (`wasmtastic.pixelfoundry-recipe/v0.1`); strict field/param validation rejects unknown keys, unsupported types, invalid ranges, non-hex colors, remote watermark URLs and oversized data URLs. No executable code is accepted.
   - Operations: EXIF orientation normalization, rotate/flip, crop (1:1, 4:5, 3:2, 16:9, free with anchor), resize (preserve aspect / max-only), fit/pad canvas (contain/cover + background color), uniform padding, brightness, contrast, saturation, sharpen, text watermark, image watermark (PNG/JPEG/WebP data URL), output format/compression (JPEG/PNG/WebP/original + quality + JPEG flatten background), metadata stripping.
   - Enable/disable toggle, reorder up/down, remove, add from all operation types; params edit live with warning panel and automatic preview refresh.
   - Example recipes: **E-commerce ready**, **Website performance**, **Social publishing**, **Privacy cleanup**.
3. **Preview comparison & instrumentation**
   - Side-by-side / Original / Output views rendered on canvas (CSP-safe, no inline styles or blob images).
   - Original vs output dimensions/format/quality, file size delta and percent change, preview latency breakdown (decode, native, Photon, encode), and engine counts per operation.
   - Warnings for destructive crop, non-aspect resize, cover crop, baked watermarks, sharpening, lossy compression, alpha flattened to JPEG, disabled metadata strip honesty, missing image watermark attachment, and post-encode metadata verification.
4. **Batch processing, cancellation & export**
   - Two isolated Web Workers process a bounded queue; per-item status updates, progress bar, elapsed time, images/sec, average stage timings and compression totals.
   - Cancel terminates active workers; completed outputs remain downloadable; retry after cancellation works.
   - Per-image Download links and batch ZIP (`processed/` + `originals/`) with collision-safe unique names (`photo.webp`, `photo-2.webp`; `originals/photo.jpg`, `originals/photo-2.jpg`). Originals in the ZIP are byte-identical to inputs.
5. **Saved recipes, import/export & replay**
   - Saved recipes persist in browser `localStorage`; export/import portable recipe JSON; invalid imports are rejected without replacing the active recipe.
   - Replay runs entirely locally with zero AI inference.
6. **Optional shared AI authoring (`@wasmtastic/ai-runtime`)**
   - BYOK OpenRouter drafting via the shared session credential store and provider with strict `json_schema` (`name: pixel_foundry_recipe`) and local `parseRecipe` validation.
   - Prompt is text-only: the user's description plus operation/parameter rules. Image bytes, thumbnails, filenames, metadata and image watermark data are never sent.
   - Draft is shown for review and requires explicit **Apply draft to studio**; applying loads the recipe only and never runs the batch. Manual recipes work without credentials.
   - Experimental and not live-verified against a real OpenRouter key in public alpha; zero paid inference calls were made during development/testing (Playwright route interception only).

## 2. Engine Mapping & Architecture

| Stage / operation | Engine | Notes |
| --- | --- | --- |
| Header/metadata parsing, EXIF orientation read, JPEG/PNG/WebP metadata scrub | Pure JS (`src/image-info.js`) | Runs preflight on ingestion and post-encode in worker |
| Decode (JPEG/PNG/WebP), encode (JPEG/PNG/WebP), EXIF orientation transform fallback, rotate/flip, crop, resize, contain/cover canvas, padding, text/image watermark compositing, JPEG flattening | Native browser (`createImageBitmap`, `OffscreenCanvas`, Canvas 2D) | High-quality smoothing; browser auto-applies EXIF orientation for `createImageBitmap`; fallback applies transform if raw dimensions are returned |
| Brightness, contrast, saturation, sharpen | **Photon** `@silvia-odwyer/photon@0.3.3` (Rust/WASM) | `adjust_brightness`, `adjust_contrast`, `saturate_hsl`/`desaturate_hsl`, `sharpen`; JS↔WASM RGBA copy included in measured time |
| ZIP assembly | Pure JS (`src/zip.js`) | Dependency-free stored ZIP with CRC32 |

- **Worker boundary:** `src/image-worker.js` is an ES module Worker loading self-hosted `/assets/lib/photon/photon_rs.js` + `photon_rs_bg.wasm` (no CDN). Batch uses up to 2 workers; preview uses a separate dedicated worker; benchmark uses an ephemeral worker. Worker has no network API usage in the pipeline.
- **CSP:** existing strict policy unchanged (`script-src 'self' 'wasm-unsafe-eval'`, `img-src 'self' data:`, `worker-src 'self'`, `connect-src 'self' https://openrouter.ai` + production analytics). Previews use canvas, thumbnails use data URLs, downloads use object URLs as anchor downloads.
- **Build:** `tools/build.mjs` vendors Photon (`139,647 B` JS glue + `1,880,773 B` WASM = 1.79 MiB) into `assets/lib/photon/`, writes `manifest.json`, and asserts the 25 MiB Workers per-asset limit. Pixel Foundry is copied into the deployable build; production build injects CFLab Analytics and removes `noindex`; preview remains `noindex` with zero analytics.
- **Demo assets:** generated deterministically by `tools/generate-pixel-foundry-demo.py` (synthetic only).

## 3. Dependency & License Audit

| Dependency | Version | License | Shipped to browser | Notice |
| --- | --- | --- | --- | --- |
| Photon | `@silvia-odwyer/photon@0.3.3` | Apache-2.0 | Self-hosted JS glue + WASM | `third_party/licenses/photon-LICENSE.txt`, built `assets/lib/photon/manifest.json` |
| Playfair Display | `@fontsource/playfair-display@5.3.1` | OFL-1.1 | Self-hosted WOFF2 subset (700) | `THIRD-PARTY-NOTICES.md` |
| Archivo / Space Mono | `@fontsource` 5.3.1 | OFL-1.1 | Self-hosted WOFF2 subsets | `THIRD-PARTY-NOTICES.md` |
| esbuild | 0.28.2 | MIT | Build-time only | `third_party/licenses/esbuild-LICENSE.txt` |

`npm audit` retains 3 high findings in dev-only tooling (wrangler transitive miniflare/ws), not shipped in the static runtime. No new paid services/accounts were added.

## 4. Measured Performance (local headless Chromium; honest, no fabricated baselines)

- **Payload / cold init:** Photon WASM 1,880,773 B + JS glue 139,647 B (1.79 MiB total, self-hosted). Worker cold init (fetch + compile + instantiate + warmup) measured ~13–17 ms locally after service/browser cache; first load varies with network/device.
- **Demo batch (5 images, E-commerce ready: EXIF normalize, 1200×1200 contain canvas, WebP q82, metadata strip):** ~146–311 ms total across runs (≈16–34 images/sec); avg decode ≈2.3–4.5 ms, native geometry ≈1.8–4.9 ms, encode ≈60–79 ms per image. Compression on demo batch: **110.2 KiB → 60.8 KiB (−44.8%)**. All outputs 1200×1200 WebP with no EXIF/XMP markers; ZIP with 5 processed + 5 originals ~176 KiB.
- **Preview (studio-product 1200×900 → 1200×1200 WebP q82):** ~61–73 ms total in isolated worker, output ~12.5 KiB vs 29.7 KiB input.
- **All-operations smoke (rotate/flip + crop + resize + pad + brightness/contrast/saturation/sharpen + text/image watermark + WebP):** preview ~45–51 ms, output 340×260 WebP ≈4.2 KiB; 6 native ops + 4 Photon WASM ops.
- **Native vs Photon comparison (1600×1067 gallery image, 3 iterations, median, includes JS↔WASM copy for Photon):**
  - Tone (`brightness(1.12) contrast(1.10) saturate(1.15)` equivalent): **Photon WASM ~78 ms vs native Canvas 2D filter ~16 ms**.
  - Resize to 800×534: **Photon Lanczos3 ~76 ms vs native `drawImage` high-quality ~6.8 ms**.
  - Honest conclusion: for this workload and machine, native browser canvas/filter is substantially faster than Photon; Photon is retained as a genuine Rust/WASM pixel-kernel path with documented costs, not assumed faster. Native filter is GPU/browser-dependent and not pixel-identical to Photon's CPU algorithms; latency varies by hardware, image size and cache warmth.
- **Memory:** `performance.memory` JS heap used ≈9.5 MiB after demo load in local Chromium (browser-exposed, approximate); WASM linear memory is not exposed. Batch input budget capped at 120 MiB; 40 MiB / 40 MP per image.

## 5. Validation

- `npm test` — **50 tests** pass, including 10 new Pixel Foundry tests (recipe schema/validation/rejection, defaults/cloning, warnings, collision naming, AI schema, JPEG/PNG/WebP header parsing, EXIF orientation, malformed rejection, metadata scrubbers, ZIP CRC/central directory) plus registry assertions for WT-003.
- `npm run security:check` passes (zero credential patterns, clean dist hygiene).
- `python3 tools/verify_preview.py --dist dist-preview` passes end-to-end in Chromium with preview CSP: demo batch (5 formats/flags), engine telemetry, EXIF orientation 6 → 420×640 preview, alpha→JPEG warning, operation add/edit/disable/remove/reorder, Photon engine reporting, recipe save/export/invalid-import rejection/import round-trip, batch 5/5 with ZIP inspection (WebP 1200×1200, no EXIF/XMP, originals byte-identical), all-operations + image watermark preview, malformed/oversized rejection, filename-collision ZIP names, cancellation + retry, drag/drop ingestion, native-vs-Photon benchmark, intercepted AI draft with strict schema/text-only prompt/no auto-apply/no auto-run, zero external image requests, WCAG AA contrast (116 nodes in dynamic state), heading hierarchy, 0px horizontal overflow across 320–1440 px, and ≥44px mobile targets.
- Elastic Banana `web_standard_check.py check-build --browser` passes **0 errors / 0 warnings** on `/`, `/experiments/agentforge/`, `/runtime/ai-config/`, `/experiments/local-audit-desk/`, `/experiments/pixel-foundry/`.
- Production verification (`tools/verify_production.py` + live checks) is run after the gated CI production deploy.

## 6. Known Limitations

- Single-threaded WASM (no SharedArrayBuffer/COI); 2 batch workers parallelize across images, not within one image. Large images are bounded by 40 MP / 40 MiB; the batch input budget is 120 MiB in memory and outputs are held for ZIP/per-image download until cleared.
- Browser canvas re-encoding does not preserve source metadata; output files are always metadata-free. The metadata operation documents explicit strip intent and emits honest warnings when `strip=false`.
- Text watermarks use system/Georgia serif font rasterization in the worker (not the UI Playfair font) and are baked into pixels; image watermarks are stored inline in recipe JSON (base64, max ~512 KiB), so recipes with image watermarks are larger and are not shared automatically.
- Sharpening is a fixed unsharp pass repeated 1–3 times based on amount, not a parameterized radius/amount kernel. Saturation uses Photon HSL saturate/desaturate which is not identical to CSS filter saturate.
- EXIF orientation handling relies on modern browser `createImageBitmap` auto-orientation with a fallback for swapped-dimension cases; uncommon orientation tags 2/4 on browsers that neither auto-orient nor swap dimensions could be missed (modern Chromium verified; fallback covers 5–8).
- ZIP writer is stored (uncompressed) ZIP32; batches beyond 4 GiB or 65,535 entries are rejected rather than using ZIP64. JPEG/WebP outputs are already compressed; PNG originals stored without deflate may make ZIPs larger than deflated archives.
- Preview comparison draws scaled canvases (max 1600 px preview edge) and is not a pixel-peeping 1:1 loupe; output stats come from the actual encoded bytes.
- AI recipe drafting is experimental and not live-verified with a real OpenRouter key in public alpha; zero paid calls were made. It does not send images and cannot use `watermarkImage` or arbitrary code; provider responses that fail local validation are rejected.
- `performance.memory` exists only in Chromium; other browsers show memory as unavailable. WASM linear memory and GPU memory are not reported.
- Preview/production metadata still follows the global `noindex`/production build transforms; live production verification requires the gated CI deploy and is not performed locally.
