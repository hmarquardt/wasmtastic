# WASMtastic Deployment & Rollback Runbook

## 1. Environments

| Environment | Worker Name | Config | Status |
| :--- | :--- | :--- | :--- |
| **Preview** | `wasmtastic-preview` | `wrangler.preview.json` | Active in CI once repository secrets are configured (`noindex, nofollow`, zero analytics, no production bindings) |
| **Production** | *Not created yet* | *Deferred to Milestone 1.4 release review* | **Disabled** — no DNS, no `wasmtastic.elasticbanana.com` route, no CFLab Analytics registration |

## 2. Preview CI Prerequisites (Owner Action Required Once)

On `hmarquardt/wasmtastic` → **Settings → Secrets and variables → Actions**:

1. **Repository Secret:** `CLOUDFLARE_API_TOKEN`
   - Scoped strictly to **Account → Workers Scripts → Edit** on the target Cloudflare account (never a global API key).
2. **Repository Variable (preferred) or Secret:** `CLOUDFLARE_ACCOUNT_ID`
   - Target Cloudflare account ID.

Do **not** deploy from a local Wrangler login as the standard release path. GitHub `main` via `.github/workflows/preview.yml` is the single authoritative preview deployment path.

## 3. Preview Safety Invariants

Every preview response emitted by `worker/index.mjs` enforces:
- `X-Robots-Tag: noindex, nofollow` + `<meta name="robots" content="noindex, nofollow">` + `/robots.txt` (`Disallow: /`)
- Strict `Content-Security-Policy` allowing `'self'`, `'wasm-unsafe-eval'` (for real WebAssembly execution without JS `eval`), and `img-src 'self' data:` — **zero external font CDNs and zero analytics origins**
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Strict-Transport-Security: max-age=31536000`
- `Cache-Control: no-store` on `/version.json` and `/registry.json`
- Zero production secrets, zero production bindings, zero databases, zero paid inference

## 4. Verification

After every preview deployment, `.github/workflows/preview.yml` runs:

```sh
python tools/verify_preview.py --url "$PREVIEW_URL" --commit "$GITHUB_SHA"
```

Checks HTTP `200` on `/`, HTTP `404` on unknown routes, exact commit SHA in `/version.json`, `1200×630` PNG `/assets/og-wasmtastic.png`, `/robots.txt`, live security headers, zero analytics references, inline SVG favicon, `<h1>`/heading hierarchy, WCAG AA contrast, `0px` overflow (`320–1440px`), `>= 44px` mobile targets, and live execution of the 44-byte inline WebAssembly kernel.

## 5. Rollback Procedure (Non-Destructive)

To roll back `wasmtastic-preview` to an earlier validated revision:

1. **Preferred (Git-authoritative):** Revert the offending commit(s) on `main` (or trigger `preview.yml` against the prior validated commit via `workflow_dispatch`), so Worker code and static assets roll back atomically together.
2. **Immediate Cloudflare rollback (break-glass):** In Cloudflare Dashboard → Workers & Pages → `wasmtastic-preview` → Deployments → **Rollback** to the prior verified Worker version (or `npx wrangler rollback --config wrangler.preview.json`).
3. Verify the rolled-back preview with `python tools/verify_preview.py --url "$PREVIEW_URL" --commit <prior-sha>`.
4. Preview rollback never touches DNS, Custom Domains, or shared Elastic Banana Workers.
