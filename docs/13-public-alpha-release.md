# WASMtastic Public Alpha Release

> **Status:** Public alpha — production release authorized by the owner and deployed through gated CI.  
> **Production:** `https://wasmtastic.elasticbanana.com/`  
> **Permanent Preview:** `https://wasmtastic-preview.hmarquardt.workers.dev/`  
> **License:** Source-available **MIT + No Claude License (MITNC-1.0)** — not OSI-approved open-source software.

## 1. License Provenance

- Upstream frozen license: `the-shop/mitnc` `versions/MITNC-1.0/LICENSE` (MITNC-1.0, `SPDX-License-Identifier: LicenseRef-MITNC-1.0`).
- `LICENSE` reproduces the upstream text verbatim with only the copyright holder line updated:
  `Copyright (c) 2026 Elastic Banana`.
- The earlier custom noncommercial proposal was discarded; no noncommercial restriction is present.
- Third-party attribution and the full SIL Open Font License 1.1 for the self-hosted Syne, Archivo, and Space Mono font files are preserved in [`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md).
- WASMtastic is **source-available**, not OSI-approved open-source software. The MITNC-1.0 No Claude / Excluded Party restriction applies.

## 2. Public Alpha Scope & Known Limitations

- **Verified path:** zero-cost deterministic workflow execution in the browser. AgentForge runs the fixed 4-stage pipeline (`parse → normalize → reconcile → report`) in an isolated Web Worker using the 895-byte `reconcile_core.wasm` kernel with SHA-256 artifact integrity verification and JS parity, and passes 4 mathematical invariants on synthetic Q1/Q2 datasets. Repeat execution is `$0.00` AI cost with zero workflow data egress.
- **Experimental path:** authenticated OpenRouter BYOK functionality (key validation, model catalog refresh, structured workflow parameter drafting, streaming, OAuth PKCE) is **experimental and not yet live-verified** in this public alpha. Authenticated OpenRouter smoke testing is deferred; the site makes **zero paid inference calls**. UI and docs clearly label this.
- **Zero-cost checks:** `MockAIProvider`, model catalog filtering, schema validation, SSE parsing, cost accounting, and session credential persistence/sign-out are exercised locally at zero cost.
- **Integrity vs. signatures:** `.aflow.json` capability digests verify content integrity against build-time artifacts, not cryptographic publisher signatures.
- **Analytics:** CFLab Analytics only, self-hosted first-party client, cookieless, `sessionStorage` anonymous 30-minute session, DNT + GPC honored, production-host-only, zero analytics on preview/localhost/404/isolated worker execution. No workflow data, prompts, credentials, or invoice contents are transmitted.
- **Other limitations:** fixed 4-stage pipeline (no arbitrary DAG orchestration); session-only credentials (persistent storage deferred); WebAssembly/JS parity currently favors JS on larger batches due to the `O(N²)` linear scan kernel; source-available MITNC-1.0 terms apply.
- Visual identities remain preserved: **Direction C** (1980s scientific computing instrumentation meets modern editorial; revised from the Pressing Plant palette) for the main portal and **Direction B1** (Reconcile // Ledger broadsheet) for AgentForge.

## 3. CFLab Analytics Registration

Read-only verification before registration confirmed 15 existing Sites and no `wasmtastic` Site/domain. Pre-change `cflab-analytics` D1 Time Travel bookmark: `000016b4-00000000-00005151-8826f04502ee4350a21a44eb433d6a0b`.

Registered Site (2026-12-30 UTC release window):
- `analytics_sites.id`: `16`
- `public_id`: `as_C2uronyQjgpnE7TWMdZW81`
- `slug`: `wasmtastic`
- `name`: `WASMtastic`
- `timezone`: `UTC`
- `active`: `1`
- `respect_dnt`: `1`
- `respect_gpc`: `1`
- `raw_retention_days`: `90`
- `created_by_user_id`: `b8298e8d-9798-4622-ae4c-2f68d05e7fc7`
- primary domain: `wasmtastic.elasticbanana.com` (active; no `www` alias because `www` 308-redirects to apex)

GitHub Actions repository variable `CFLAB_ANALYTICS_SITE_ID` is configured with the public Site ID. No other Site or infrastructure was modified.

## 4. Deployment, Verification & Rollback

Production releases and rollback commands are in [`docs/deployment.md`](deployment.md). `CLOUDFLARE_DEPLOY_ENABLED` remains disabled; production deploys only through explicit `production.yml` `workflow_dispatch` on `main` with `deploy_production=true`. The initial authorized cutover used `attach_custom_domains=true` to attach apex + `www` Custom Domains atomically; subsequent deploys and rollbacks preserve DNS/Custom Domains.

- **Production:** `https://wasmtastic.elasticbanana.com/` (apex; `www` and `http` 308 to canonical HTTPS apex)
- **Permanent Preview:** `https://wasmtastic-preview.hmarquardt.workers.dev/` (isolated Worker, `noindex, nofollow`, zero analytics)

## 5. Live Verification Summary

- Production TLS valid; `HTTP 200` on `/`, `/experiments/agentforge/`, `/runtime/ai-config/`; `404` on unknown route with `noindex, nofollow`, no canonical, zero analytics.
- Exact deployed commit exposed in `/version.json`; production environment `production`, Worker `wasmtastic`.
- Real-browser production verification (`tools/verify_production.py`):
  - Homepage, AgentForge, shared AI configuration rendered with zero console/request errors (analytics collector requests intercepted for privacy verification).
  - 44-byte inline WASM probe executed (`SUM(1..10000) = 50,005,000`).
  - AgentForge Q1/Q2 deterministic reconciliation passed 4/4 mathematical invariants, exact 7-bucket counts, parameter enforcement (`dateWindowDays`, `allowSplitPo`), Q2 replay, benchmark, SHA-256 artifact integrity verification, 0 external execution requests.
  - 0px horizontal overflow at 320/390/768/1024/1440, WCAG AA contrast (124 nodes on homepage), single H1, 44px primary targets, no broken resources.
  - Production CSP/security headers verified; `www` → apex and `http` → `https` 308 redirects verified; robots/sitemap/OG/X metadata/social cards/canonical URLs verified.
  - CFLab payload captured in production host: Site `as_C2uronyQjgpnE7TWMdZW81`, pageview path only, all five UTM parameters (`utm_source`…`utm_term`) forwarded with clean canonical URL, DNT and GPC suppress beacons.
  - Actual CFLab collector accepted a production browser beacon (`HTTP 204`) and stored a pageview row containing only `pathname=/`, the five UTM values, anonymous session ID, and no props/workflow data.
- Preview remains operational and isolated: `HTTP 200`, `X-Robots-Tag: noindex, nofollow`, preview CSP excluding analytics, preview `version.json` environment `preview`, no analytics assets/tags.
- Authoritative Elastic Banana `web_standard_check.py check-build` passed 0 errors/0 warnings. `check-live` passed all live checks except two false-positive WPS-20 findings caused by the validator's naive substring match of `unsafe-eval` inside the required `'wasm-unsafe-eval'` CSP directive; the production CSP contains no standalone `'unsafe-eval'`, `'unsafe-inline'`, `*`, or `http://` source.
- First authorized cutover attached both apex + `www` Custom Domains and uploaded the Worker; its immediate post-deploy verifier ran before DNS propagation completed. Re-running the same authorized `production.yml` dispatch after DNS propagation completed successfully with live verification.
- Elastic Banana publishing-registry entry updated with verified production evidence and the registered CFLab Site ID after production verification.
