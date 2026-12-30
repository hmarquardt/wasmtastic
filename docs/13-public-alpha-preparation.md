# WASMtastic Public Alpha Release Preparation (Phase 1.5 → Alpha)

> **Date:** 2026-12-30  
> **Status:** Prepared; production authorization gate NOT crossed.  
> **Production target (not yet deployed):** `https://wasmtastic.elasticbanana.com/`  
> **Preview target (existing):** `https://wasmtastic-preview.hmarquardt.workers.dev/`  
> **Authoritative external instructions retrieved from `hmarquardt/elasticbanana` `main` @ `93c57c684e1644407e1c83ccae9926191a4bd2ec`:**
> `skills/publish-where-it-belongs/SKILL.md`, `publishing-registry.json` (schema v2, revision 2026-12-16),
> `skills/web-project-standard/SKILL.md`, `skills/web-project-standard/release-checklist.json`.

Strategic positioning retained: **AI authors the workflow. The browser executes it. The user owns it.** WASMtastic is an experimental browser-native computing and AI automation laboratory — not an accounting software vendor and not another Junk Drawer.

## 1. Final Targeted Remediation

### 1.1 Five-second cold-start Worker timeout
- **Root cause:** AgentForge's `runWorker` timer started at `new Worker(...)` and applied `workflow.permissions.maxDurationMs = 5000` to the entire lifecycle: module loading, WASM digest verification, instantiation, and compute. On cold starts, initialization could consume the 5-second execution limit and terminate valid work.
- **Fix:** Added `experiments/agentforge/src/worker-supervisor.js` and a worker `started` handshake:
  - Initialization timeout: `WORKER_INIT_TIMEOUT_MS = 15_000` (module load + WASM fetch/verify/instantiate).
  - Execution limit: `permissions.maxDurationMs` (`5_000ms`, benchmark `15_000ms`) begins only after the `started` message.
  - Timings are reported separately: `workerStartupMs`, `wasmInitMs` (cold/warm), and `computeMs`.
  - Resource limit remains meaningful (`worker.terminate()` on execution timeout, `initTimeoutMs` limits hung initialization).
- **Tests:** `tests/agentforge.test.mjs` — slow init succeeds beyond old boundary; init hang triggers init timeout; execution hang triggers execution limit after handshake.
- **No unrelated refactoring:** fixed-pipeline schema, digests, WASM/JS parity, and UI remain unchanged.

### 1.2 Request-specific OpenRouter budget estimate & explicit unknown/dynamic pricing
- Replaced the fixed 800-input-token assumption in `OpenRouterProvider.complete()` and `.stream()` with `estimateRequestInputTokens(request)` (conservative UTF-8 bytes / 3 + message framing + tool/response schema + image allowance) and `estimateRequestOutputTokens(request)` (includes `reasoningMaxTokens`).
- Pricing provenance is explicit:
  - `normalizeModel` now returns `pricingKind: "known" | "dynamic" | "unknown"` (OpenRouter `-1` dynamic sentinel is `dynamic`, missing/unparseable is `unknown`).
  - `resolveModelPricing` / `estimateCostDetails` report `pricingSource` (`catalog`, `static_fallback`, `pessimistic_unknown`) and `guaranteedCap: false`.
  - `computeUsageCost` reports `costBasis: "provider_reported" | "estimated"`.
  - `selectModels` excludes unknown/dynamic pricing with explicit reasons when a price cap is requested.
- Client-side guard language corrected: `BudgetGuard` and UI now describe an **estimate-based client-side budget threshold**, explicitly **not a guaranteed spending cap**; provider billing may differ due to unknown/dynamic pricing, reasoning, routing, or price changes.
- **Tests:** `tests/ai-runtime.test.mjs` Items 11 & 12 cover large-request preflight blocking before fetch, dynamic/unknown pricing, provider-reported vs estimated cost, and UI copy.

## 2. Authenticated OpenRouter Smoke Test

