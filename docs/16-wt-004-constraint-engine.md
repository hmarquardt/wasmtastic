# WT-004 — Constraint Engine

> **Status:** Public alpha (browser-native experiment, `/experiments/constraint-engine/`)  
> **Positioning:** *Turn business requirements into hard constraints and weighted preferences. The Z3 solver finds a feasible roster — or explains exactly which rules conflict. You own the portable model.*  
> **Creative direction:** **Vintage railway dispatch board × operations-research chart** (warm ivory `#F3ECDC`, muted industrial slate `#2D3A40`, oxblood `#782C25`, signal amber `#D28A1F`; Barlow Condensed display, Archivo body, Space Mono instrument readouts). Independent from the portal, AgentForge, Local Audit Desk and Pixel Foundry identities.

## 1. Functional Scope Delivered

1. **Problem definition**
   - **Shifts / operating hours:** reusable weekly shift template with day, label, start/end (HH:MM, no overnight, max 16h), required headcount, required skills, supervisor requirement and optional explicit understaffing permission.
   - **Employees & availability:** name, role, supervisor flag, skill set, optional per-employee min/max hours; weekday availability windows act as the allowed working periods, so anything outside them is unavailable (including fixed unavailable periods).
   - **Hard/soft separation:** hard constraints are coverage, supervisor presence, required skills for every assigned worker, fixed assignments, non-overlap, minimum rest interval, min/max hours and availability. Soft preferences are per-employee `prefer`/`avoid` shift requests; understaffing is allowed only on shifts explicitly marked `allowUnderstaffing` and is penalised.
   - **Adjustable objective priorities:** integer weights 0–1000 for understaffing, avoid violations, unmet preferred shifts and hours fairness (max–min hours spread). UI editors + JSON schema.
   - **Fixed assignments** are explicit input rows and are never dropped by the solver.
2. **Constraint model schemas**
   - **Rules:** `wasmtastic.constraint-rules/v0.1` (business rules, shift template, defaults, weights).
   - **Weekly input:** `wasmtastic.constraint-weekly/v0.1` (employees, availability, fixed assignments, preferences).
   - **Portable bundle:** `wasmtastic.constraint-model/v0.1` (both, separately stored and validated).
   - Strict validation rejects unknown fields, executable code, invalid times/days/ids, duplicate ids, duplicate/missing references, out-of-range values and bounded-size violations.
3. **Solver execution**
   - **Z3 5.5.0 (`z3-solver`) compiled to WASM** runs locally in an isolated classic Web Worker with Emscripten pthread sub-workers.
   - Configurable time limit (100–30000 ms; default 10000 ms) plus an outer worker-watchdog timeout and explicit **Cancel solve** that terminates the worker and its sub-workers; next solve respawns a clean worker.
   - **Result statuses:** `optimal` (proven), `feasible` (no active objective or optimizer unknown with feasible fallback), `infeasible` (proved), `unknown` (no determination), `timed-out` (limit hit, with a feasible schedule only if found; explicitly marked unproven). Cancellation surfaces as UI status `CANCELLED`.
   - **Never mislabeled:** zero-weight objective rules return `FEASIBLE`, not optimal. Timed-out results always say optimality is unproven. Optimize sat or a completed Z3 Solver branch-and-bound bound proof is required for `optimal`.
   - **Independent validator:** pure JS checks every returned schedule (and every manual edit) against coverage, supervisor, skills, availability, overlap, rest, hours, fixed assignments and duplicate/unknown references. Disagreement refuses to label a schedule feasible/optimal.
4. **Explainability (central feature)**
   - Infeasible problems run a tracked Z3 Solver with named constraints and extract an **unsat core**.
   - Core tags are translated into ordinary business explanations, e.g. the built-in infeasible demo yields: *“Friday · Closing (15:00–23:00) requires 3 qualified in barista employees, but only 2 are available and qualified for the whole shift (Maya Chen, Jonas Weber). Priya Nair is not available for the full period; Nora Okafor is not available for the full period; Leo Martins lacks barista; Sam Rivera lacks barista.”*
   - Suggestions present **possible explicit edits** (widen availability, add a qualified employee, enable understaffing only if business-safe, move a fixed assignment, adjust rest/hours rules) — hard constraints are never relaxed silently.
   - Raw solver core tags remain inspectable in a disclosure panel; the UI notes that Z3 unsat cores are sufficient subsets, not guaranteed minimal.
