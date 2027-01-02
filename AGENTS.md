# WASMtastic — Engineering & Design Principles (`AGENTS.md`)

Read this file before planning, designing, implementing, or reviewing any work in `hmarquardt/wasmtastic`.

## 1. Core Thesis & Non-Dogmatic Engineering

- **Central thesis:** AI can help us develop workflows that deterministic, portable software can execute repeatedly, without requiring an inference call or cloud service for every operation.
- **WebAssembly is a tool, not dogma.** Prefer plain JavaScript/TypeScript, WebGPU, or an optional edge/native runtime whenever it is simpler, faster, smaller, or more maintainable than WebAssembly.
- **Dual lane without forced excuses:** Support both practical small-business automation and curiosity-driven scientific, creative, and recreational computing. Do not manufacture artificial business justifications for creative experiments.
- **No speculative abstraction.** Build shared modules only where real duplication or clear boundary requirements exist.

## 2. Federated Identity ("Independent Record Label" Model)

WASMtastic operates more like an independent record label than a uniform SaaS suite:

- Each experiment/laboratory owns its own typography, color palette, visual language, information architecture, interaction model, and naming personality.
- The umbrella identity provides recognition, curation, and discoverability — never forced visual uniformity.
- The minimal shared contract across every published experiment covers:
  1. Accessibility (WCAG AA contrast, keyboard navigation, visible focus, `>= 44px` primary targets, responsive `320px–1440px` layouts).
  2. Transparency (honest execution location, network egress, privacy boundaries, AI cost, and known limitations).
  3. Interoperability (clean manifest metadata and optional shared runtime interfaces).
  4. Lightweight navigation back to the parent WASMtastic portal.

## 3. Creative Direction & Anti-Generic Design Mandate

Reject predictable, conservative, AI-generated SaaS aesthetics. Treat the following as suspect defaults rather than mandatory patterns:

- Rounded-card grids
- Centered hero sections
- Purple/blue technology gradients
- Excessive pills and badges
- Decorative icon libraries
- Generic dashboard layouts
- Excessive whitespace without compositional purpose
- `Inter` as the automatic typography choice
- Identical visual systems across unrelated applications

Do not replace conventions with gimmicks. Designs must feel deliberately authored, accessible, responsive, fast, and visually inspected in a real browser at both desktop and mobile widths. Where appropriate, use computationally generated artwork as an authentic part of the identity.

## 4. Honest Measurement & Reproducible Engineering

Every published experiment and benchmark should report, where measurable:

- Execution location (`browser-main`, `browser-worker`, `browser-wasm`, `browser-webgpu`, `edge-worker`, `remote-ai-api`)
- Initialization time (fetch + compile + instantiate + warmup)
- Computational latency (median/p95 across repeated runs)
- WASM and asset download size (transfer vs decoded bytes)
- Memory consumption (exact WASM linear memory; explicitly note when JS heap APIs are unavailable/restricted)
- Network activity and bytes transmitted outside the browser (highlight zero-egress execution honestly)
- AI inference costs (integer micro-USD, distinguishing provider-reported vs estimated cost)
- Browser compatibility and active acceleration tier (SIMD, threads/COI, WebGPU, fallback)
- Comparative baselines against JavaScript, WebGPU, or native execution

Never assume WebAssembly is faster or preferable. Document unfavorable benchmarks, failed approaches, overhead, and platform limitations honestly. Never fabricate test, browser, or performance evidence.

## 5. Universal Web Project Release Standard (Deployable Phases)

Before scaffolding or releasing any deployable public site or web application in Phase 1+, consult the canonical Elastic Banana standard at:

- `hmarquardt/elasticbanana` → `skills/web-project-standard/SKILL.md` (`WPS-01`–`WPS-28`)
- Local path: `/Users/hmarquardt/elasticbanana/skills/web-project-standard/SKILL.md`

Key non-negotiables for deployable phases:

- **Inline SVG favicon (`WPS-01`)** on every HTML page (including 404/utility pages), percent-encoded `data:image/svg+xml,...`, `<= 1024` bytes, no scripts/external refs.
- **Analytics (`WPS-03`, `WPS-04`):** Use only the registered **CFLab Analytics** platform (`https://analytics.aismallbizguru.com`) with an approved `as_...` Site ID (cookieless, `sessionStorage`-only 30m session, DNT + GPC opt-out, inert on localhost/preview/404, clean UTM capture). Never add Google Analytics or third-party trackers without explicit owner authorization.
- **Social cards & metadata (`WPS-05`–`WPS-11`):** Real `1200×630` raster OG/X images, absolute `https://` URLs, canonical URLs, unique titles/descriptions, `robots.txt`, `sitemap.xml`, `noindex` on 404/preview/utility pages.
- **Accessibility & UX (`WPS-12`–`WPS-18`):** 0px horizontal overflow across `320–1440px`, single `<h1>` and strict heading hierarchy, `>= 16px` body text, WCAG AA contrast across all states (including sticky mobile `:hover`), `:focus-visible` rings (`>= 3:1`), `>= 44px` primary targets, honest loading/empty/error/404 states.
- **Security, isolation & gated release (`WPS-19`–`WPS-28`):** Strict CSP and security headers (note per-route `COOP`/`COEP` planning for `SharedArrayBuffer` WASM threads), zero secrets or draft/source leakage in `dist/`, dedicated independent resources, CI `validate` job, gated production deploys (never unapproved local deploys), post-deploy commit-SHA verification, and documented rollback.

## 6. Security, Privacy, Credentials & Cross-Repo Boundaries

- Never embed privileged or owner API keys in frontend bundles, Git history, logs, or screenshots.
- Keep shared AI runtime code, shared non-secret preferences, and isolated credentials strictly separated.
- Prefer BYOK (e.g., OpenRouter OAuth PKCE or manual user-entered key) for browser-first tools; any owner-funded hosted demo must route through a dedicated authenticated/rate-limited server or Worker proxy with hard spend caps.
- Do not make paid AI inference calls without explicit authorization.
- Do not modify sibling repositories (`junkdrawer`, `ledgerhound`, `dead-reckoning`, `elasticbanana`, etc.) or shared Elastic Banana infrastructure (CFLab, BananaGate, LabBox, DNS/Registrar, Route 53) without explicit owner authorization. Read-only inspection is permitted.

## 7. Approval Gates & Git Hygiene

- `main` is the default branch.
- Do not deploy anything without explicit owner approval.
- Do not finalize a software license without explicit owner approval.
- Do not push Phase 0 deliverables beyond the authorized documentation-only bootstrap commit until the owner completes Phase 0 review.
- Never force-push or discard unrelated work.
- Do not create placeholder/fake laboratories merely to populate a homepage; label Phase 0 sample entries explicitly as working concepts/specimens.

## 8. Current Release State & Authoritative References

- Canonical WPS + publishing rules live only in `hmarquardt/elasticbanana` `main` (`skills/web-project-standard/SKILL.md`, `skills/web-project-standard/release-checklist.json`, `skills/publish-where-it-belongs/SKILL.md`, `publishing-registry.json`). Do not maintain drifting copies here.
- Nine browser experiments are live (WT-001–WT-009). WT-009 Media Foundry runs a self-hosted FFmpeg.wasm 0.13.0 single-thread core (GPL-2.0-or-later, 12,153,409 B gzip / 34,716,119 B decoded, SHA-256 verified at build and runtime) in an isolated worker with zero media uploads; CSP adds `media-src 'self' blob: data:` for local preview playback. COEP remains scoped to Constraint Engine.
- Preview Worker: `wasmtastic-preview` (`https://wasmtastic-preview.hmarquardt.workers.dev/`) — permanent isolated preview through `.github/workflows/preview.yml`, always `noindex` with zero analytics.
- Production Worker: `wasmtastic` (`https://wasmtastic.elasticbanana.com/`) — **public alpha**, released only through gated `.github/workflows/production.yml`; `CLOUDFLARE_DEPLOY_ENABLED` remains disabled; never local Wrangler deploys.
- Production custom domains are attached only through an explicitly authorized cutover; normal releases and rollbacks never alter DNS/Custom Domains.
- Authenticated OpenRouter functionality is experimental and not yet live-verified in the public alpha; smoke testing is deferred and no paid inference calls are made without explicit owner authorization and a dedicated capped test key. Zero-cost deterministic workflow execution remains the verified path.
- License: source-available **MITNC-1.0 (MIT + No Claude)**, not OSI-approved open source; see `LICENSE` and `THIRD-PARTY-NOTICES.md`. Preserve third-party attributions.
- CFLab Analytics Site is registered for `wasmtastic.elasticbanana.com`; `CFLAB_ANALYTICS_SITE_ID` is configured as a GitHub Actions variable, never hardcoded into source. Analytics remain inert on preview/localhost/404 and during isolated workflow execution.
- Do not expose Elastic Banana's private `publishing-registry.json` data in this repository or its builds. Release notes/evidence: `docs/13-public-alpha-release.md`; deployment/rollback: `docs/deployment.md`.