**Credential blocker:** No dedicated, explicitly authorized OpenRouter test key (`OPENROUTER_TEST_KEY`) was supplied; sibling credentials were **not** harvested. All non-paid checks were completed; the authenticated paid smoke test is prepared and ready for the review gate.

- **Prepared command:** `OPENROUTER_TEST_KEY=... node tools/smoke_openrouter.mjs --confirm-spend`
  - Hard client-side maximum `$0.05` (50,000 µ$), estimate-based guard only.
  - Refuses without key or confirmation flag; never prints key or raw prompts.
  - Steps: credential validation (`GET /api/v1/key`), model catalog & structured-capability model selection, structured workflow parameter generation via `draftWorkflowWithAI` on synthetic policy/headers only, streaming response handling, reported vs estimated cost, credential sign-out + session clearing, OAuth PKCE S256 URL/verifier check.
- **Completed now ($0.00):**
  - `tools/smoke_openrouter.mjs` without key → blocked with explicit `OPENROUTER_TEST_KEY` message (exit 2).
  - Public `GET https://openrouter.ai/api/v1/models` → HTTP 200, 491 models (no key, no cost).
  - Unit/mock coverage for credential validation, structured schema validation, 401/402 handling, SSE streaming, CRLF frames, budget guard, PKCE S256.
  - **Blocker:** authenticated smoke test + reported/estimated live cost not executed without test key. **OAuth PKCE:** S256 URL/verifier generation verified offline; interactive callback exchange requires browser OAuth approval (not run).

## 3. Production Release Preparation

- **Production Worker:** `wrangler.json` (`name: "wasmtastic"`, `DEPLOYMENT_ENVIRONMENT: "production"`, assets `./dist`, `workers_dev: false`, `preview_urls: false`, no `routes`/`custom_domains`/`account_id`).
- **Gated CI workflow:** `.github/workflows/production.yml` (`validate` on push/PR/dispatch; deploy only on `main` via explicit `workflow_dispatch` with `deploy_production=true` or `CLOUDFLARE_DEPLOY_ENABLED=true` default false; redacted token preflight; requires registered `CFLAB_ANALYTICS_SITE_ID`; optional one-time `attach_custom_domains=true` for first cutover; post-deploy production verifier).
- **Canonical domain configuration:** Worker 308 redirects `www.wasmtastic.elasticbanana.com` → apex and `http://` → `https://` preserving path/query. Custom Domains are attached at authorized cutover via CI flag or Cloudflare dashboard; never committed to `wrangler.json` and never touched by normal redeploys/rollbacks.
- **Build outputs:** production build (`node tools/build.mjs --env production --analytics-site-id as_...`) removes `noindex` from `/` and `/experiments/agentforge/`, retains `noindex` on `/runtime/ai-config/` and `/404.html`, emits production `robots.txt`, `sitemap.xml`, self-hosted analytics tag, environment-specific `version.json`.
- **Social assets:** `site/assets/og-wasmtastic.png` (Direction C, 1200×630) and new `site/assets/og-agentforge.png` (Direction B1 broadsheet, 1200×630), deterministically generated by `tools/generate_social_cards.py`; AgentForge metadata now references its own card.
- **Security headers:** Strict CSP (no `unsafe-eval`/`unsafe-inline`/`*`/`http://`; production allows only self, OpenRouter BYOK, and CFLab collector origins), `nosniff`, `DENY`, `Referrer-Policy`, `Permissions-Policy`, `COOP`/`CORP`, HSTS, no-store on manifest/version, no-transform on HTML.
- **Rollback:** Documented in `docs/deployment.md` (Git-authoritative CI revert/release and Cloudflare Worker version rollback; preview rollback isolated).
- **Production NOT deployed; DNS NOT changed; custom domains NOT attached.**

## 4. CFLab Analytics

