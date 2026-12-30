# WASMtastic — Phase 1 Release Readiness Assessment (Milestone 1.4)

> **Superseded for current release state by [`docs/13-public-alpha-preparation.md`](13-public-alpha-preparation.md).** This file is retained as historical Phase 1.4 evidence.

> **Date:** 2026-12-30  
> **Live Preview URL:** `https://wasmtastic-preview.hmarquardt.workers.dev/`  
> **Production Status:** **HOLD — NOT DEPLOYED.** DNS changes, production Worker creation, CFLab Analytics registration, public announcements, and licensing remain **pending explicit owner authorization**.

---

## 1. Live Preview Walkthrough (All Implemented Routes)

| Route | Purpose | Visual Identity |
| :--- | :--- | :--- |
| `/` | Umbrella portal (`AI DESIGNS IT. YOUR BROWSER RUNS IT.`), live 44-byte WASM kernel probe, cellular automaton, thesis steps, broadsheet AgentForge feature, `/registry.json` catalog, dual research lanes | Direction C — Pressing Plant (charcoal, acid chartreuse, bone, signal orange; self-hosted `Syne`/`Archivo`/`Space Mono`) |
| `/experiments/agentforge/` | **AgentForge MVP (`WT-001`)**: load CSVs or synthetic Q1/Q2, configure policy/tolerance, build `.aflow.json` (zero-AI or optional BYOK schema-only), inspect SHA-256 capability gate, run in isolated Web Worker with 895-byte WASM core, view balanced proofs, export neutralized exceptions CSV, replay Q2 at `$0.00`, run WASM-vs-JS benchmark | Direction B1 — Reconcile // Ledger (`#FBFAF5` newsprint, `#1B4D2E` forest ledger, Georgia serif + tabular `Space Mono`) |
| `/runtime/ai-config/` | Shared `@wasmtastic/ai-runtime` workbench: session-scoped OpenRouter key setup, zero-cost `/api/v1/key` validation, capability model filtering, PKCE `S256` dry-run URL generator, `MockAIProvider` streaming test, session cap, one-click Sign Out | Direction C utility skin styled via `--wt-ai-*` CSS custom properties |
| `/registry.json` | Validated catalog manifest (`wasmtastic.registry/v0.1`) | JSON (`Cache-Control: no-store`) |
| `/version.json` | Exact deployed commit SHA, worker name, environment, build timestamp | JSON (`Cache-Control: no-store`) |
| `/assets/og-wasmtastic.png` | Deterministic `1200×630` PNG social card (`WPS-05`) | Raster PNG |
| `/does-not-exist` | Branded HTTP `404` page with `noindex, nofollow` & inline SVG favicon | Direction C |

---

## 2. Elastic Banana Web Project Standard (`WPS-01`–`WPS-28`) Readiness

| Group | Status | Preview Evidence / Production Delta |
| :--- | :---: | :--- |
| **Branding & Favicon (`WPS-01`, `WPS-02`)** | **Pass** | Percent-encoded inline SVG data-URI favicon (`<= 356 B`) on `/`, `/404.html`, `/runtime/ai-config/`, `/experiments/agentforge/`. Elastic Banana + AI Small Business Guru attribution in footer. |
| **Analytics & UTM (`WPS-03`, `WPS-04`)** | **Deferred to Prod Gate** | Zero analytics in preview (excluded from HTML & CSP). Production proposal below uses self-hosted `/assets/analytics.js` posting to CFLab (`https://analytics.aismallbizguru.com/collect`). |
| **Social Cards & Metadata (`WPS-05`–`WPS-10`)** | **Pass** | Deterministic `1200×630` PNG (`tools/generate_social_cards.py`), absolute `https://wasmtastic.elasticbanana.com/assets/og-wasmtastic.png` OG/X Card tags, canonical URL, unique `<title>` + descriptions. |
| **Robots & Sitemap (`WPS-11`)** | **Preview-Intentional** | Preview intentionally serves `X-Robots-Tag: noindex, nofollow`, `<meta name="robots" content="noindex, nofollow">`, `Disallow: /`, and omits `sitemap.xml`. Production build must swap to `Allow: /`, remove `noindex`, and generate `/sitemap.xml`. |
| **Responsive, Typography & A11y (`WPS-12`–`WPS-18`)** | **Pass** | Playwright verified: `0px` horizontal overflow (`320–1440px`), single `<h1>`, `0` skipped heading levels, `H1 > H2 > H3 >= body`, `123/123` WCAG AA contrast nodes on homepage, `>= 44px` mobile targets, honest loading/empty/error/404 states, self-hosted WOFF2 fonts. |
| **Security & Hygiene (`WPS-19`–`WPS-24`)** | **Pass** | Strict CSP (`script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self' https://openrouter.ai`, `object-src 'none'`, `frame-ancestors 'none'`), `nosniff`, `DENY`, `HSTS`, `COOP`, `CORP`, `Permissions-Policy`. Automated secret/leakage scan clean. Isolated `wasmtastic-preview` Worker with zero production bindings. |
| **CI, Smoke Tests & Rollback (`WPS-25`–`WPS-28`)** | **Pass** | Dedicated `.github/workflows/preview.yml` (`validate` → `deploy-preview` → edge propagation gate → Playwright live smoke check). Rollback documented in `docs/deployment.md`. |

