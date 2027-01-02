# Third-Party Notices & Attributions

WASMtastic is licensed under the MIT + No Claude License (MITNC-1.0); see [`LICENSE`](LICENSE).
Third-party components remain under their own licenses and copyright notices. Nothing in the
WASMtastic license replaces or restricts those rights.

## Self-Hosted Font Files

The production and preview builds self-host selected WOFF2 files from these `@fontsource`
packages (packaging under the MIT License; font software under the SIL Open Font License 1.1):

- **Syne** — `@fontsource/syne` 5.3.1 (files: `syne-latin-700-normal.woff2`, `syne-latin-800-normal.woff2`)
  Copyright 2019 The Syne Project Authors (https://gitlab.com/bonjour-monde/fonderie/syne-typeface)
- **Archivo** — `@fontsource/archivo` 5.3.1 (files: `archivo-latin-400-normal.woff2`, `archivo-latin-500-normal.woff2`, `archivo-latin-600-normal.woff2`, `archivo-latin-700-normal.woff2`)
  Copyright 2020 The Archivo Project Authors (https://github.com/Omnibus-Type/Archivo)
- **Space Mono** — `@fontsource/space-mono` 5.3.1 (files: `space-mono-latin-400-normal.woff2`, `space-mono-latin-700-normal.woff2`)
  Copyright 2016 The Space Mono Project Authors (https://github.com/googlefonts/spacemono)
- **IBM Plex Sans** — `@fontsource/ibm-plex-sans` 5.3.1 (files: `ibm-plex-sans-latin-400-normal.woff2`, `ibm-plex-sans-latin-500-normal.woff2`, `ibm-plex-sans-latin-600-normal.woff2`)
  Copyright 2019 IBM Corp. All rights reserved.
- **Cormorant Garamond** — `@fontsource/cormorant-garamond` 5.3.1 (files: `cormorant-garamond-latin-600-normal.woff2`, `cormorant-garamond-latin-700-normal.woff2`, `cormorant-garamond-latin-600-italic.woff2`)
  Copyright 2015 The Cormorant Project Authors (https://github.com/CatharsisFonts/Cormorant)
- **Playfair Display** — `@fontsource/playfair-display` 5.3.1 (file: `playfair-display-latin-700-normal.woff2`)
  Copyright 2017 The Playfair Display Project Authors (https://github.com/clauseggers/Playfair-Display)
- **Barlow Condensed** — `@fontsource/barlow-condensed` 5.3.1 (files: `barlow-condensed-latin-600-normal.woff2`, `barlow-condensed-latin-700-normal.woff2`)
  Copyright 2017 The Barlow Project Authors (https://github.com/jpt/barlow)
- **Source Serif 4** — `@fontsource/source-serif-4` 5.3.2 (files: `source-serif-4-latin-400-normal.woff2`, `source-serif-4-latin-600-normal.woff2`, `source-serif-4-latin-700-normal.woff2`)
  Font software under SIL Open Font License 1.1; `@fontsource/source-serif-4` metadata attribution: Google Inc. (Source Serif project: https://github.com/adobe-fonts/source-serif)
- **Libre Franklin** — `@fontsource/libre-franklin` 5.3.1 (files: `libre-franklin-latin-400-normal.woff2`, `libre-franklin-latin-500-normal.woff2`, `libre-franklin-latin-600-normal.woff2`, `libre-franklin-latin-700-normal.woff2`)
  Copyright 2020 The Libre Franklin Project Authors (https://github.com/googlefonts/Libre-Franklin); SIL Open Font License 1.1


## Media Foundry (WT-009) Runtime Dependencies

Media Foundry self-hosts an FFmpeg.wasm core in the browser and ships **no cloud media service**. Full license texts are preserved in `third_party/licenses/`:

- **FFmpeg.wasm core** `@ffmpeg/core@0.13.0` (single-thread ESM build + WASM, compiled from FFmpeg 9.0.2 with Emscripten 6.0.10): package metadata license **GPL-2.0-or-later** (the repository's package `LICENSE` file contains an MIT wrapper notice; that wrapper license does **not** replace the license of the compiled core). The build enables `--enable-gpl` with `--enable-libx264`, `--enable-libvpx`, `--enable-libmp3lame`, `--enable-libtheora`, `--enable-libvorbis`, `--enable-libopus`, `--enable-zlib`, `--enable-libwebp`, `--enable-libfreetype`, `--enable-libfribidi`, `--enable-libharfbuzz`, `--enable-libass`, `--enable-libzimg`, `--enable-libdav1d`, and disables networking (`--disable-network`). It is derived from FFmpeg and FFmpeg.wasm open-source projects. The self-hosted archive `assets/lib/media-foundry/ffmpeg-core.wasm.gz` is 12,153,409 B (raw WASM 34,716,119 B, SHA-256 `835a6df221f059011db44c2d3a77bdfc3028518e505e9deb05c380ccc6fd5996`; gzip SHA-256 `cfac00d085033cc80fce402c118dcad40f4b01bff97b5d559594447558e1b873`) and the ESM loader `ffmpeg-core.js` is 114,239 B (SHA-256 `3768cf6956aed622263e073851e8fbda70fc18edf6b4daa66d04ae55ed262b5f`). Both are verified at build and the browser worker verifies the compressed archive and decoded WASM before use. Corresponding source for the pinned core is available from the `@ffmpeg/core` 0.13.0 npm package and the ffmpeg.wasm upstream repository (`https://github.com/ffmpegwasm/ffmpeg.wasm`); GPL/LGPL notices and the complete corresponding license texts for the compiled FFmpeg build are preserved in this repository. **Redistributors must evaluate GPL-2.0-or-later obligations for their own distribution; do not assume the MIT license of wrapper utilities applies to the core.**
  - **FFmpeg / FFmpeg.wasm licenses:** `third_party/licenses/ffmpeg-core-package-LICENSE.txt` (package license file as shipped), `third_party/licenses/ffmpeg-COPYING.GPLv2.txt`, `third_party/licenses/ffmpeg-COPYING.LGPLv2.1.txt`.
  - **libx264:** GPL-2.0-or-later — `third_party/licenses/x264-COPYING.txt`.
  - **libvpx:** BSD-3-Clause — `third_party/licenses/libvpx-LICENSE.txt`.
  - **LAME (libmp3lame):** LGPL-2.0 — `third_party/licenses/lame-COPYING.txt`.
  - **Opus (libopus):** BSD-3-Clause — `third_party/licenses/opus-COPYING.txt`.
  - **libwebp:** BSD-3-Clause — `third_party/licenses/libwebp-COPYING.txt`.
  - **dav1d (libdav1d):** BSD-2-Clause — `third_party/licenses/dav1d-COPYING.txt`.
  - Other codec/library components compiled into the upstream core (libtheora, libvorbis, zlib, libfreetype, libfribidi, libharfbuzz, libass, libzimg) retain their own licenses in the upstream FFmpeg.wasm build; consult the pinned `@ffmpeg/core@0.13.0` package and FFmpeg.wasm source for the exact build and source distribution.
- **Media Foundry application code** (`experiments/media-foundry/` pure recipe/media helpers, worker, UI) and **synthetic demo fixtures** (`experiments/media-foundry/demo/`, generated by `tools/generate_media_foundry_fixtures.py` using only FFmpeg lavfi test patterns and sine tones) are project source under MITNC-1.0. No third-party footage, music, voice or trademarks are included. Self-hosted fonts used here (Cormorant Garamond, IBM Plex Sans, Space Mono) are listed above under SIL Open Font License 1.1. Optional AI recipe drafting reuses `@wasmtastic/ai-runtime` and `@wasmtastic/workbench-kit` project code; no `@ffmpeg/ffmpeg` wrapper is bundled.

## TerraScope (WT-008) Runtime Dependencies

The TerraScope build vendors and self-hosts the following third-party runtime assets.
Full license texts are preserved in `third_party/licenses/`:

- **DuckDB Spatial extension v1.1.1 (`wasm_eh`)**: MIT license — `third_party/licenses/duckdb-spatial-LICENSE.txt`. Downloaded from the official DuckDB extension repository (`https://extensions.duckdb.org/v1.1.1/wasm_eh/spatial.duckdb_extension.wasm`), stored compressed as `vendor/duckdb-extensions/spatial.duckdb_extension.wasm.gz` (6,251,306 B), and self-hosted decoded as `assets/lib/terrascope/spatial.duckdb_extension.wasm` (22,808,679 B raw, below the 25 MiB Cloudflare Workers per-asset limit). Decoded SHA-256: `1d5f88e12cba094f1f75ec35aa75429fe0bf431f759b36358af0615b6836103d`; the browser re-verifies size and SHA-256 before `LOAD spatial` in the TerraScope sandboxed worker with `allowUnsignedExtensions: false`. The extension bundles the following third-party components, whose license texts are preserved alongside it:
  - **GEOS** — LGPL-2.1 (or later) — `third_party/licenses/geos-COPYING.txt`
  - **GDAL** — MIT — `third_party/licenses/gdal-LICENSE.txt`
  - **PROJ** — MIT — `third_party/licenses/proj-COPYING.txt`
  - **Expat** — MIT — `third_party/licenses/expat-COPYING.txt`
  - **OpenSSL** — Apache-2.0 — `third_party/licenses/openssl-LICENSE.txt`
- **DuckDB-Wasm** `@duckdb/duckdb-wasm@1.29.0` (DuckDB v1.1.1): MIT — `third_party/licenses/duckdb-wasm-LICENSE.txt`, with Apache Arrow/FlatBuffers/tslib/js-sha256 notices as documented under Local Audit Desk below. TerraScope reuses the build's existing self-hosted `assets/lib/duckdb/duckdb-eh.wasm.gz`, `duckdb-browser-eh.worker.js` and `duckdb-browser.mjs` through its own sandbox worker; it does **not** use the Local Audit Desk parquet/json extension allowlist or external network.
- **Engine evaluation:** alternatives audited before selection were GEOS-WASM 4.2.0 (LGPL-3.0-or-later, ~1.95 MB WASM + 2.4 MB JS, geometry operations only, no SQL or GDAL/Shapefile reader) and GDAL-WASM `gdal3.js@2.8.1` (LGPL-2.1-or-later, 27 MB WASM + 11 MB data, exceeding the 25 MiB per-asset limit). Neither is shipped.
- **TerraScope application code** (`experiments/terrascope/` pure geo/recipe modules, workers, spatial engine wrapper, UI, map renderer) and **synthetic fixtures** (`experiments/terrascope/demo/`, generated by `tools/generate-terrascope-fixtures.py` and `tools/generate-terrascope-shapefile-fixture.py`) are project source under MITNC-1.0. All regions, customers, orders, habitats, species, waterways and `.example` emails are fictional synthetic test data. Self-hosted fonts used here (Playfair Display, IBM Plex Sans, Space Mono) are listed above under SIL Open Font License 1.1. Optional AI recipe drafting reuses `@wasmtastic/ai-runtime` and `@wasmtastic/workbench-kit` project code.

## Flow Foundry (WT-007) Runtime Dependencies

Flow Foundry introduces **no new third-party runtime packages**. Its capability contracts carry reproducible SHA-256 digests over the reused artifacts (recorded in `experiments/flow-foundry/src/artifact-digests.generated.js`), and its narrow adapters reuse the existing self-hosted lab runtimes already documented above:

- **Paper Signal (WT-006):** PDF.js 4.10.38 (Apache-2.0 + standard font licenses), ONNX Runtime Web 1.22.0 (MIT), PP-OCRv5 mobile ONNX models (Apache-2.0), project classifier and Paper Signal pure extraction/recipe modules. Same-origin only; scanned inputs lazily initialize the models and verify SHA-256 before inference.
- **AgentForge (WT-001):** `reconcile_core.wasm` (895 B, MITNC-1.0 project code; SHA-256 verified against AgentForge capability registry), `engine.js`, `js-reconcile-core.js`, CSV/report/vendor modules.
- **Local Audit Desk (WT-002):** DuckDB-Wasm 1.29.0 / DuckDB 1.1.1 (MIT), self-hosted compressed core WASM, browser worker bundle and pinned signed parquet/json extensions (plus Apache Arrow/FlatBuffers/tslib notices as documented above), run through the existing sandboxed Local Audit Desk worker.
- **Pixel Foundry (WT-003):** Photon 0.3.3 (Apache-2.0) JS/WASM filters and Pixel Foundry recipe/image worker modules.
- **Shared runtimes:** `@wasmtastic/workbench-kit` (worker supervisor, candidate review gate, JSON/file helpers) and `@wasmtastic/ai-runtime` (BYOK OpenRouter provider + `<wt-ai-config>`) are project source under MITNC-1.0. Fonts used by Flow Foundry (Barlow Condensed, IBM Plex Sans, Space Mono) are already listed above under SIL Open Font License 1.1.
- **Synthetic Flow Foundry fixtures** (`experiments/flow-foundry/demo/`) and the generator `tools/generate-flow-foundry-fixtures.py` are project source under MITNC-1.0. All vendors, `.example` emails, invoice/PO numbers and ground-truth values are fictional test data.

## Paper Signal (WT-006) Runtime Dependencies

The Paper Signal build vendors and self-hosts the following third-party runtime assets.
Full license texts are preserved in `third_party/licenses/` and model provenance in
`experiments/papersignal/models/MODEL_PROVENANCE.md`:

- **ONNX Runtime Web** `onnxruntime-web@1.22.0`: MIT, Copyright (c) Microsoft Corporation — `third_party/licenses/onnxruntime-web-LICENSE.txt`. Self-hosted as `assets/lib/ort/ort.webgpu.min.mjs` (357 KB), `assets/lib/ort/ort-wasm-simd-threaded.jsep.mjs` (~45 KB) and `assets/lib/ort/ort-wasm-simd-threaded.jsep.wasm` (21,872,216 B, under the 25 MiB Cloudflare Workers per-asset limit). The library uses WebGPU when an adapter is available and falls back to single-threaded WASM (`numThreads=1`; no COOP/COEP required). Transitive dependencies bundled inside the upstream ONNX Runtime distributions: **onnxruntime-common** 1.22.0 (MIT), **flatbuffers** (Apache-2.0 — `third_party/licenses/flatbuffers-LICENSE.txt`), **protobufjs** (BSD-3-Clause — `third_party/licenses/protobufjs-LICENSE.txt`), **long** (Apache-2.0 — `third_party/licenses/long-LICENSE.txt`), **platform** (MIT — `third_party/licenses/platform-LICENSE.txt`) and **guid-typescript** (ISC). No CDN or remote runtime is used.
- **PDF.js** `pdfjs-dist@4.10.38`: Apache-2.0, Copyright 2012 Mozilla Foundation — `third_party/licenses/pdfjs-LICENSE.txt`. Self-hosted as `assets/lib/pdfjs/pdf.min.mjs` (~344 KB), `assets/lib/pdfjs/pdf.worker.min.mjs` (~1.3 MB) and the `standard_fonts/` data directory (~780 KB; includes Foxit and Liberation font data under their own licenses in `assets/lib/pdfjs/standard_fonts/LICENSE_FOXIT` and `LICENSE_LIBERATION`). No CDN is used.
- **PP-OCRv5 mobile ONNX models (detection + English recognition):** Apache-2.0 — `third_party/licenses/ppocrv5-APACHE2.txt` and `experiments/papersignal/models/MODEL_LICENSE_APACHE2.txt`. Unmodified ONNX exports mirrored from `RapidAI/RapidOCR` / PaddleOCR PP-OCRv5 mobile via the public `m92/rapidocr-pp-ocrv5-mobile-onnx` mirror; upstream provenance and both SHA-256 checksums are documented in `experiments/papersignal/models/MODEL_PROVENANCE.md` and `MODEL_MANIFEST.json`. Runtime fetches are integrity-checked against the manifest SHA-256 values before ONNX sessions are created.
- **Paper Signal text classifier** (`text_classifier.onnx`, 2,456 B): project source under MITNC-1.0, trained on generated synthetic document text by `tools/train-papersignal-classifier.py`; metadata/feature schema in `text_classifier.meta.json`. The synthetic corpus and generator (`tools/generate-papersignal-corpus.py`) are project source under MITNC-1.0; all names, `.example` emails, 555 phone numbers, public 4111 test card numbers and tax IDs are fictional.
- **Paper Signal application code** (workers, extraction/validation, PDF/PNG flattening writer, UI) is project source under MITNC-1.0. Self-hosted fonts used here are listed above (`Source Serif 4`, `Libre Franklin`, `Space Mono`). Optional AI recipe drafting reuses `@wasmtastic/ai-runtime` and `@wasmtastic/workbench-kit` project code.

## Emergence Lab (WT-005) Runtime Dependencies

- **Emergence simulation core:** `experiments/emergence-lab/emergence_core.wasm` is project source code (same MITNC-1.0 license as WASMtastic), compiled from the included Rust source `experiments/emergence-lab/rust/src/lib.rs` with Rust 1.101.0 for `wasm32-unknown-unknown`. No third-party Rust crates are used; the compiled artifact is 46,410 bytes and its SHA-256 is recorded in the build manifest. The Rust toolchain is a build-time tool only and is not shipped (CI uses the committed wasm artifact).
- The browser worker, Canvas 2D renderer, charts and telemetry code are project source under MITNC-1.0. Self-hosted fonts used here are listed above; the optional AI drafting reuses `@wasmtastic/ai-runtime` and `@wasmtastic/workbench-kit` project code.

## Constraint Engine (WT-004) Runtime Dependencies

The Constraint Engine build vendors and self-hosts the following third-party runtime assets.
Full license texts are preserved in `third_party/licenses/`:

- **Z3** `z3-solver@5.5.0` (Z3 SMT solver compiled to WebAssembly with Emscripten pthreads): MIT, Copyright (c) Microsoft Corporation — `third_party/licenses/z3-LICENSE.txt`. Self-hosted as `assets/lib/z3/z3-built.js`, `assets/lib/z3/z3-api.js` (bundled from `z3-solver/build/browser.js` with esbuild) and `assets/lib/z3/z3-built.wasm.gz` (40,531,380 B raw WASM gzipped to 9,272,692 B to stay below the 25 MiB Cloudflare Workers per-asset limit; decompressed in the browser). No CDN is used. The pthread WASM build requires `SharedArrayBuffer`; COOP/COEP headers are enabled only on `/experiments/constraint-engine/` and its `/assets/lib/z3/` runtime assets. The gzipped WASM is fetched once by the solver worker and decompressed via `DecompressionStream('gzip')`.
- **async-mutex** `0.3.2`: MIT, Copyright (c) 2016 Christian Speckner — `third_party/licenses/async-mutex-LICENSE.txt` (transitive dependency of `z3-solver`'s browser high-level API, bundled into `z3-api.js` by esbuild).
- **esbuild** `0.28.2`: MIT — build-time bundler only, not shipped as standalone runtime code.

## Pixel Foundry (WT-003) Runtime Dependencies

The Pixel Foundry build vendors and self-hosts the following third-party runtime asset.
The full license text is preserved in `third_party/licenses/`:

- **Photon** `@silvia-odwyer/photon@0.3.3` (Rust/WASM image processing library): Apache-2.0 — `third_party/licenses/photon-LICENSE.txt`. Self-hosted as `assets/lib/photon/photon_rs.js` and `assets/lib/photon/photon_rs_bg.wasm` (no CDN).

## Local Audit Desk (WT-002) Runtime Dependencies

The Local Audit Desk build vendors and self-hosts the following third-party runtime assets.
Full license texts are preserved in `third_party/licenses/`:

- **DuckDB-Wasm** `@duckdb/duckdb-wasm@1.29.0` (DuckDB v1.1.1): MIT — `third_party/licenses/duckdb-wasm-LICENSE.txt`. Includes the self-hosted core WASM (`duckdb-eh.wasm.gz`), worker, browser ESM bundle, and pinned `parquet`/`json` extension WASM files from `extensions.duckdb.org/v1.1.1/wasm_eh/` (checksums recorded in `vendor/duckdb-extensions/README.md`).
- **Apache Arrow** `apache-arrow@17.0.0`: Apache-2.0 — `third_party/licenses/apache-arrow-LICENSE.txt` and `third_party/licenses/apache-arrow-NOTICE.txt`.
- **FlatBuffers**: Apache-2.0 — `third_party/licenses/flatbuffers-LICENSE.txt` (bundled transitively via Apache Arrow).
- **tslib**: 0BSD — `third_party/licenses/tslib-LICENSE.txt` (bundled transitively via Apache Arrow).
- **js-sha256** `0.11.1`: MIT — copyright Chen, Yi-Cyuan 2014-2025 — `third_party/licenses/js-sha256-LICENSE.txt` (bundled inside the upstream DuckDB worker with its license header preserved).
- **esbuild** `0.28.2` (build-time bundler, not shipped as runtime code): MIT — `third_party/licenses/esbuild-LICENSE.txt`.

### SIL Open Font License 1.1

-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