- **Self-hosted client:** `site/assets/analytics.js` (served first-party; preserves strict CSP; `connect-src` only allows `https://analytics.aismallbizguru.com`).
- **Verified by `tests/analytics.test.mjs`:**
  - All five UTM parameters (`source`, `medium`, `campaign`, `content`, `term`) captured; arbitrary query strings stripped; pathname only.
  - Inert on preview host, localhost, 127.0.0.1, unknown hosts, non-HTTPS, invalid/missing Site ID.
  - Honors Do Not Track and Global Privacy Control independently (zero beacons).
  - Anonymous `sessionStorage` session rotates after 30 minutes idle; no cookies/localStorage/fingerprinting; payload contains no invoice/workflow/prompt/credential/content fields; failures silent.
- **Build/runtime isolation:** preview build removes `analytics.js` and ships zero analytics tags; production 404 has zero analytics; production analytics requires valid `as_...` Site ID.
- **Existing Site check (read-only):** queried production `cflab-analytics` D1 `analytics_sites` / `analytics_domains`: **15 Sites, none named/slugged `wasmtastic`, no `*wasmtastic*` domain.** No Site created, no infrastructure modified.
- **Proposed registration (at authorization gate):** new Site slug `wasmtastic`, name `WASMtastic`, primary domain `wasmtastic.elasticbanana.com`, no alias (`www` 308s to apex), UTC, 90-day retention, DNT+GPC enabled. Then set Actions variable `CFLAB_ANALYTICS_SITE_ID`.

## 5. Elastic Banana Portfolio Integration

