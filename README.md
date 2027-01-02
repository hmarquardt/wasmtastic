# WASMtastic

**AI authors the workflow. The browser executes it. The user owns it.**

WASMtastic is an experimental browser-native computing and AI automation laboratory from **Elastic Banana**. It explores WebAssembly, browser-native computation, AI-assisted workflow authoring, local-first business automation, and scientific/creative computing — without requiring an inference call or cloud service for every operation.

## Live Environments

| Environment | URL | Status |
| :--- | :--- | :--- |
| Preview | https://wasmtastic-preview.hmarquardt.workers.dev/ | Permanent isolated preview via `.github/workflows/preview.yml` (`noindex`, zero analytics) |
| Production | https://wasmtastic.elasticbanana.com/ | **Public alpha** — released through gated `.github/workflows/production.yml` |

Public-alpha release notes, known limitations, license provenance, and rollback overview: [`docs/13-public-alpha-release.md`](docs/13-public-alpha-release.md). Deployment runbook: [`docs/deployment.md`](docs/deployment.md).

## Positioning & Identity

- **Central thesis:** AI can help us develop workflows that deterministic, portable software can execute repeatedly, without requiring an inference call or cloud service for every operation.
- **WebAssembly is a tool, not dogma.** Use plain JavaScript/TypeScript, WebGPU, or an optional edge/native runtime whenever simpler, faster, smaller, or more maintainable.
- **Federated identity ("independent record label"):** the umbrella portal uses **Direction C** (1980s scientific instrumentation meets modern editorial) and AgentForge uses **Direction B1** (Reconcile // Ledger broadsheet). Each future experiment owns its intentional visual identity while sharing accessibility, transparency, interoperability, and navigation conventions.
- WASMtastic is its own web project under Elastic Banana; it is not an accounting software vendor and is not duplicated inside Junk Drawer. AI Small Business Guru is an audience/distribution channel for business-oriented experiments, not the technical hosting parent.

## Repository Map

| Path | Purpose |
| :--- | :--- |
| `site/` | Direction C portal with editorial research introduction and outcome-oriented catalog, public Getting Started guide (`/guide/`), Vision & Architecture (`/vision/`), Documentation hub (`/docs/`), Technical Reference (`/reference/`), experimental shared AI-config page, 404, self-hosted fonts assets, social cards, self-hosted CFLab analytics client |
| `experiments/local-audit-desk/` | **WT-002 Local Audit Desk — Data // Workbench (Public Alpha)**: private browser-native DuckDB-Wasm SQL workbench in an isolated Web Worker; CSV/JSON/Parquet local ingestion & profiling, joins/window queries, sorting/pagination, CSV/Parquet exports, portable validated SQL workflows, and optional BYOK OpenRouter SQL authoring (experimental, schema-only default, explicit approval gate). Direction D midnight-blue data terminal. |
| `experiments/pixel-foundry/` | **WT-003 Pixel Foundry — Image // Batch Studio (Public Alpha)**: browser-native batch image studio with an isolated Photon/Rust WASM + native Canvas worker pipeline; reorderable declarative recipes (resize, crop, rotate/EXIF, tone, sharpen, padding, text/image watermarks, format/compression, metadata stripping), before/after preview with measured sizes, cancellation, per-image + ZIP export preserving originals, and optional BYOK OpenRouter natural-language recipe drafting (text-only, validated JSON, never auto-run). Direction: analog darkroom / industrial print studio. |
| `experiments/constraint-engine/` | **WT-004 Constraint Engine — Schedule // Solver (Public Alpha)**: browser-native staff scheduling workbench powered by Z3 5.5.0 compiled to WASM (pthreads with route-scoped COOP/COEP) in an isolated worker; separates reusable hard/soft constraint rules from weekly availability data, solves or explains conflicts with solver unsat cores, independently validates schedules, supports manual revalidation, CSV/print export, portable JSON models, progressive Z3-vs-greedy benchmarks, and optional BYOK OpenRouter drafting with anonymized configuration and explicit review. Identity: vintage railway dispatch board / operations-research chart. |
| `experiments/emergence-lab/` | **WT-005 Emergence Lab — Field Notebook of Synthetic Ecologies (Public Alpha)**: browser-native artificial-life laboratory with a Rust/WASM fixed-step 2D individual-based ecology in an isolated worker; regenerating/depletable food fields, energy budgets, 16-direction chemotaxis sensing, heritable speed/sensing/metabolism/reproduction traits with mutation, five seeded scenarios, live Canvas 2D fluorescence microscopy with pan/zoom/inspect and trait/lineage overlays, reproducible replay verification, time-series CSV, run comparison, WASM-vs-typed-array-JS benchmarks, and optional AI declarative scenario drafting. Lane: Automation & Curiosity. |
| `experiments/papersignal/` | **WT-006 Paper Signal — Document Intelligence (Public Alpha)**: browser-native document studio for PDFs, JPEG, PNG and WebP in isolated PDF.js, preprocessing and ONNX Runtime Web workers (WebGPU preferred, single-threaded WASM fallback); local PP-OCRv5 mobile OCR, native PDF text-layer extraction, transparent model-vs-rule classification, source-backed editable/approvable fields with conflict & total validation, flattened image-only PDF/PNG redaction exports with metadata and text-layer removal verification, versioned portable recipes with deterministic replay, synthetic 11-document corpus with ground-truth CER/WER/field/classification/redaction benchmarks, and optional BYOK OpenRouter recipe drafting (no document contents sent). Lane: Small-business automation. |
| `experiments/flow-foundry/` | **WT-007 Flow Foundry — Visual Workflow Laboratory (Public Alpha)**: browser-native node patchbay with a validated typed DAG engine and versioned capability contracts. Narrow adapters reuse Paper Signal extraction workers/ONNX, AgentForge WASM reconciliation, Local Audit Desk DuckDB-Wasm SQL analysis and Pixel Foundry/Photon image preprocessing. The flagship synthetic accounts-payable workflow uses three labs — Paper Signal extraction → human approval pause → AgentForge reconciliation → Local Audit Desk SQL branch/exception reporting → consolidated export; Pixel Foundry participates in the separate Scan Prep template, and TerraScope participates in the spatial template. Portable JSON workflows with capability versions/integrity digests and no embedded document contents, deterministic replay against fresh inputs, cancellation/failure propagation, per-stage transparency receipts distinguishing same-origin initialization asset downloads from 0 B workflow data egress, and optional BYOK OpenRouter workflow drafting with strict local validation and explicit apply review. Lane: Small-business automation. |
| `experiments/terrascope/` | **WT-008 TerraScope — Spatial Intelligence (Public Alpha)**: browser-native geospatial field atlas with a warm cartographic offline vector canvas (pan/zoom, graticule, scale bar, spherical distance/area measurement, selection/inspection, attribute coloring, heatmap, point clustering) — zero external map tiles or coordinate egress. Local GeoJSON, CSV lat/lon, WKT, KML and Shapefile ingestion; verified pinned DuckDB Spatial v1.1.1 WASM extension (22.8 MB raw, SHA-256 checked at runtime, isolated worker) for point-in-polygon classification, spatial joins, local-projection meter buffers, nearest-feature distances, polygon intersection/union, aggregation and bbox/attribute filters. Declarative versioned spatial recipes with fresh-dataset replay, synthetic service-territory/delivery/wildlife/waterway demos with independent ground truth, benchmark separating init/query/rendering, optional BYOK AI recipe drafting (no coordinates or feature records sent by default), and a narrow Flow Foundry spatial template (TerraScope classify → Local Audit Desk SQL reporting → analysis export). Lane: Automation & Curiosity. |
| `experiments/media-foundry/` | **WT-009 Media Foundry — Browser Media Workbench (Public Alpha)**: local-first video/audio desk with drag/drop intake, browser preview/timeline/waveform, measured/reported/estimated FFprobe metadata, and declarative reorderable recipes (trim, aspect-preserving resize, fps, MP4/WebM/MP3/WAV/OGG output, quality, audio removal/extraction/loudness normalization, thumbnail, timestamped contact sheet, bounded MP4 segments). Batch processing with progress, cancellation, retry and explicit failures; individual and ZIP downloads preserving originals plus manifests. Mandatory “Prepare for AI Knowledge Extraction” preset produces compact MP4, normalized MP3 sidecar, ≈5 s segments, contact sheet and source-relative timestamp manifest; compatible clip combine; independent FFprobe/PNG verification. Self-hosted FFmpeg.wasm 0.13.0 single-thread core (GPL-2.0-or-later, ~12 MB gzip verified at build/runtime, no COOP/COEP), optional BYOK OpenRouter recipe drafting (draft only, never auto-executes, no media bytes sent), typed capability contracts for future Flow Foundry composition, and synthetic lavfi test footage/tones. Identity: analog broadcast engineering / film-editing bench. Lane: Small-business automation. |
| `experiments/agentforge/` | **WT-001 AgentForge — Reconcile // Ledger (Public Alpha)**: fixed 4-stage `parse → normalize → reconcile → report` pipeline, 64-bit integer cents WASM core (895-byte build artifact) + JS parity in an isolated Web Worker, portable `.aflow.json`, zero-cost deterministic workflow execution; optional BYOK OpenRouter parameter drafting is experimental and not yet live-verified |
| `packages/ai-runtime/` | Shared `@wasmtastic/ai-runtime`: OpenRouter adapter, SSE parser, JSON Schema verification, integer micro-USD cost accounting, session credential store, OAuth PKCE helper, styleable `<wt-ai-config>` Web Component |
| `packages/workbench-kit/` | Small shared workbench primitives extracted with WT-004: versioned-envelope validation + explicit migration helper, worker supervisor (request correlation, watchdog timeout, termination cancellation), AI candidate review gate, JSON/file exchange helpers. Existing experiments are not forced into one execution model. |
| `packages/shell-bar/`, `packages/telemetry/` | Minimal federated shell bar and honest client-side telemetry helpers |
| `worker/index.mjs` | Single Worker module with strict security headers, preview/production environment separation, production canonical host redirects, per-route COI readiness |
| `tools/` | Build, registry, digest, security scan, social-card generator, preview/production verification, optional OpenRouter smoke test |
| `tests/` | Unit, contract, worker, registry, analytics, and AgentForge WASM/JS parity tests |
| `docs/` | Phase 0 foundations, architecture/ADRs, release prep, deployment runbook, license proposal |

## Local Development & Verification

Requires Node.js >= 22, npm, Python 3 with Pillow + Playwright (Chromium). No external network is required for tests/verification.

```sh
npm ci
npm test
npm run security:check

# Preview build + real-browser verification
node tools/build.mjs --env preview
python3 tools/verify_preview.py --dist dist-preview

# Production build requires a registered CFLab Site ID (`as_...`); use a fixture only locally
node tools/build.mjs --env production --analytics-site-id as_ValidationFixture0000000001
python3 tools/verify_production.py --dist dist --analytics-site-id as_ValidationFixture0000000001

# Wrangler dry-runs (never deploy locally)
npx wrangler deploy --dry-run --config wrangler.preview.json --outdir .wrangler/dry-run-preview
npx wrangler deploy --dry-run --config wrangler.json --outdir .wrangler/dry-run-production

# Regenerate deterministic 1200×630 social cards
python3 tools/generate_social_cards.py
```

Preview deploys automatically from `main` via CI and is retained permanently. Production deploys only through the gated `.github/workflows/production.yml` (`deploy_production=true` manual dispatch on `main`; `CLOUDFLARE_DEPLOY_ENABLED` remains disabled). Never use a local Wrangler deploy as the release path.

### Optional OpenRouter Smoke Test

Authenticated smoke testing is **deferred for the public alpha**; authenticated OpenRouter functionality is clearly marked experimental and not yet live-verified. The tool remains available for a future explicitly authorized run with a dedicated, tightly capped test key; it enforces a client-side estimate maximum of `$0.05` (estimate-based guard, not a guaranteed provider cap):

```sh
OPENROUTER_TEST_KEY=... node tools/smoke_openrouter.mjs --confirm-spend
```

Never harvest credentials from sibling repositories. No paid inference calls are made by the public alpha site; deterministic workflow execution and mock checks remain zero-cost.

## Standards & Security

- Follows the canonical Elastic Banana Web Project Standard (`WPS-01`–`WPS-28`) in `hmarquardt/elasticbanana` (`skills/web-project-standard/SKILL.md` / `release-checklist.json`).
- Strict CSP, security headers, inline SVG favicons, 1200×630 social previews, canonical metadata, `robots.txt`/`sitemap.xml`, WCAG AA accessibility, and honest loading/empty/error/404 states.
- **CFLab Analytics only** (self-hosted client, cookieless, `sessionStorage` 30-minute anonymous session, DNT + GPC honored, production-host-only, zero analytics on preview/localhost/404, all five UTM parameters, no workflow/invoice/prompt/credential content). No third-party trackers.
- **Credentials:** BYOK OpenRouter keys stay session-only in `sessionStorage` + memory; never committed, bundled, or broadcast. See `.env.example` for shape only.
- **AI cost honesty:** `BudgetGuard` is a client-side estimate-based guard, not a guaranteed spending cap. Provider-reported cost is preferred; estimated cost explicitly records pricing provenance (`catalog`, `static_fallback`, `pessimistic_unknown`) and unknown/dynamic pricing.
- Standing owner authorization (2026-12-31): routine improvements, bug fixes, design revisions and new experiments are authorized for production deployment after successful CI validation via `production.yml`; escalate only genuine blockers, new expenses, destructive operations, credential changes or unrelated infrastructure changes. See [`AGENTS.md`](AGENTS.md) and [`docs/deployment.md`](docs/deployment.md).
- See [`AGENTS.md`](AGENTS.md) for engineering, design, privacy, and approval-gate rules.
- WT-002 technical/design/license/validation notes: [`docs/14-wt-002-local-audit-desk.md`](docs/14-wt-002-local-audit-desk.md).
- WT-003 technical/design/license/validation notes: [`docs/15-wt-003-pixel-foundry.md`](docs/15-wt-003-pixel-foundry.md).
- WT-004 technical/design/license/validation notes: [`docs/16-wt-004-constraint-engine.md`](docs/16-wt-004-constraint-engine.md).
- WT-005 technical/design/license/validation notes: [`docs/17-wt-005-emergence-lab.md`](docs/17-wt-005-emergence-lab.md).
- WT-006 technical/design/license/validation notes: [`docs/18-wt-006-paper-signal.md`](docs/18-wt-006-paper-signal.md).
- WT-007 technical/design/license/validation notes: [`docs/19-wt-007-flow-foundry.md`](docs/19-wt-007-flow-foundry.md).
- WT-008 technical/design/license/validation notes: [`docs/20-wt-008-terrascope.md`](docs/20-wt-008-terrascope.md).
- WT-009 technical/design/license/validation notes: [`docs/22-wt-009-media-foundry.md`](docs/22-wt-009-media-foundry.md).
- Portfolio-wide usability, onboarding & documentation pass (2026-12-31): [`docs/21-portfolio-ux-documentation-pass.md`](docs/21-portfolio-ux-documentation-pass.md). Public website docs: [`/guide/`](site/guide/index.html) (Level 1 Getting Started), per-experiment `#user-guide` panels (Level 2 User Guides), [`/docs/`](site/docs/index.html) hub, and [`/reference/`](site/reference/index.html) (Level 3 Technical Reference); project narrative at [`/vision/`](site/vision/index.html).

## License

Source-available under the **MIT + No Claude License (MITNC-1.0)** — see [`LICENSE`](LICENSE). This is a source-available license with a No Claude / Excluded Party restriction; it is **not** an OSI-approved open-source license. Upstream frozen text provenance: `the-shop/mitnc` `versions/MITNC-1.0/LICENSE` (copyright holder updated to Elastic Banana). Third-party font attributions and the SIL Open Font License 1.1 are in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
