# WASMtastic Deployment & Rollback Runbook

## Standing Owner Authorization (2026-12-31)

WASMtastic is an experimental personal project. Routine improvements, bug fixes, design revisions and new experiments are authorized for production deployment following successful CI validation. Do not stop for repeated owner approval: commit and push to `main`, ensure CI validation is green, then dispatch the existing gated production workflow (`gh workflow run production.yml --ref main -f deploy_production=true`), and verify the live production URL. Keep `CLOUDFLARE_DEPLOY_ENABLED` disabled. Escalate only genuine blockers, new expenses, destructive operations, credential changes or unrelated infrastructure changes. Automated quality, accessibility, security and WPS checks must remain intact.

## 1. Environments

| Environment | Worker Name | Config | Public URL | Status |
| :--- | :--- | :--- | :--- | :--- |
| **Preview** | `wasmtastic-preview` | `wrangler.preview.json` | `https://wasmtastic-preview.hmarquardt.workers.dev/` | Active through `.github/workflows/preview.yml` on `main` |
| **Production** | `wasmtastic` | `wrangler.json` | `https://wasmtastic.elasticbanana.com/` (apex; `www` 308 → apex) | **Active public alpha** — WT-001 AgentForge + WT-002 Local Audit Desk + WT-003 Pixel Foundry + WT-004 Constraint Engine + WT-005 Emergence Lab + WT-006 Paper Signal + WT-007 Flow Foundry + WT-008 TerraScope, released through `.github/workflows/production.yml` |

**Route-scoped cross-origin isolation (WT-004):** `worker/index.mjs` adds `Cross-Origin-Embedder-Policy: require-corp` and `Cross-Origin-Opener-Policy: same-origin` only to responses whose path starts with `/experiments/constraint-engine/` or `/assets/lib/z3/`. This enables `SharedArrayBuffer` for Z3's pthread WASM build without changing headers for other experiments; local verification servers mirror the same route scoping.

Both Workers share `worker/index.mjs` but use separate configs, separate assets (`dist-preview/` vs. `dist/`), separate Worker names, and separate CI workflows. Preview has no routes, no Custom Domains, `workers_dev` only, `noindex, nofollow`, zero analytics, and no production bindings. Production has `workers_dev: false`, `preview_urls: false`, and no `routes`, `custom_domains`, or `account_id` in `wrangler.json`.

## 2. CI Credentials & Variables

On `hmarquardt/wasmtastic` → **Settings → Secrets and variables → Actions**:

| Name | Type | Required for | Notes |
| :--- | :--- | :--- | :--- |
| `CLOUDFLARE_API_TOKEN` | Secret | Preview + Production | Scoped to the target Cloudflare account with Workers Scripts Edit. For the first authorized production cutover with `attach_custom_domains=true`, also Workers Routes Edit (or attach Custom Domains manually in the Cloudflare dashboard). Never a global API key. |
| `CLOUDFLARE_ACCOUNT_ID` | Variable (or Secret) | Preview + Production | Target account ID. |
| `CFLAB_ANALYTICS_SITE_ID` | Variable | Production only | Registered CFLab Analytics Site `as_C2uronyQjgpnE7TWMdZW81` (public ID; configured in Actions). |
| `WASMTASTIC_SITE_URL` | Variable (optional) | Production verify | Defaults to `https://wasmtastic.elasticbanana.com`. |
| `CLOUDFLARE_DEPLOY_ENABLED` | Variable (optional) | Production gate | **Default/absent = false.** Must be `true` only if the owner separately authorizes automatic push-to-main production releases. Manual `workflow_dispatch` with `deploy_production=true` remains the authorized path. |

Never deploy from a local Wrangler login as the standard path. Local credentials must live in `~/.config/secrets/*.env` (mode `0600`) or git-ignored `.dev.vars`; never commit them.

## 3. Local Development & Verification Commands

```sh
npm ci
npm test
npm run security:check

# Preview build + real-browser verification (starts a local static server with preview CSP)
node tools/build.mjs --env preview
python3 tools/verify_preview.py --dist dist-preview

# Production build requires a valid CFLab Site ID (use a non-production fixture only for local validation)
node tools/build.mjs --env production --analytics-site-id as_ValidationFixture0000000001
python3 tools/verify_production.py --dist dist --analytics-site-id as_ValidationFixture0000000001

# Wrangler dry-runs (never deploys)
npx wrangler deploy --dry-run --config wrangler.preview.json --outdir .wrangler/dry-run-preview
npx wrangler deploy --dry-run --config wrangler.json --outdir .wrangler/dry-run-production
```

`npm run smoke:openrouter` (see `tools/smoke_openrouter.mjs`) is an optional authenticated integration smoke test. It requires an explicitly authorized, tightly capped `OPENROUTER_TEST_KEY` and `--confirm-spend`; it enforces a client-side maximum estimate of `$0.05` (not a provider-enforced cap) and refuses to run without both. Do not harvest or reuse keys from sibling repositories.

## 4. Preview Deployment (Existing, Active)

