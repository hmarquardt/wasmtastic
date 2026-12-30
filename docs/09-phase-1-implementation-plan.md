# Recommended Phase 1 Implementation Plan

> **Gate:** Do **NOT** begin Phase 1 until the owner completes the Phase 0 Approval Checklist in [00-phase-0-owner-review-package.md](00-phase-0-owner-review-package.md).  
> **Deployment Policy:** Production deployment remains disabled (`CLOUDFLARE_DEPLOY_ENABLED=false`) throughout scaffolding until explicit owner release authorization.

---

## Milestone 1.1 — Monorepo & Umbrella Portal Foundation

**Deliverables:**
- Configure `package.json` npm workspaces (`site/`, `packages/*`, `experiments/*`, `tools/*`).
- Implement the **owner-selected creative direction** (or approved hybrid) in `site/` with self-hosted WOFF2 fonts, inline SVG data-URI favicon (`WPS-01`), deterministic `1200×630` PNG social card generator (`WPS-05`), and full `WPS-01`–`WPS-18` accessibility/metadata compliance.
- Define `experiment.manifest.json` JSON Schema and `tools/build-registry.mjs` generating `registry.json` — initially listing **only real Phase 1 artifacts** (zero fake placeholder labs!).
- Ship `@wasmtastic/shell-bar` (minimal, CSS-variable-styled return-to-parent Web Component).
- Add `.github/workflows/ci.yml` with mandatory `validate` job (typecheck, unit tests, build hygiene, secret scan, Playwright browser checks, `wrangler deploy --dry-run`) and gated deploy job (disabled by default).
- Add `docs/deployment.md` (including rollback runbook) and `.env.example`.

**Exit Criteria:** Clean local build, zero `WPS` blocking failures via `web_standard_check.py check-build --browser`, zero console errors, zero overflow across `320–1440px`.

---

## Milestone 1.2 — `@wasmtastic/telemetry` & `@wasmtastic/ai-runtime` v0.1

**Deliverables:**
- `packages/telemetry/`: typed envelope builder, browser capability probes (WASM, SIMD, Threads/COI, WebGPU, OPFS), `PerformanceResourceTiming` collector, outbound-byte meter wrapper.
- `packages/ai-runtime/`:
  - `redact.ts` (ported/extended from `ledgerhound/src/core/redact.ts`)
  - Three-way separated storage (`localStorage` prefs `< 4 KB`, IndexedDB model catalog TTL 6h, isolated `CredentialStore` defaulting to memory/session-only)
  - `OpenRouterAdapter` (zero-cost `/api/v1/key` validation, `/api/v1/models` discovery, streaming SSE, strict `json_schema` + local validation, tool calling, multimodal image/audio parts, reasoning budget mutual exclusion, provider routing, abort/timeout, safe retries)
  - Integer micro-USD cost calculator + `BudgetGuard`
  - `oauth-pkce.ts` (OpenRouter PKCE `S256` flow + manual key fallback)
  - Headless `createConfigController()` + unopinionated `<wt-ai-config>` Web Component styled strictly via `--wt-ai-*` CSS vars and `::part()`
- Mocked unit test suite (zero paid/live API calls in CI) + Playwright UI interaction/focus/contrast tests.

**Exit Criteria:** 100% mocked test pass rate, secret-redaction tests covering `sk-or-v1-*` and `Bearer`, zero credentials leaked into exported prefs JSON or telemetry envelopes.

---

## Milestone 1.3 — AgentForge MVP (*Invoice & PO Reconciliation Workbench*)

**Deliverables:**
- `experiments/agentforge/` with its own distinct visual identity framed by `<wt-shell-bar>`.
- Bundled realistic synthetic SMB datasets (**Q1 Batch** + **Q2 Batch**) with planted duplicates, vendor aliases, split shipments, freight variance, and date drift.
- 6 vetted, SHA-256-pinned deterministic capability modules (`csv-parse`, `normalize-vendor`, `duplicate-guard`, `po-match`, `anomaly-rules`, `reconcile-report`) running inside a dedicated Web Worker with wall-clock kill switch and zero network imports.
- Pre-flight Capability & Permission Review Gate (explicit approval before run).
- Optional BYOK OpenRouter workflow authoring (schema/header-only transmission by default) + zero-key reference workflow mode.
- `.aflow.json` save/export/import + Q2 zero-AI repeat-run proof (`$0.00`, `0 bytes` outbound).
- Reproducible benchmark dossier (`benchmarks/agentforge/`) comparing pure JS vs Rust/WASM at 100 / 10k / 100k rows — including honest crossover notes and limitations.

**Exit Criteria:** 100% invariant pass rate on Q1 & Q2 synthetic fixtures, verified `0 bytes` outbound during Playwright execution interception, published reproducible benchmark JSON.

---

## Milestone 1.4 — Release Readiness Packet (Pre-Deploy Gate)

- Register CFLab Analytics Site ID (only after owner authorization — `WPS-23`) and wire self-hosted `/assets/analytics.js` beacon (`WPS-03`, `WPS-04`).
- Run full `web_standard_check.py check-build --browser` + security review + `COOP`/`COEP` route header audit.
- Present Phase 1 Release Packet to owner for explicit deployment approval.
- After approved CI deploy, verify with `check-live --expected-commit <sha> --browser`.

---

## Explicitly Deferred to Phase 2+
- Migrating Junk Drawer / LedgerHound / Dead Reckoning to `@wasmtastic/ai-runtime`
- Extracting `@wasmtastic/ai-runtime` into a standalone package/repo
- DuckDB-Wasm / PGlite / Photon / Z3 / ONNX Runtime Web / creative labs
- Optional native Wasmtime / Microsoft Wassette / local HTTP MCP bridge
- Component Model / WASI 0.3 `jco` compilation pipeline for capability modules