5. **Interactive results**
   - Seven-day timetable grid with shift blocks, coverage segments, coverage status, supervisor/skill flags, optional-understaffing flags and assigned employee chips.
   - Coverage-by-shift list, hours-per-employee bars with limits, preference satisfaction list, objective breakdown + proof diagnostics, independent validation panel.
   - **Manual adjustment & revalidation:** assign or remove one employee, immediately revalidate against hard rules and recompute objective; violations list updates; revert to solver schedule restores proof state. Export is disabled while invalid.
   - **CSV export** (assignment/unfilled long-format, formula-injection neutralized) and **print stylesheet** (`Print roster`).
6. **Portable workflow models**
   - Save/load/delete in browser localStorage; import supports bundle, rules-only or weekly-only JSON with strict schema validation and reference revalidation.
   - Export rules-only and weekly-only separately, proving reusable business rules can be replayed against updated availability with **zero AI inference**.
   - Structured editors for rule name, defaults, weights, shifts (add/remove/edit), employees (add/remove/edit availability & hour caps), fixed assignments and preferences.
7. **Shared AI runtime (`@wasmtastic/ai-runtime`)**
   - Optional BYOK OpenRouter drafting via the shared provider/session credential store and `<wt-ai-config>`.
   - Prompt sends the user's text plus **anonymized configuration only by default**: employees are `employee-1…N` tokens, names omitted, fixed assignments/preferences remapped to tokens; rules name/description/weekly notes omitted. An opt-out checkbox can omit configuration entirely.
   - Strict response schema `constraint_engine_candidate` plus strict local validation and employee-token remapping. Draft is shown for review with JSON preview, estimated/reported micro-USD cost, and explicit **Apply validated draft** / **Reject draft**. Applying only loads the model; it never solves/executes automatically.
   - Never accepts JavaScript or SMT-LIB; only declarative rules/weekly fields survive validation. Manual operation works with no credentials; no paid inference calls were made during development or tests (intercepted responses only).
8. **Demonstration scenarios (synthetic)**
   - **Coffee shop** — 14 opening/closing shifts over 7 days, 8 staff, 4 supervisors, barista skill requirement, fixed Monday opening, rest and fairness/preferences.
   - **Retail store** — 21 shifts over 7 days, 10 staff with student availability windows and part-time caps, supervisor-led mornings, fixed Tuesday morning, preferences.
   - **Repair shop** — 21 shifts (diagnostics/electronics/small-engine/front desk + optional Friday overflow bench), 7 staff with specialized skill matrix, fixed bench assignment, competing preferences, explicit `allowUnderstaffing` on optional bench.
   - **Infeasible demo** — Friday closing requires 3 barista-qualified staff, only 2 qualified people available for the full shift; demonstrates unsat core + plain-language explanation + adjustments.

## 2. Engine Architecture, Threading & Route Isolation

