# WASMtastic — Preliminary Monorepo & Hosting Architecture

> **Status:** Phase 0 Proposal — Pending owner approval  
> **Guiding Principle:** Independent experiments, shared standards without forced coupling, static-first hosting, zero speculative framework bloat.

---

## 1. Proposed Folder-Based Monorepo Structure

```text
wasmtastic/
├── site/                        # Umbrella portal (built from chosen creative direction in Phase 1)
├── experiments/                 # Independently developed, styled & built federated laboratories
│   └── <slug>/
│       ├── experiment.manifest.json   # Discovery, lane, runtime, COI & privacy metadata
│       ├── package.json               # Optional — pure HTML/ES modules need no build step!
│       ├── src/
│       └── dist/                      # Built static artifact (git-ignored)
├── packages/                    # Framework-independent shared modules (opt-in)
│   ├── ai-runtime/              # @wasmtastic/ai-runtime (OpenRouter, PKCE, catalog, budget, UI)
│   ├── telemetry/               # @wasmtastic/telemetry (honest measurement envelope)
│   └── shell-bar/               # @wasmtastic/shell-bar (optional minimal return-to-parent strip)
├── benchmarks/                  # Reproducible JS vs WASM vs WebGPU vs native harnesses & JSON results
├── docs/                        # Architecture, creative reviews, ADRs, deployment & rollback runbooks
├── research/                    # Deep technical assessments & inventories
├── prototypes/                  # Phase 0 creative direction prototypes (archived or removed post-selection)
├── tools/                       # Registry builder, WPS/hygiene checks, local COI-aware dev server
├── registry.json                # Validated experiment catalog generated from experiment.manifest.json files
└── package.json                 # Thin npm workspaces root (zero UI framework dependencies)
```

### Why `npm workspaces` (over `pnpm` / Turborepo / Nx)?
- `node` (`v26.15.1`) and `npm` are already installed; `pnpm` is not installed locally.
- Zero extra build-orchestration daemon or proprietary cache needed at Phase 1 scale.
- Experiments remain genuinely independent: an experiment can be zero-build HTML/ES modules, Vite + TypeScript, or Rust + `wasm-pack` / `jco` as long as it outputs static files to `dist/` and ships a valid `experiment.manifest.json`.
- Revisit `pnpm` or task caching only if workspace count exceeds ~10–15 active buildable packages.

### Vanilla JS/TS Default
Default to **vanilla TypeScript/JavaScript + standard Web APIs** (Web Components, ES Modules, Web Workers, Canvas/WebGPU, CSS custom properties) across `site/` and `packages/`. Individual experiments MAY adopt a framework (e.g., Preact/Svelte/React) only when stateful complexity demonstrably justifies the bundle cost — never by default.

---

## 2. Hosting & Cloudflare Workers Static Assets

### Verified Platform Capabilities & Limits (2025–2026)
- **Individual static asset size:** up to **25 MiB** per file (Cloudflare Workers Static Assets). Heavy assets (e.g., LLM weights, > 25 MiB OpenCV/OCCT/FFmpeg cores) must either be streamed from dedicated R2/CDN object storage with explicit user consent or lazily chunked.
- **Static file count:** **20,000 files** (Free) / **100,000 files** (Paid) per Worker version.
- **Worker script size:** unified **64 MiB uncompressed** script limit (Workers Free & Paid).
- **V8 isolate memory:** **128 MB** total per isolate (JS heap + any edge WASM memory). Heavy workloads belong in the **user's browser**, not the Worker isolate!
- **Custom headers:** supported via plain-text `_headers` in the asset root or Worker response wrapping (`env.ASSETS.fetch`).

### Critical Pitfall: Per-Route `COOP` / `COEP` Isolation

Multi-threaded WebAssembly (`SharedArrayBuffer` / `Atomics`) — required by `wllama`, multi-threaded `FFmpeg.wasm`, and threaded `z3-solver` — requires browsers to be **cross-origin isolated**:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Enabling `COEP: require-corp` **globally** breaks third-party images, external fonts, iframes, and scripts that do not send `Cross-Origin-Resource-Policy: cross-origin` or CORS headers.