`.github/workflows/preview.yml` runs on every push/PR to `main`:

1. `validate` — Node/Python tests, secret-hygiene scan, preview build, Chromium verification of the built bundle, config isolation check, Wrangler dry-run.
2. `deploy-preview` on `main` — redacted Cloudflare credential preflight, preview build, `wrangler deploy --config wrangler.preview.json`, live edge-propagation verification (`tools/verify_preview.py --url ... --commit "$GITHUB_SHA"`).

Preview safety invariants every response enforces:
- `X-Robots-Tag: noindex, nofollow` + `<meta name="robots" content="noindex, nofollow">` + `/robots.txt` (`Disallow: /`), no `/sitemap.xml`.
- Strict CSP without analytics collector or third-party scripts; `'wasm-unsafe-eval'` allows WebAssembly without JS `eval`.
- Zero analytics script tag and zero `/assets/analytics.js` in `dist-preview/`.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `COOP`/`CORP`, HSTS on HTTPS.
- `Cache-Control: no-store` on `/version.json` and `/registry.json`, `no-transform` on HTML.

## 5. Production Release (Active Public Alpha)

### 5a. Production build & Worker config

`wrangler.json` targets `name: "wasmtastic"`, `DEPLOYMENT_ENVIRONMENT: "production"`, assets from `./dist`, `workers_dev: false`, `preview_urls: false`, and deliberately omits `routes`, `custom_domains`, and `account_id`.

Production build `node tools/build.mjs --env production --analytics-site-id as_... --commit <sha>`:
- Removes `noindex` meta from `/` and `/experiments/agentforge/`; keeps `noindex` on `/runtime/ai-config/` and `/404.html`.
- Injects the self-hosted `<script defer src="/assets/analytics.js" data-site="as_...">` tag on production pages (never on `404.html`; preview build removes `analytics.js` entirely).
- Emits production `/robots.txt` (`Allow: /`, `Disallow: /runtime/`, `Sitemap: https://wasmtastic.elasticbanana.com/sitemap.xml`).
- Emits `/sitemap.xml` containing only canonical indexable URLs (homepage and all published lab routes, including `/experiments/terrascope/`).
- Emits `/version.json` with `environment: "production"`, `worker: "wasmtastic"`, exact commit SHA.
- Ships `og-wasmtastic.png` (Direction C) and `og-agentforge.png` (Direction B1), both deterministic `1200×630` rasters.

Worker production behavior (`worker/index.mjs`):
- `308` canonical redirects: `www.wasmtastic.elasticbanana.com` → `wasmtastic.elasticbanana.com`, and `http://` → `https://` (path + query preserved).
- Production CSP: `default-src 'none'; style-src 'self'; img-src 'self' data:; font-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://openrouter.ai https://analytics.aismallbizguru.com; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests`.
- `X-Robots-Tag: noindex, nofollow` only on `404` and `/runtime/*`; public production pages are indexable.

### 5b. Gated production CI workflow

`.github/workflows/production.yml`:
- `validate` runs on every push/PR/dispatch: tests, security scan, production build with a validation-only fixture Site ID (`as_ValidationFixture0000000001`, never deployed), Chromium production bundle verification, `wrangler.json` isolation assertions, Wrangler production dry-run.
- `deploy-production` requires `main` and either:
  1. `push` with `vars.CLOUDFLARE_DEPLOY_ENABLED == 'true'` (default false), or
  2. manual `workflow_dispatch` with `deploy_production=true`.
- Deploy job requires `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and a valid `CFLAB_ANALYTICS_SITE_ID`; runs a redacted token preflight; rebuilds with the registered Site ID; deploys `wrangler.deploy.json`; verifies live production with `tools/verify_production.py --url ... --commit "$GITHUB_SHA" --analytics-site-id "$CFLAB_ANALYTICS_SITE_ID" --check-www`.

### 5c. CFLab Analytics Site (Registered)

Read-only check before registration confirmed 15 existing Sites and **no existing `wasmtastic` Site or domain**. Registered Site `16` (`as_C2uronyQjgpnE7TWMdZW81`, slug `wasmtastic`, name `WASMtastic`, primary domain `wasmtastic.elasticbanana.com`, UTC, 90-day raw retention, DNT + GPC enabled, no alias). Repository variable `CFLAB_ANALYTICS_SITE_ID` is configured in GitHub Actions; do not commit a real Site ID into source. Pre-change `cflab-analytics` D1 Time Travel bookmark: `000016b4-00000000-00005151-8826f04502ee4350a21a44eb433d6a0b`.

### 5d. First authorized production cutover commands (executed)

Prerequisites completed: owner authorization, license adoption, CFLab Site registration, `CFLAB_ANALYTICS_SITE_ID` repository variable configured, and green validation.

1. Confirm the production workflow is green on `main` for the intended commit:
   ```sh
   gh run list --workflow production.yml --limit 5
   ```
2. Confirm the exact commit on `main` and that `CLOUDFLARE_DEPLOY_ENABLED` is not `true` unless intended.
3. Run the first authorized production cutover through CI (attaches apex + www Custom Domains atomically with the first deployment; requires Workers Routes Edit on the CI token, or attach Custom Domains manually in the Cloudflare dashboard and omit `attach_custom_domains`):
   ```sh
   gh workflow run production.yml --ref main \
     -f deploy_production=true \
     -f attach_custom_domains=true
   ```
4. Watch the run and capture the exact run URL:
   ```sh
   gh run watch
   ```
   The workflow exits non-zero if live verification fails; a release is not complete until the verified run succeeds. The initial public-alpha cutover attached apex + `www` Custom Domains with `attach_custom_domains=true`; subsequent releases omit that flag and leave Custom Domains untouched.

Subsequent production releases (Custom Domains already attached; do not touch DNS):
```sh
git push origin main   # validate runs; production deploy stays closed unless CLOUDFLARE_DEPLOY_ENABLED=true
gh workflow run production.yml --ref main -f deploy_production=true
gh run watch
```

### 5e. Live production verification (read-only)

```sh
python3 tools/verify_production.py \
  --url https://wasmtastic.elasticbanana.com \
  --commit "$(git rev-parse HEAD)" \
  --analytics-site-id "$CFLAB_ANALYTICS_SITE_ID" \
  --check-www
