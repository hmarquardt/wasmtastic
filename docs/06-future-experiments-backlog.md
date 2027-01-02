# Prioritized Future Experiment Backlog

> **Status:** Updated 2027-01-02 — shipped experiments are recorded below; unexplored candidates remain research backlog
> **Dual-Lane Rule:** Practical small-business automation experiments identify concrete SMB value. Curiosity, scientific, and creative experiments are preserved **without** manufacturing artificial business justifications.  
> **Source Note:** Licenses and browser capabilities verified against public project documentation (2025–2026); re-verify exact license files before shipping any dependency in Phase 1+.

---

## Shipped Experiments (2027-01-02)

Nine experiments are live in the public alpha, each with synthetic demonstrations, user guides and technical records:

| Catalog | Experiment | Origin in this backlog | Notes |
| :--- | :--- | :--- | :--- |
| WT-001 | AgentForge — Reconcile // Ledger | Tier 1: Agentic Deterministic Workflows | Fixed 4-stage pipeline, exact integer cents WASM + JS parity. |
| WT-002 | Local Audit Desk — Data // Workbench | Tier 1: Data Engineering (DuckDB-Wasm) | DuckDB-Wasm SQL workbench with local ingestion and read-only SQL workflows. |
| WT-003 | Pixel Foundry — Image // Batch Studio | Tier 1: Image Processing (Photon) | Canvas + Photon WASM batch studio. |
| WT-004 | Constraint Engine — Schedule // Solver | Tier 2: Constraint Solving (Z3) | Z3 WASM with route-scoped COOP/COEP. |
| WT-005 | Emergence Lab — Field Notebook of Synthetic Ecologies | Tier 3: Physics & Artificial Life | Custom Rust/WASM fixed-step ecology + Canvas microscopy. |
| WT-006 | Paper Signal — Document Intelligence | Tier 2: Local AI Inference (ONNX Runtime Web) | Local PP-OCRv5 OCR/classifier, PDFs/scans, redaction; no remote AI call. |
| WT-007 | Flow Foundry — Visual Workflow Laboratory | Derived capability-composition work | Typed DAG orchestration; flagship AP uses Paper Signal → approval → AgentForge → Local Audit SQL → export; Scan Prep adds Pixel Foundry; spatial template adds TerraScope. |
| WT-008 | TerraScope — Spatial Intelligence | Tier 2: Geospatial Computing (adapted) | DuckDB Spatial extension + offline map canvas; GDAL-WASM rejected (size/license). |
| WT-009 | Media Foundry — Browser Media Workbench | Tier 2: Media Automation (FFmpeg.wasm) | FFmpeg.wasm 0.13.0 single-thread **GPL-2.0-or-later** core shipped as verified 12 MB gzip (<25 MiB limit); trim/resize/fps, MP4/WebM/MP3/WAV/OGG, audio extraction/loudness, segments, contact sheet, recipes, manifests. No COOP/COEP required. |

Shipped records: `docs/14-wt-002-local-audit-desk.md` through `docs/22-wt-009-media-foundry.md`.

## Unexplored Candidates

The following candidates remain research backlog only (no placeholders on the homepage).

## Tier 1 — Near-Term High-Leverage Candidates

| Domain | Candidate Tech | License (Verify at Pin) | Browser Requirements & Est. Payload | Lane | Concrete Application / Exploration |
| :--- | :--- | :--- | :--- | :--- | :--- |
| ~~Agentic Deterministic Workflows~~ | Shipped as AgentForge (WT-001) + Flow Foundry (WT-007); Extism itself not used | — | — | **SMB Automation** | Shipped; Extism integration remains unexplored |
| ~~Data Engineering~~ | Shipped as Local Audit Desk (WT-002) with **DuckDB-Wasm** | MIT | — | **SMB Automation** | Shipped |
| **Data Engineering** | **PGlite** (ElectricSQL) | PostgreSQL License | WASM (`~3 MB` gzipped) + OPFS/IDBFS; optional `pgvector` extension | **SMB Automation** | Full offline Postgres in a tab for local-first SMB CRM/ledger prototypes and migration testing |
| **Image Processing** | ~~Photon (`photon-rs`)~~ shipped as Pixel Foundry (WT-003) | Apache-2.0 | — | **SMB Automation** | Shipped |

---

## Tier 2 — Mid-Term Capability Expansion