---

## 3. Phase 1.5 Engineering Findings, OpenRouter Readiness & Known Limitations

1. **AgentForge Pipeline & Integrity (Remediated in Phase 1.5):**
   - **Reproducible Artifact Digests:** Generated automatically by `tools/build-agentforge-digests.mjs` from `csv.js`, `vendor.js`, `reconcile_core.wasm` (895 bytes) + `js-reconcile-core.js`, and `report.js`. `worker.js` verifies `reconcile_core.wasm` SHA-256 via Web Crypto before `WebAssembly.instantiate`.
   - **Fixed 4-Stage Pipeline (`wasmtastic.aflow/v0.2`):** Explicitly models `parse -> normalize -> reconcile -> report` with strict allowlist validation and honest Worker permissions (`network: "none"`, `storage: "none"`). Arbitrary multi-branch DAG orchestration is deferred.
   - **All Exposed Parameters Enforced:** `maxRows`, `aliasMap`, `toleranceCents`, `dateWindowDays`, `allowSplitPo`, `neutralizeCsvFormulas`, `maxDurationMs`, and `maxMemoryMb`.
   - **`i64` Currency & Collision-Free IDs:** `reconcile_core.wat` uses signed 64-bit integer arithmetic (`MAX_ROW_CENTS = $1,000,000,000.00` per row; verified on `$25M` single rows and `$50M` aggregates) and exact `Map`-interned integer IDs (zero hashing, zero collision risk).
   - **4 Mathematical Invariants Verified Independently:** Row conservation across 7 distinct statuses (`Exact`, `Var OK`, `Var Flag`, `Split PO`, `Duplicate`, `Unmatched`, `Date Flag`), monetary conservation across all buckets, balance equation (`matchedInvoiceCents == matchedPoCents + varianceCents`), and PO remaining bounds (`0 <= rem <= amount`).
   - **WASM vs. JS Benchmark:** The zero-allocator `O(N²)` linear-scan WAT kernel remains slower than the `O(1)` JS `Map`/`Set` baseline on larger batches (e.g., 2k–8k rows) — documented honestly rather than claiming WASM always wins.
2. **Integrity vs. Digital Signatures:** `.aflow.json` SHA-256 digests verify content integrity against build-time artifacts, **not** cryptographic publisher signatures (deferred to Phase 2+; see `docs/11-workflow-integrity-and-portability.md`).
3. **Session-Only Credentials:** Persistent `localStorage` credential storage with TTL is intentionally deferred per owner instruction. Keys live strictly in `sessionStorage` + memory within the current tab.
4. **OpenRouter Live-Provider Readiness Matrix (`$0.00` spent):**