- Proposed canonical publishing-registry entry (schema v2, validated against Elastic Banana's registry validator with 0 errors against a temporary in-memory copy; authoritative registry untouched): `docs/proposed-publishing-registry-entry.json`.
- WASMtastic is proposed as its own independent web project under `Elastic Banana` (`category: application`), not inside Junk Drawer and not under AI Small Business Guru hosting. AI Small Business Guru remains an audience/distribution channel only.
- Entry intentionally uses `analytics.status: "unregistered"` with `site_id: null` until the gate; update to `registered` + real Site ID and evidence `verified` after cutover.
- No modification to `hmarquardt/elasticbanana` was made.

## 6. License

Exact proposed license text and implications: **`docs/license-proposal.md`**. **No `LICENSE` file committed; not finalized.** It is a custom modified MIT noncommercial + No Claude / Anthropic restriction — not OSI open source and not conventional MIT/Apache. Open questions for owner: commercial/internal business use, exact "No Claude" scope, holder identity, third-party font notices.

## 7. Creative Identity Preserved

- Main portal retains **Direction C** (Pressing Plant: charcoal, acid chartreuse, bone, signal orange; Syne/Archivo/Space Mono; cellular automaton; live 44-byte WASM probe).
- AgentForge retains **Direction B1** (Reconcile // Ledger: newsprint `#FBFAF5`, forest ledger `#1B4D2E`, broadsheet serif/tabular mono).
- Originated new Direction B1 social card for AgentForge; no unified visual template imposed.

## 8. Validation Evidence (preview/local)

| Check | Result |
| :--- | :--- |
| `npm test` | 35/35 pass |
| `npm run security:check` | Pass (zero credential patterns, clean dist hygiene) |
| Preview build + `verify_preview.py --dist` | Pass (0 errors; overflow 0px at 320–1440; 123 contrast nodes; WASM probe; AgentForge Q1/Q2 4/4 invariants; benchmark) |
| Production build (fixture Site ID) + `verify_production.py --dist` | Pass (0 errors; robots/sitemap/analytics/noindex split; same E2E checks) |
| Elastic Banana `web_standard_check.py validate-checklist` | PASS (0 errors, 0 warnings) |
| Elastic Banana `web_standard_check.py check-build --browser --routes /,/experiments/agentforge/,/runtime/ai-config/` | PASS (0 errors, 0 warnings) |
| Wrangler dry-run preview & production | Pass |
| Live preview CI verification | Recorded after push in review response; preview URL `https://wasmtastic-preview.hmarquardt.workers.dev/` |

## 9. Production Readiness Checklist (WPS-01–WPS-28)

| Item | Status | Notes / Gate |
| :--- | :---: | :--- |
| WPS-01 Inline SVG favicon | Pass | All pages including 404 |
| WPS-02 Application-specific branding | Pass | Direction C / B1 retained |
| WPS-03 CFLab analytics integration | Prepared / Gate | Client + build + CSP ready; Site registration + `CFLAB_ANALYTICS_SITE_ID` needed |
| WPS-04 UTM attribution | Pass (unit + browser) | All 5 UTMs, clean canonical, DNT/GPC |
| WPS-05 1200×630 social cards | Pass | Portal + AgentForge PNGs verified |
| WPS-06 Absolute social URLs | Pass (build) / Live gate | Production absolute URLs; live HTTP 200 verified at cutover |
| WPS-07 Open Graph metadata | Pass | Complete on indexable pages |
| WPS-08 X Card metadata | Pass | Complete |
| WPS-09 Canonical URLs & host canonicalization | Pass (unit/build) / Live gate | Worker 308 redirects; live www/http verified at cutover |
| WPS-10 Titles/descriptions/head | Pass | Unique titles, descriptions 40–320 chars |
| WPS-11 Robots & sitemap | Pass (build) / Gate | Production files ready; preview remains Disallow-all/no sitemap |
| WPS-12 Responsive 0px overflow | Pass | Verified 320–1440 (preview + production builds) |
| WPS-13 Typography hierarchy | Pass | One H1, no skipped levels |
| WPS-14 WCAG AA contrast/landmarks | Pass | 123 nodes checked on homepage; browser checks on all routes |
| WPS-15 Keyboard focus | Pass | `:focus-visible` rings verified |
| WPS-16 ≥44px primary targets | Pass | Fixed file input heights; responsive checks pass |
| WPS-17 Hover/active/disabled | Pass | Verified via browser checks |
| WPS-18 Loading/empty/error/404 | Pass | Branded 404 with noindex/no analytics |
| WPS-19 Build hygiene/caching | Pass | Hygiene scan; no markdown/secrets; cache controls |
| WPS-20 Security headers | Pass (unit) / Live gate | Strict CSP and headers; live verified at cutover |
| WPS-21 Secret management | Pass | `.env.example` shape only; security check/cross-scan clean |
| WPS-22 Administrative access controls | N/A (no admin routes) | Public read-only site + BYOK browser-only |
| WPS-23 Shared infra authorization | Honors gate | Read-only CFLab check only; no registration/DNS changes |
| WPS-24 Independent resources | Pass / Gate | Dedicated `wasmtastic` + `wasmtastic-preview`; production created at gate |
| WPS-25 Gated deployment | Pass | Preview + production workflows; production gate default false |
| WPS-26 Production smoke tests | Prepared | `verify_production.py` ready; live run happens only after authorized deploy |
| WPS-27 Rollback | Pass | Documented and command-verified syntax |
| WPS-28 Operational docs | Pass | README, AGENTS, deployment runbook, license/registry proposals |

## 10. GO / NO-GO Recommendation

**NO-GO for production cutover right now** — the production authorization gate has not been opened. **GO for the gate review** with the prepared implementation: all local tests, browser verification, WPS checks, and preview CI are green.

To flip to **GO** for public alpha cutover, owner must explicitly authorize at the gate:
1. **License:** approve `docs/license-proposal.md` exact text (or specify changes) before public release.
2. **CFLab Site registration:** authorize creating Site `wasmtastic` (`as_...`) and set `CFLAB_ANALYTICS_SITE_ID`.
3. **Production domain/Worker:** authorize first production cutover via `gh workflow run production.yml --ref main -f deploy_production=true -f attach_custom_domains=true`.
4. **Registry:** authorize adding `docs/proposed-publishing-registry-entry.json` to `hmarquardt/elasticbanana` `publishing-registry.json` (and update Site ID/evidence after cutover).
5. **OpenRouter smoke test:** supply a dedicated, tightly capped `OPENROUTER_TEST_KEY` if authenticated smoke-test evidence is required before public alpha (recommended; max `$0.05`).
6. No automatic social posting; distribution copy remains manual.
