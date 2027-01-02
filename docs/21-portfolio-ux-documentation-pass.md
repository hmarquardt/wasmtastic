# Portfolio-wide Usability & Documentation Pass (2026-12-31)

> **Scope:** All eight public-alpha experiments (WT-001–WT-008) plus the WASMtastic portal.  
> **Guardrails:** No WT-009, no new experiments, no paid inference calls, no automatic social posting, existing computational functionality/visual identities/privacy boundaries preserved. (Historical pass: WT-009 and the follow-up refinements are recorded in `docs/22-wt-009-media-foundry.md`.)

## 1. Objectives

A first-time visitor with no background in WebAssembly, programming or AI workflow automation should be able to:

1. Understand why WASMtastic exists and what question it explores.
2. Find an experiment relevant to their interests by outcome rather than engine name.
3. Understand what an experiment does in ordinary language.
4. Complete a meaningful first experiment without an account, API key, paid inference or user-supplied files.
5. Interpret the actual result alongside existing technical telemetry.
6. Discover how to apply the same tool to their own work, and where deeper documentation lives.

## 2. Homepage editorial & catalog

- Retained the established Direction C visual identity (charcoal, phosphor, ivory, amber/copper, live WASM probe, cellular automaton panel) while rewriting the introduction for a general audience.
- Added plain-language explanation of four core ideas: software running in the browser, local processing without uploads, optional AI authoring once rather than per run, and saving/inspecting/reusing workflows.
- Added a plain-language explanation of **WebAssembly** with an explicit comparison table for **JavaScript**, **WebAssembly**, **WebGPU** and **optional AI** — including what each does *not* guarantee (WASM is not automatically faster, private or offline).
- Added an architectural illustration (accessible inline SVG with title/description) showing optional AI authoring → validated declarative workflow/recipe → browser-native execution engines + local data → human review → reusable outputs/receipts.
- Added a substantial editorial narrative on the research question and six organising ideas (browser platform, AI-assisted authoring vs repeated inference, ownership/portability, composable verifiable capabilities, honest experimentation, practical automation + open curiosity), using Flow Foundry as concrete evidence of the transition from separate experiments to composable workflows.
- Added a dedicated deeper **Vision & Architecture** page (`/vision/`).
- Rewrote the catalog cards to answer: *What can I do with this? Who is it for? What will I learn? Example use.* Each manifest now declares `plainPurpose`, `whoItHelps`, `youWillLearn` and 2–4 `useCases`; `tools/build-registry.mjs` validates these fields and the SSR/client catalog render them.

## 3. Public documentation architecture

| Level | Purpose | Location |
| --- | --- | --- |
| **1 — Getting Started** | Plain-language introduction, WebAssembly vs JS/WebGPU/AI, local vs cloud, optional AI/BYOK, saved workflows/recipes, privacy/downloads, experiment chooser, first-run instructions, honest results interpretation | `/guide/` (`site/guide/index.html`) |
| **2 — User Guides** | Task-oriented steps, inputs, outputs, reading results, limits, troubleshooting | Versioned inside each experiment as `<details id="user-guide">`, linked from each page and `/docs/` |
| **3 — Technical Reference** | Engines, assets, licenses, capability contracts, security/network boundaries, reproducibility/benchmark methodology, limits, links to deeper repository records | `/reference/` (`site/reference/index.html`) plus existing `docs/` release records |
| **Hub & Vision** | Discoverability and research agenda | `/docs/`, `/vision/` |
| **Permanent rule** | Future experiments must ship the same pattern | `AGENTS.md` §10 + `tests/portfolio-ux.test.mjs` + registry validation |

## 4. Consistent guided first experience (all 8 labs)

Shared component:

- `packages/workbench-kit/src/onboarding.js` (`setupOnboarding`, `waitForCondition`), exported from `@wasmtastic/workbench-kit`.
- `packages/workbench-kit/src/onboarding.css` with per-lab colour variables preserving each visual identity.

Every experiment begins with a dismissible panel containing:

- **A. What this does** — one ordinary-language explanation.
- **B. Why you might use it** — three concrete applications.
- **C. Try it now** — one button runs a real synthetic demonstration locally (no login/key/files).
- **D. What just happened?** — populated after the demo with actual numbers and plain-language interpretation plus honest caveat (e.g., "proof checks arithmetic, not invoice legitimacy").
- **E. Try something different** — second guided action changing a meaningful input and explaining the difference.
- **F. Use your own data** — accepted inputs, outputs and boundaries.
- **Level 2 User Guide** in an accessible `<details id="user-guide">`.
- Documentation links (`/guide/`, `/docs/`, `/reference/`, `/vision/`) and a **Hide guidance / Show guidance** toggle persisted for the browser session only. Guidance is never mandatory.