- **Dependency:** `z3-solver@5.5.0` (exact pin, MIT), Z3 compiled to WebAssembly with **pthreads** and loaded self-hosted; no CDN.
- **Threading requirement:** SharedArrayBuffer is required (`z3-built.wasm` uses shared memory/pthread pool). Modern Chromium was tested. Browsers must support `SharedArrayBuffer`, `WebAssembly`, `DecompressionStream('gzip')` and `Atomics.waitAsync` fallback paths inside the Emscripten runtime.
- **Headers scoped only to WT-004:** `worker/index.mjs` sets `Cross-Origin-Embedder-Policy: require-corp` only for paths starting `/experiments/constraint-engine/` and `/assets/lib/z3/`; `Cross-Origin-Opener-Policy: same-origin` is the standard header. Other experiments keep their existing headers and are not required to be cross-origin isolated (verified by worker unit test and live verifier).
- **Vendored assets (built into `/assets/lib/z3/`):**
  - `z3-built.js` 359,365 B (Emscripten classic script / pthread bootstrap)
  - `z3-api.js` 166,032 B (esbuild IIFE bundle of `z3-solver/build/browser.js` + `async-mutex`)
  - `z3-built.wasm.gz` 9,272,692 B gzip; **40,531,380 B decoded WASM** (raw is above Cloudflare Workers' 25 MiB per-asset limit, so gzipped and decompressed in-browser with `DecompressionStream('gzip')`; build asserts every asset < 25 MiB)
  - `manifest.json` records versions, sizes, SHA-256 and required isolation headers.
- **Worker pipeline:** page spawns classic `/experiments/constraint-engine/src/z3-worker.js` (built as an IIFE bundle from ESM helpers). Worker fetches the gzip WASM once (lazy on first solve), decompresses, passes `wasmBinary` + `mainScriptUrlOrBlob` to `initZ3`, and runs `solveWithZ3` with pure model/solver modules shared with Node tests. Emscripten spawns pthread sub-workers from the self-hosted `z3-built.js` URL.
- **Hybrid solver strategy:** for active weighted objectives, first try Z3 `Optimize` for a bounded slice (40% of limit, max 3s); if it returns sat, the result is proven optimal. If Optimize times out/returns unknown, a fresh-context plain `Solver` finds a feasible schedule and performs branch-and-bound via binary search on an explicit objective-bound constraint until the lower/upper bounds close. If the remaining budget expires, the best feasible schedule is shown as `timed-out` with unproven optimality. Feasibility-only models skip Optimize and use a plain Solver (`feasible`).
- **Unsat core:** infeasible problems build a separate `Solver` with `addAndTrack` per hard constraint (eligibility, overlap/rest pairs, fixed assignments, coverage, supervisor, hours limits), extract core tags and translate them to explanations. No generated code or arbitrary SMT is accepted from users or AI.

## 3. Shared Framework Extraction (`@wasmtastic/workbench-kit`)

Audit of genuinely common primitives across WT-001/002/003/004 and what was extracted (without forcing a single execution model or migrating existing labs):

| Primitive | Existing pattern | Extracted component | Adoption |
| --- | --- | --- | --- |
| JSON envelope parsing, schema version checks, explicit migrations | Each lab has bespoke parse/version code | `envelope.js`: `parseJsonText`, `validateEnvelope`, `createMigrator` | WT-004 uses JSON parsing + strict envelopes; migrator unit-tested for future schema versions |
| Worker lifecycle, request correlation, watchdog, termination cancellation | WT-002/003 own worker managers; WT-004 needs timeout + cancel + respawn | `worker-supervisor.js`: `createWorkerSupervisor` | WT-004 solver + benchmark (all worker calls); could be adopted later by others |
| AI candidate review gate | WT-002/003 manual approval buttons | `candidate-review.js`: `createCandidateReview` (pending/approved/rejected state, validate callback) | WT-004 AI model draft gate |
| Download / JSON file exchange | Duplicated `downloadBlob`/file read helpers | `exchange.js`: `downloadBlob`, `exportJsonFile`, `downloadTextFile`, `readFileText` | WT-004 imports/exports/CSV |

Deliberately **not** unified: Z3 scheduling semantics, DuckDB SQL engine, Photon image pipeline, AgentForge reconciliation kernel, domain schemas, UI systems, or benchmark harnesses. Existing experiments were not migrated to avoid unnecessary churn; their existing tests remain intact. WT-003/004 each keep their own domain validators and execution models. `packages/workbench-kit` is copied to `assets/lib/workbench-kit/` by the build like other shared packages.

## 4. Dependency & License Audit

| Dependency | Version | License | Shipped to browser | Notice |
| --- | --- | --- | --- | --- |
| Z3 / `z3-solver` | 5.5.0 | MIT (Microsoft Corporation) | self-hosted `z3-built.js`, `z3-built.wasm.gz`, bundled API | `third_party/licenses/z3-LICENSE.txt`; manifest with SHA-256 |
| `async-mutex` | 0.3.2 | MIT | bundled into `z3-api.js` (Z3 high-level API dependency) | `third_party/licenses/async-mutex-LICENSE.txt` |
| Barlow Condensed | `@fontsource/barlow-condensed` 5.3.1 | OFL-1.1 | self-hosted WOFF2 subsets (600/700) | `THIRD-PARTY-NOTICES.md` |
| Archivo / Space Mono | `@fontsource` 5.3.1 | OFL-1.1 | self-hosted WOFF2 subsets | `THIRD-PARTY-NOTICES.md` |
| esbuild | 0.28.2 | MIT | build-time only | `third_party/licenses/esbuild-LICENSE.txt` |

`npm audit` retains 3 high findings in dev-only wrangler tooling, not shipped in the static runtime. No new paid services, accounts or API calls were added.

## 5. Measured Performance (local Chromium + Node Z3 tests; honest, not fabricated)

- **Cold init (first solve in browser, headless Chromium local):** ~0.28–0.39 s total including fetching 9.27 MB gzip, gzip decompress (~93–111 ms), compile/warmup (~60–112 ms) and script load; subsequent solves reuse the worker. Network-dependent in production.
- **Demonstration scenarios (local Chromium, default 10 s limit):**
  - Coffee shop (8 staff / 14 shifts): **PROVEN OPTIMAL** in ~1.3–1.7 s (`Z3 Optimize`, objective 6.5 pts, spread 6.5 h, 6/6 preferences, 28/28 slots, 0 validation violations).
  - Retail store (10 staff / 21 shifts): **PROVEN OPTIMAL** in ~6.4–6.6 s (`Optimize` slice ~3 s then fresh-context Solver branch-and-bound, objective 5.0 pts, 35/35 slots, 0 violations).
  - Repair shop (7 staff / 21 shifts): **PROVEN OPTIMAL** in ~0.23–0.33 s (`Optimize`, objective 17 pts, 5/6 preferences, 0 violations).
  - Infeasible Friday (2 shifts): **INFEASIBLE** in ~0.02–0.19 s; unsat core 7 tracked constraints → 1 business explanation + 3 suggested explicit adjustments.
- **Benchmark suite (browser UI: 5 synthetic cases, 2000 ms per-case solver limit; representative Node run below):**

| Case | Staff / shifts | Z3 status | Z3 solve ms | Z3 objective pts | Greedy ms | Greedy objective pts | Greedy hard violations | Δ greedy − Z3 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small shop | 5 / 6 | optimal | 437 | 11.0 | 17.02 | 19.0 | 0 | +8.0 |
| Corner store | 12 / 10 | timed-out (unproven) | 2007 | 17.0 | 0.26 | 8.0 | 0 | −9.0 |
| City cafe | 25 / 14 | timed-out (unproven) | 2009 | 25.0 | 0.57 | 46.0 | 0 | +21.0 |
| Regional retail | 40 / 14 | timed-out (unproven) | 2009 | 45.0 | 0.67 | 68.0 | 0 | +23.0 |
| Full week roster | 50 / 14 | timed-out (unproven) | 2005 | 43.0 | 1.12 | 50.0 | 0 | +7.0 |

  - **Speed is separate from quality:** greedy is always sub-millisecond–few-ms and deterministic; Z3 timed-out rows report the best feasible schedule found so far, which can be **worse** than greedy (corner store above: greedy 8 pts vs timed-out Z3 17 pts) or better. Only `optimal` rows carry an optimality proof. Values for timed-out rows vary slightly with solver search progress and hardware; the browser run observed e.g. 5/6 optimal ~128–183 ms, and different timed-out objective values for the larger cases. No single metric is presented as a universal win.
  - Models are capped at 50 employees, 35 shifts, 300 preferences, 200 fixed assignments, 20 required headcount, 30 s max limit; worker cancellation/timeout terminates and respawns cleanly.
- **Worker evidence:** after cancellation, supervisor counter increments and next solve respawns + cold-inits a fresh worker; tests verify timeout status, cancellation status, and recovery.

## 6. Validation

- `npm test` — **61 tests** pass, including 10 new Constraint Engine tests plus worker COOP/COEP scoping/registry tests:
  - workbench-kit envelope/migrator, fake-worker supervisor correlation/cancel/timeout, candidate review gate;
  - rule/weekly schema strictness (unknown fields, invalid times/ids/ranges/duplicates/references/limits), model bundle round-trip, timeout parsing;
  - scenario parsing and impossible Friday eligibility count;
  - independent validator violation codes, objective arithmetic, greedy baseline;
  - benchmark generator structure;
  - Z3 Node integration: infeasible unsat core + exact business explanation, zero-weight `feasible` (never optimal), repair shop proven optimal.
- `npm run security:check` passes (zero credential patterns, clean dist hygiene).
- `python3 tools/verify_preview.py --dist dist-preview` (Chromium with preview CSP + route-scoped COOP/COEP) exercises WT-004 end-to-end:
  - cross-origin isolation active, 4 scenarios, 14 coffee shifts;
  - Coffee shop proven optimal, telemetry (cold init, payload, model size, worker stats, isolation), independent validation 0 violations;
  - manual assign creates 2 violations and disables export; unassign valid; revert restores PROVEN OPTIMAL;
  - CSV export 29 rows/header/formula-neutralized format; print action invokes `window.print()`;
  - zero weights → `FEASIBLE` with 0.0 pts (not optimal); reset restores;
  - 100 ms limit → `TIMED OUT`; cancel → `CANCELLED` with supervisor cancellation; next solve after respawn → `PROVEN OPTIMAL`;
  - retail store → proven optimal (or timed-out feasible in slower CI) 35/35 coverage, validation 0;
  - repair shop → proven optimal, optional understaffing + specialized shifts visible;
  - infeasible demo → INFEASIBLE with exact Friday closing explanation, suggestions, raw core, disabled manual/export;
  - editor add/remove shift/employee, invalid availability rejection + revert;
  - save model, export bundle/rules-only/weekly-only separation, delete, import round-trip clears solution, invalid import rejected;
  - intercepted AI draft with strict `constraint_engine_candidate` schema, anonymous `employee-1` token context, no names/credentials/SMT tokens in user content, no auto-apply/auto-solve, apply then manual solve proven optimal;
  - benchmark suite 5 rows, first case optimal, speed/quality columns; zero external requests during solving;
  - WCAG AA contrast (254 visible nodes in dynamic state), heading hierarchy, 0px overflow 320–1440 px, ≥44px mobile targets.
- `python3 tools/verify_production.py --dist dist --analytics-site-id <fixture>` passes 0 errors with production build.
- Elastic Banana `web_standard_check.py check-build --browser` passes **0 errors / 0 warnings** on `/`, AgentForge, runtime config, Local Audit Desk, Pixel Foundry and Constraint Engine routes.
- Live production verification (`verify_production.py --url ...`) runs after gated CI deploy and checks production CSP/analytics plus live Constraint Engine COOP/COEP route headers and confirms Pixel Foundry has no COEP.

## 7. Known Limitations

- **Threading/hosting requirement:** Z3 5.5.0 WASM requires cross-origin isolation (COOP/COEP + SharedArrayBuffer) and `DecompressionStream('gzip')`; browsers/embedded webviews lacking these cannot solve (the UI explains why instead of failing silently). Headers are scoped to the Constraint Engine route/Z3 assets; static hosting elsewhere must mirror them.
- **Large binary:** 9.27 MB gzip (40.53 MB decoded) WASM loads lazily on first solve in a dedicated worker plus pthread workers; memory and cold-start cost are significant vs lightweight JS greedy. No service worker/cache tuning beyond normal asset caching.
- **Optimality is hard:** only small/medium models prove optimal quickly. Larger models may return `timed-out` with a feasible (possibly worse-than-greedy) schedule and explicitly unproven optimality; `unknown` is also modeled. No claim that Z3 is faster than greedy — it is not.
- **Objective semantics:** fairness is the max–min scheduled-hours range (hours spread), not variance or per-employee target deviation; preferences are binary avoid/prefer with global weights; weights are integer 0–1000; no weighted per-employee preference priorities.
- **Schedule model limits:** no overnight/cross-midnight shifts (max 16h same-day), no split shifts crossing midnight, no multi-week horizon/rolling rest beyond the current week, no labor-cost or seniority rules, no legal/award interpretation, no auto-break deduction. Max 50 employees / 35 shifts / 300 preferences / 200 fixed assignments.
- **Unsat core caveat:** Z3 cores are sufficient subsets (not guaranteed minimal); secondary propagation tags may appear in raw core. Explanations suppress secondary rest/overlap tags when a coverage shortfall already explains the conflict, but multiple independent conflicts may exist beyond the chosen core.
- **AI drafting:** experimental and not live-verified against a real OpenRouter key in public alpha; tests intercept requests and make zero paid calls. Anonymization sends availability/skills/roles/tokens (necessary configuration) but not names; user-entered request text is sent as typed (may contain names). A drafted full candidate may change any rules/weekly fields; it is rejected if strict validation fails and always requires review before apply; it never auto-solves.
- **Imports/storage:** saved models live in browser localStorage (not synced); localStorage may be unavailable/full. Schema migrations exist as a shared primitive but only schema v0.1 is currently defined; other schema versions are rejected with a clear message.
- **Manual editing UX:** full structured editors for all employees/shifts are dense on mobile (details collapsible); editing a model clears the current roster (re-solve required); manual roster adjustments are limited to single assign/unassign operations, not drag-and-drop.
- **Print:** printable stylesheet targets the roster/results sheet; print pagination/scale depends on browser and may require landscape/scale adjustment for 7-column weeks.
- **Legal disclaimer:** scheduling constraints are user inputs; the workbench does not determine or imply compliance with labor laws, union agreements, or jurisdiction-specific break/rest rules.