```

Checks: exact commit/environment via `/version.json`; HTTP 200 on core routes; 404 with noindex/no canonical/no analytics; live `1200×630` `image/png` social cards; robots + sitemap; canonical/OG/X metadata; inline SVG favicon; security headers; production CSP with analytics + OpenRouter; www→apex and http→https redirects; no noindex on public pages; noindex on `/runtime/ai-config/`; analytics Site ID and host-only client; Playwright browser checks (0 console errors, 0px overflow 320–1440px, contrast, headings, target sizes, WASM probe, AgentForge execution, AI credential persistence/sign-out, UTM capture, DNT/GPC opt-out).

Also run the authoritative Elastic Banana standard check locally against the production build before cutover:
```sh
cd /Users/hmarquardt/elasticbanana
python3 tools/web_standard_check.py validate-checklist
python3 tools/web_standard_check.py check-build \
  --dist /Users/hmarquardt/wasmtastic/dist \
  --origin https://wasmtastic.elasticbanana.com \
  --analytics-site-id "$CFLAB_ANALYTICS_SITE_ID" \
  --project-dir /Users/hmarquardt/wasmtastic \
  --browser --routes /,/guide/,/docs/,/vision/,/reference/,/experiments/agentforge/,/runtime/ai-config/,/experiments/local-audit-desk/,/experiments/pixel-foundry/,/experiments/constraint-engine/,/experiments/emergence-lab/,/experiments/papersignal/,/experiments/flow-foundry/,/experiments/terrascope/
```

## 6. Rollback Procedures (Non-Destructive)

### 6a. Git-authoritative CI rollback (preferred)

1. Revert the offending commit(s) on `main` (never force-push or discard unrelated work):
   ```sh
   git revert <bad-sha>
   git push origin main
   ```
2. Preview auto-deploys the revert and verifies it via `preview.yml`.
3. Release the reverted commit to production through the same gated CI path:
   ```sh
   gh workflow run production.yml --ref main -f deploy_production=true
   gh run watch
   ```
4. Confirm live `/version.json` equals the reverted `HEAD`:
   ```sh
   python3 tools/verify_production.py \
     --url https://wasmtastic.elasticbanana.com \
     --commit "$(git rev-parse HEAD)" \
     --analytics-site-id "$CFLAB_ANALYTICS_SITE_ID" \
     --check-www
   ```

### 6b. Immediate Cloudflare Worker version rollback (break-glass)

Rolls back code + static assets atomically and never touches DNS, Custom Domains, or CFLab configuration:

```sh
# List deployed versions to identify the last verified prior version ID
npx wrangler deployments list --config wrangler.json

# Roll back the wasmtastic Worker to the prior verified version
npx wrangler rollback --config wrangler.json <prior-version-id> \
  --message "Break-glass rollback from <bad-sha>"
```

Alternative: Cloudflare Dashboard → Workers & Pages → `wasmtastic` → Deployments → **Rollback** to the prior verified version.

Then verify with the previous validated commit SHA:
```sh
python3 tools/verify_production.py \
  --url https://wasmtastic.elasticbanana.com \
  --commit <prior-sha> \
  --analytics-site-id "$CFLAB_ANALYTICS_SITE_ID" \
  --check-www
```

If a rollback also requires reverting the CFLab Site or registry (rare), that requires separate explicit owner authorization; do not alter shared infrastructure during an application rollback.

### 6c. Preview rollback

Revert the offending commit on `main` (or trigger `preview.yml` against the prior validated commit via `workflow_dispatch`), or use Cloudflare Dashboard → `wasmtastic-preview` → Deployments → **Rollback**. Verify with:
```sh
python3 tools/verify_preview.py --url https://wasmtastic-preview.hmarquardt.workers.dev --commit <prior-sha>
```
Preview rollback never touches DNS, Custom Domains, or production.