**Recommended pattern:**
1. **Per-route header scoping:** Only attach `COOP: same-origin` + `COEP: require-corp` on routes whose `experiment.manifest.json` explicitly declares `"crossOriginIsolation": true`.
2. **Self-hosted CFLab Analytics (`WPS-03`):** Use the approved first-party `/assets/analytics.js` collector beacon pattern (`connect-src 'self' https://analytics.aismallbizguru.com`) instead of an external third-party `<script>` tag, preventing COEP collisions and tightening CSP.
3. **Self-host or verify fonts:** Prefer self-hosted WOFF2 fonts (with `font-display: swap`) in Phase 1 production builds so zero external font requests fail under `COEP: require-corp` or strict CSP.

---

## 3. Subpath vs. Subdomain Origin Isolation

| Dimension | Single-Origin Subpaths (`/experiments/<slug>/`) | Per-Experiment Subdomains (`<slug>.wasmtastic.<tld>`) |
| :--- | :--- | :--- |
| **Deployment simplicity** | Single Worker + single `_headers` / router | Multiple Workers or wildcard routing + DNS records |
| **Credential / XSS blast radius** | Shared `localStorage` & `IndexedDB` — XSS in one lab exposes another's stored BYOK key | Strict browser origin isolation — zero cross-lab storage exposure |
| **COOP / COEP control** | Requires careful per-route header rules | Trivially isolated per subdomain |
| **BYOK OpenRouter UX** | Single key works across labs (only if user opts into persistence) | Isolated per lab (smoothly solved by OpenRouter OAuth PKCE) |
| **Shared `registry.json` & site nav** | Trivial same-origin fetch | Requires CORS or build-time embedding |

**Recommendation:** Start Phase 1 with a **single Cloudflare Worker serving `site/` plus vetted first-party labs under `/experiments/<slug>/`** with:
- Strict CSP (`script-src 'self'`, zero `unsafe-eval`, zero inline JS handlers),
- Memory/session-only default for OpenRouter credentials in `@wasmtastic/ai-runtime`,
- Per-route `COOP`/`COEP` only where declared, and
- Architectural readiness to promote any untrusted/heavy/credential-sensitive lab onto its own dedicated subdomain (`<slug>.wasmtastic.<tld>`) without changing its build output.

*(Final domain topology remains open for owner approval — see `ADR-002` and `ADR-009`.)*

---

## 4. Progressive Enhancement Matrix

Every experiment detects and reports actual runtime capabilities instead of assuming them:

| Tier | Detection Check | Typical Acceleration Unlocked | Fallback |
| :--- | :--- | :--- | :--- |
| **Core WASM** | `typeof WebAssembly === "object"` | Standard deterministic WASM modules | Pure JS/TS implementation |
| **WASM SIMD** | Validate tiny 128-bit SIMD byte probe via `WebAssembly.validate()` | Vectorized math, audio DSP, image/SQL throughput | Scalar WASM build |
| **WASM Threads** | `globalThis.crossOriginIsolated && typeof SharedArrayBuffer === "function"` | Parallel workers, `wllama`, multi-threaded `FFmpeg.wasm` / `z3` | Single-threaded WASM build (honest slowdown notice) |
| **WebGPU** | `navigator.gpu && await navigator.gpu.requestAdapter()` | Tensor inference (`ONNX Runtime Web`), GPU fluid sims | WASM SIMD / Canvas 2D fallback |
| **Storage (OPFS)** | `Boolean(navigator.storage?.getDirectory)` | Large local DBs (DuckDB/PGlite), cached model weights | IndexedDB / in-memory session |

---

## 5. Security, Privacy & `web-project-standard` Integration

Phase 1 production builds inherit Elastic Banana's authoritative `WPS-01`–`WPS-28` checklist:
- Inline SVG data-URI favicon (`WPS-01`) on every HTML page including `404`.
- CFLab Analytics only (`WPS-03`, `WPS-04`) — cookieless, `sessionStorage` 30m session, DNT+GPC honored, inert on localhost/preview/404, clean UTM forwarding.
- Real deterministic `1200×630` PNG social cards (`WPS-05`–`WPS-08`), absolute `https://` OG/X tags, canonical URLs, `robots.txt`, `sitemap.xml`.
- Full security headers (`WPS-20`) attached to **all** Worker responses (note: WebAssembly compilation in browsers under strict CSP requires `'wasm-unsafe-eval'` — NOT `'unsafe-eval'`! Document and test `'wasm-unsafe-eval'` explicitly on WASM-enabled routes).
- Strict CI `validate` job + gated production deploys (`CLOUDFLARE_DEPLOY_ENABLED=false` default), zero secrets/drafts/`.md` source leakage in `dist/`, automated `web_standard_check.py check-live` smoke checks, and documented rollback (`WPS-25`–`WPS-28`).