Experiment-specific walkthroughs implemented:

| Lab | Try it now | Variation |
| --- | --- | --- |
| AgentForge | Run synthetic Q1 reconciliation; explain statuses, totals, exceptions, invariant proof caveat | Lower tolerance to $1.00; re-run and explain Northwind moving from VAR_OK to VAR_FLAG |
| Local Audit Desk | Load demo workspace and run monthly gross-margin SQL; explain SELECT/FROM/GROUP BY/SUM and grouped columns | Run inventory-discrepancy example; explain WHERE variance + reorder logic |
| Pixel Foundry | Process demo batch with E-commerce recipe; explain original/output sizes, compression, preview vs batch | Switch to Social publishing recipe; explain 4:5 crop/pad/watermark/JPEG trade-offs |
| Constraint Engine | Solve coffee-shop roster; explain proven optimal vs feasible, coverage, validation | Solve impossible Friday; explain unsat core and hard-constraint conflict without silent relaxation |
| Emergence Lab | Capture Garden of Plenty baseline, switch to The Drought, capture second run; explain organisms/resources/traits/charts and why one run is one sample | Run The Great Extinction at accelerated pacing; capture shock event and compare |
| Paper Signal | Open synthetic native PDF invoice, edit vendor value, approve, export JSON; explain source evidence, confidence vs accuracy, local boundary | Approve total as well; explain flattened redaction export (removes text layer/fonts/metadata) and inspect before sharing |
| Flow Foundry | Run full 8-node AP workflow, pause at human approval, approve synthetic packet, complete branches/export; explain receipt, egress 0 B, inference 0 | Load TerraScope → Local Audit SQL template; explain typed transfers and 5-row SQL summary |
| TerraScope | Classify 26 synthetic customers into 4 territories; explain map/table result, unmatched gaps, ground truth, projection caveat | Load waterway proximity scenario and run nearest distances; explain local metric projection and ground truth checks |

## 5. Contextual help & results interpretation

- Added at least two contextual help blocks per experiment (`data-wt-context-help`) near ambiguous inputs, results, status badges and disabled controls, covering what controls/settings change, what outputs mean and prerequisites for disabled actions.
- Added shared honest-results principles in `/guide/` and each lab user guide: model confidence ≠ accuracy; feasibility ≠ proven optimality; synthetic benchmarks ≠ real-world evidence; local execution ≠ zero downloads; successful computation ≠ business/scientific correctness.
- Progressive disclosure via `<details>` for user guides, receipts, advanced controls, benchmarks and technical boundaries; existing technical telemetry preserved.

## 6. Verification

- `npm test` — **104 tests**, including new `tests/portfolio-ux.test.mjs` enforcing manifest UX fields, onboarding structure/hooks, documentation architecture, homepage narrative and permanent AGENTS standard; all prior tests pass.
- `npm run security:check` — passes.
- Preview and production browser verifiers extended with a **fresh-context usability suite**:
  - New clean browser context (no credentials, saves or prior state) for each experiment; clicks Try it now and variation, requires both to complete with substantive result explanation, verifies dismiss/reopen, contrast while guidance is visible, 390px mobile overflow and zero external requests/errors.
  - Portfolio/docs pages: checks homepage narrative/cards/architecture SVG, `/guide/` coverage + links to all eight labs, `/docs/` links to all eight user guides/walkthroughs and `/reference/`, `/vision/` research narrative, `/reference/` technical coverage; contrast and 320–1440px overflow.
  - Production checks verify noindex removal, CFLab analytics tag, canonical/OG metadata and sitemap inclusion for `/guide/`, `/docs/`, `/vision/`, `/reference/`.
- WPS `web_standard_check.py check-build --browser` executed across `/` plus docs pages and all eight experiment routes; no errors/warnings.
- No paid AI inference calls are made; optional AI continues to be verified by intercepted requests only.

## 7. Honest Limits

- Guides explain synthetic demonstrations; they do not turn demos into production accounting, legal, ecological or geospatial advice.
- AI drafting remains experimental and not live-verified with a real provider key in the public alpha.
- New documentation pages intentionally link to repository records for deep engineering history rather than duplicating them in the site build.
- Browser verification exercises Chromium; cross-browser behavior is not guaranteed by these checks.