| Domain | Candidate Tech | License (Verify at Pin) | Browser Requirements & Est. Payload | Lane | Concrete Application / Exploration |
| :--- | :--- | :--- | :--- | :--- | :--- |
| ~~Constraint Solving~~ | Shipped as Constraint Engine (WT-004) with **Z3 (`z3-solver` WASM)** | MIT | — | **SMB Automation** | Shipped |
| ~~Local AI Inference (OCR/classification)~~ | Shipped as Paper Signal (WT-006) with **ONNX Runtime Web** | MIT | — | **SMB Automation** | Shipped; local semantic embeddings remain unexplored |
| **Local AI Inference** | **wllama** (`llama.cpp` WASM) | MIT | WASM + SIMD + **COOP/COEP (`SharedArrayBuffer`)** strictly required for practical speed; hundreds of MB+ model weights | **Both** | Offline small-model drafting & structured extraction; honest speed/battery/memory comparison vs cloud OpenRouter |
| **Geospatial Computing** | **DuckDB Spatial** shipped as TerraScope (WT-008); GDAL-WASM rejected (27 MB WASM + 11 MB data exceeds 25 MiB limit) | MIT / LGPL variants | — | **SMB Automation** | Shipped via DuckDB Spatial; broader GDAL drivers remain unexplored |
| ~~Media Automation~~ | Shipped as Media Foundry (WT-009) with **FFmpeg.wasm** `@ffmpeg/core@0.13.0` single-thread | Core metadata **GPL-2.0-or-later** (GPL build with libx264; MIT wrapper license does not apply); raw WASM 34.7 MB shipped as 12.15 MB verified gzip; no COOP/COEP for single-thread | **SMB Automation** | Shipped: trim/resize/fps, MP4/WebM/MP3/WAV/OGG, audio extraction/loudness, segments, contact sheet, recipes/manifests; multi-thread and broader codecs unexplored |
| **Image Processing** | **OpenCV.js** | BSD-3-Clause (avoid non-free contrib modules) | Large WASM (`~8–12 MB`) | **Both** | Perspective-correcting scanned receipts/whiteboards, deskewing, optical inspection experiments |
| **Data Engineering** | **Pyodide** | MPL-2.0 (weak copyleft — file-level) | Heavy cold start (`~10–15 MB+` core + wheels) | **Both** | Running portable Python/Pandas/NumPy scripts generated by AI inside a zero-server sandbox |

---

## Tier 3 — Curiosity, Science & Creative Computing (No Business Excuse Required)

| Domain | Candidate Tech | License (Verify at Pin) | Browser Requirements & Est. Payload | Lane | Exploration |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Physics & Artificial Life** | **Rapier** (2D/3D) / custom Rust→WASM | Apache-2.0 | Compact WASM (`< 1 MB`) + SIMD optional | **Curiosity** | Deterministic rigid-body contraptions, evolving cellular/lenia ecosystems, replayable seeded simulations |
| **Bioacoustics** | **BirdNET / BirdBox** + WebAudio | **Caution:** Verify model weight license (BirdNET weights commonly carry **CC BY-NC-SA 4.0** non-commercial terms!) | WebAudio + WASM/ONNX/TFJS inference; local microphone/file buffer | **Curiosity** | Real-time browser spectrogram & local bird-call listening field notebook (zero audio leaves device) |
| **Computational Fluid Dynamics** | Custom Rust/WASM + **WebGPU** | First-party (TBD per `ADR-008`) | WebGPU compute shaders primary; Canvas/WASM fallback | **Curiosity** | Interactive 2D/3D lattice Boltzmann wind tunnels and ink-vortex sculptures; honest GPU vs WASM SIMD benchmark |
| **Programmable CAD** | **Replicad** + **OpenCascade.js** | Replicad: MIT; **OpenCascade (OCCT): LGPL-2.1 w/ OCCT exception** | Very heavy WASM (`~15–30 MB+`); Web Worker mandatory | **Both** (creative + custom parts quoting) | Parametric 3D enclosures/brackets generated from code and exported directly to STEP/STL in browser |
| **Browser-Hosted Emulation** | **v86** (x86→WASM JIT) | BSD-2-Clause | Core WASM + disk images (must verify OS image redistribution rights!) | **Curiosity** | Self-contained vintage OS preservation & sandboxing retro command-line tools inside a browser tab |

---

## Key Cross-Cutting Risks to Track

1. **Asset weight vs. Cloudflare 25 MiB static limit:** `FFmpeg.wasm` raw WASM (34.7 MB) exceeded the limit and is shipped as a hash-verified 12.15 MB gzip archive (verified approach); `OpenCascade.js` and LLM weights remain future concerns requiring chunking or opt-in assets with clear byte-size warnings.
2. **COOP/COEP fragmentation:** Only enable cross-origin isolation on routes that genuinely require `SharedArrayBuffer` (`z3`, `wllama`, multi-threaded `FFmpeg.wasm`).
3. **Copyleft & non-commercial traps:** Media Foundry ships a GPL-2.0-or-later FFmpeg core (with libx264 etc.); corresponding source and license texts are preserved and documented in `THIRD-PARTY-NOTICES.md`/`docs/22-wt-009-media-foundry.md`. `OpenCascade` (LGPL+exception), `Pyodide` (MPL-2.0), and ML model weights (`BirdNET` NC terms) still require audit before bundling.
