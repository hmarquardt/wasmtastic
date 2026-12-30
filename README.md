# WASMtastic

**AI authors the workflow. The browser executes it. The user owns it.**

WASMtastic is an experimental browser-native computing and AI automation laboratory from **Elastic Banana**. It explores WebAssembly, browser-native computation, AI-assisted workflow authoring, local-first business automation, and scientific/creative computing — without requiring an inference call or cloud service for every operation.

## Live Environments

| Environment | URL | Status |
| :--- | :--- | :--- |
| Preview | https://wasmtastic-preview.hmarquardt.workers.dev/ | Active via `.github/workflows/preview.yml` (`noindex`, zero analytics, isolated Worker) |
| Production | https://wasmtastic.elasticbanana.com/ | **Prepared, not deployed** — awaiting explicit owner authorization gate |

Current public-alpha release preparation state, WPS evidence, OpenRouter smoke-test blocker, license proposal, registry entry, and exact cutover/rollback commands: [`docs/13-public-alpha-preparation.md`](docs/13-public-alpha-preparation.md). Deployment runbook: [`docs/deployment.md`](docs/deployment.md).

## Positioning & Identity

- **Central thesis:** AI can help us develop workflows that deterministic, portable software can execute repeatedly, without requiring an inference call or cloud service for every operation.
- **WebAssembly is a tool, not dogma.** Use plain JavaScript/TypeScript, WebGPU, or an optional edge/native runtime whenever simpler, faster, smaller, or more maintainable.
- **Federated identity ("independent record label"):** the umbrella portal uses **Direction C** (Pressing Plant) and AgentForge uses **Direction B1** (Reconcile // Ledger broadsheet). Each future experiment owns its intentional visual identity while sharing accessibility, transparency, interoperability, and navigation conventions.
- WASMtastic is its own web project under Elastic Banana; it is not an accounting software vendor and is not duplicated inside Junk Drawer. AI Small Business Guru is an audience/distribution channel for business-oriented experiments, not the technical hosting parent.

## Repository Map

| Path | Purpose |
| :--- | :--- |
| `site/` | Direction C portal, shared AI-config page, 404, self-hosted fonts assets, social cards, self-hosted CFLab analytics client |
| `experiments/agentforge/` | **WT-001 AgentForge — Reconcile // Ledger**: fixed 4-stage `parse → normalize → reconcile → report` pipeline, 64-bit integer cents WASM core (895-byte build artifact) + JS parity in an isolated Web Worker, optional BYOK OpenRouter parameter drafting, portable `.aflow.json` |
| `packages/ai-runtime/` | Shared `@wasmtastic/ai-runtime`: OpenRouter adapter, SSE parser, JSON Schema verification, integer micro-USD cost accounting, session credential store, OAuth PKCE helper, styleable `<wt-ai-config>` Web Component |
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

Preview deploys automatically from `main` via CI. Production deploys only through the gated `.github/workflows/production.yml` (`deploy_production=true` manual dispatch on `main`, or opt-in `CLOUDFLARE_DEPLOY_ENABLED=true`). Never use a local Wrangler deploy as the release path.

### Optional OpenRouter Smoke Test

Requires a dedicated, explicitly authorized, tightly capped test key and explicit confirmation. Enforces a client-side estimate maximum of `$0.05` (estimate-based guard, not a guaranteed provider cap):

```sh
OPENROUTER_TEST_KEY=... node tools/smoke_openrouter.mjs --confirm-spend
```

Never harvest credentials from sibling repositories. See [`docs/13-public-alpha-preparation.md`](docs/13-public-alpha-preparation.md) for the current credential-blocker status and smoke-test coverage.

## Standards & Security

- Follows the canonical Elastic Banana Web Project Standard (`WPS-01`–`WPS-28`) in `hmarquardt/elasticbanana` (`skills/web-project-standard/SKILL.md` / `release-checklist.json`).
- Strict CSP, security headers, inline SVG favicons, 1200×630 social previews, canonical metadata, `robots.txt`/`sitemap.xml`, WCAG AA accessibility, and honest loading/empty/error/404 states.
- **CFLab Analytics only** (self-hosted client, cookieless, `sessionStorage` 30-minute anonymous session, DNT + GPC honored, production-host-only, zero analytics on preview/localhost/404, all five UTM parameters, no workflow/invoice/prompt/credential content). No third-party trackers.
- **Credentials:** BYOK OpenRouter keys stay session-only in `sessionStorage` + memory; never committed, bundled, or broadcast. See `.env.example` for shape only.
- **AI cost honesty:** `BudgetGuard` is a client-side estimate-based guard, not a guaranteed spending cap. Provider-reported cost is preferred; estimated cost explicitly records pricing provenance (`catalog`, `static_fallback`, `pessimistic_unknown`) and unknown/dynamic pricing.
- See [`AGENTS.md`](AGENTS.md) for engineering, design, privacy, and approval-gate rules.

## License

**Pending owner approval — no `LICENSE` file is committed.** The owner's stated preference is MIT-NC / No Claude; the exact proposed custom text, implications, and open questions are in [`docs/license-proposal.md`](docs/license-proposal.md). All rights reserved until formal adoption.