| Capability | Verification Status | Evidence / Notes |
| :--- | :---: | :--- |
| Public `GET /api/v1/models` + CORS + `normalizeModel` + `selectModels` | **Live Verified (`$0.00`)** | Verified directly against `https://openrouter.ai/api/v1/models` (HTTP `200`, `access-control-allow-origin: *`, `491` models loaded, `417` matched `structured_outputs` + `tools`, dynamic `-1` pricing on `openrouter/auto` normalized to `pricing: null`). |
| `estimateCostMicros` (`catalogPricing` `1e12` factor) | **Unit Verified** | Regression-tested exact micro-USD calculation (`$0.000001/tok * 1M = 1,000,000 µ$`). |
| CRLF SSE parsing & trailing-frame flush | **Unit / Mock Verified** | Contract-tested via `MockAIProvider` and mocked `fetch` responses. |
| `BudgetGuard` on both `complete()` and `stream()` | **Unit / Mock Verified** | Blocks overspend prior to HTTP `fetch`. |
| `GET /api/v1/key`, `POST /api/v1/chat/completions`, `POST /api/v1/auth/keys` (OAuth PKCE exchange) | **Mock Verified Only** | Requires user-supplied BYOK OpenRouter key; no authenticated or paid inference calls were executed. |

---

## 4. Production Release Proposals (NOT Executed — Owner Approval Required)

### A. Production Worker & Domain Proposal (`wasmtastic.elasticbanana.com`)
- Create dedicated `wrangler.json` (`name: "wasmtastic"`, `DEPLOYMENT_ENVIRONMENT: "production"`, zero `routes`/`custom_domains` committed initially).
- Add gated production workflow `.github/workflows/production.yml` (`CLOUDFLARE_DEPLOY_ENABLED=false` default; manual `workflow_dispatch` with `deploy_production=true` on `main`).
- Switch production build (`tools/build.mjs --env production`) to:
  - Omit `noindex` meta/header on indexable pages (`/`, `/experiments/agentforge/`) while keeping `noindex` on `/404.html` and `/runtime/ai-config/`
  - Emit `/robots.txt` (`Allow: /` + `Sitemap: https://wasmtastic.elasticbanana.com/sitemap.xml`)
  - Emit `/sitemap.xml` with canonical `https://wasmtastic.elasticbanana.com/` URLs
  - Attach Custom Domain `wasmtastic.elasticbanana.com` in Cloudflare Dashboard (only upon approval).

### B. CFLab Analytics Site Registration Proposal (`WPS-03`, `WPS-04`)
- First list existing Sites in CFLab to prevent duplicate creation.
- Register new Site for `wasmtastic.elasticbanana.com` (obtaining an `as_...` Site ID).
- Use the **self-hosted first-party collector** `/assets/analytics.js` posting to `https://analytics.aismallbizguru.com/collect` (`credentials: 'omit'`, `sessionStorage` 30m session, DNT + GPC honored, inert on localhost/preview/404, capturing only `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` with clean canonical URLs).

### C. Elastic Banana `publishing-registry.json` Entry Proposal
- Proposed addition (NOT applied — sibling repo remains untouched):
  - `id`: `"wasmtastic"`
  - `title`: `"WASMtastic"`
  - `url`: `"https://wasmtastic.elasticbanana.com/"`
  - `repo`: `"https://github.com/hmarquardt/wasmtastic"`
  - `role`: `"Working demonstrations, reusable portable capabilities, and experimental laboratories"`
  - `approval.state`: `"pending"`

---

## 5. Decisions Required to Authorize Production Release

1. **Software License (`ADR-008`):** Select `MIT`, `Apache-2.0`, or dual `MIT OR Apache-2.0` (remains open; no `LICENSE` committed yet).
2. **Production Domain & Worker Cutover:** Approve creating the `wasmtastic` production Worker and attaching `wasmtastic.elasticbanana.com`.
3. **CFLab Analytics Registration:** Authorize registering `wasmtastic.elasticbanana.com` on CFLab Analytics (no third-party trackers).
4. **Elastic Banana Registry Update:** Authorize adding WASMtastic to `hmarquardt/elasticbanana`'s `publishing-registry.json`.
5. **Visual & Functional Sign-Off:** Confirm approval of `/`, `/experiments/agentforge/`, and `/runtime/ai-config/` on the live preview URL (or request targeted polish before production cutover).