## 9. Standing Owner Authorization (2026-12-31)

- WASMtastic is an experimental personal project. Routine improvements, bug fixes, design revisions, and new experiments are **authorized for production deployment following successful CI validation**.
- Do not stop for repeated owner approval. Use the existing authorized CI deployment mechanism: commit and push to `main`, confirm validation passes, then dispatch `.github/workflows/production.yml` with `deploy_production=true` on `main` and verify the live production URL. Keep `CLOUDFLARE_DEPLOY_ENABLED` disabled unless separately changed by the owner.
- Preserve automated quality, accessibility, security, secret-hygiene, and WPS checks on every release.
- Only escalate genuine blockers, new expenses (including paid inference), destructive operations, credential changes, or unrelated infrastructure changes. This standing authorization does not authorize creating accounts/paid services, harvesting credentials, modifying sibling repositories/infrastructure, or automatic social posting.


## 10. Permanent UX, Onboarding & Documentation Standard (2026-12-31)

An experiment is **not complete** merely because its computational functionality works and tests pass. Every new or substantially revised experiment must ship with all of the following, in the page itself (versioned alongside the experiment) and validated by repository checks:

1. **Plain-language purpose and real-world use cases** — manifest fields `plainPurpose`, `whoItHelps`, `youWillLearn` and 2–4 concrete `useCases`; the homepage catalog is outcome-oriented, not engine-name-first.
2. **Runnable demonstration with no prerequisites** — a bundled synthetic demo must work with no account, API key, paid inference or user-supplied files, and must be labelled synthetic.
3. **Consistent guided first experience** — a top-of-page, dismissible `.wt-onboarding` / `data-wt-onboarding` panel (shared styles at `/assets/lib/workbench-kit/onboarding.css`, controller `setupOnboarding` from `@wasmtastic/workbench-kit`) containing:
   - **A. What this does** (one ordinary-language explanation)
   - **B. Why you might use it** (2–3 applications)
   - **C. Try it now** (obvious action that runs a meaningful synthetic demonstration and updates the explanation)
   - **D. What just happened?** (explains the real result after the action, including honest caveats)
   - **E. Try something different** (a second guided action changing a meaningful input and explaining the difference)
   - **F. Use your own data** (accepted inputs, requirements, expected outputs)
   - an accessible `<details id="user-guide">` Level 2 user guide covering task steps, reading results, limits, honest boundaries and troubleshooting.
   Guidance must be dismissible/bypassable for experienced users (session-scoped collapse is sufficient) and must never block the existing workbench.
4. **Contextual help and honest empty/disabled states** — significant controls, selectors, metrics, status labels and disabled actions explain what they control, expected input, output meaning and the prerequisite for disabled controls (`data-wt-context-help` help blocks near the relevant area). Use progressive disclosure for advanced/technical material; avoid decorative text that just restates labels.
5. **Results interpretation** — ordinary-language explanation alongside technical telemetry. Clearly distinguish model confidence from demonstrated accuracy, feasibility from proven optimality, synthetic benchmarks from real-world evidence, local execution from optional remote AI authoring, and successful computation from business/scientific correctness.
6. **Three-level documentation architecture** — website-discoverable: Level 1 Getting Started (`/guide/`), Level 2 per-experiment user guide (`#user-guide` plus `#first-run`), Level 3 Technical Reference (`/reference/` with `/docs/` hub and links to versioned repository records). Do not duplicate the same facts across unrelated files.

**Verification gates:** `tools/build-registry.mjs` requires the UX manifest fields; `tests/portfolio-ux.test.mjs` enforces onboarding structure, help hooks and documentation links across all experiments; preview/production browser verifiers must run fresh-context usability walkthroughs of every experiment and the public guide/docs pages. The homepage must carry substantive editorial narrative (why the project exists, the research question, architecture, honest technology explanation) without requiring navigation to deeper pages. Optional AI remains optional, BYOK/session-scoped, explicitly reviewed, and never required for demonstrations or deterministic replay; no paid inference calls may be made during verification. Preserve each experiment's visual identity.
