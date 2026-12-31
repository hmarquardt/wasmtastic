# WT-005 — Emergence Lab

> **Status:** Public alpha (browser-native experiment, `/experiments/emergence-lab/`)  
> **Lane:** Science & Creative Computing  
> **Positioning:** *A living artificial-life notebook. Simple organisms compete for regenerating food, reproduce with inherited variation and leave emergent ecologies behind.*  
> **Creative direction:** **Naturalist's field notebook × fluorescence microscopy × contemporary scientific publishing** — warm paper `#F2EAD9` / `#FBF7EE` with a deep charcoal `#0C1314` simulation plate, bioluminescent teal `#2FE0C2`, violet `#A78BFA`, amber `#F4B860` and coral `#FF7A6B`; Cormorant Garamond display/italic, IBM Plex Sans body, Space Mono data. Independent from every earlier WASMtastic lab.

## 1. Model & Core Simulation

The simulation runs in a dedicated module Web Worker using a **Rust/WASM core** (`emergence_core.wasm`, 46,410 bytes, ABI 1, SHA-256 `250c0b8d14f9d6c5…`). Rendering is separate on the main thread (Canvas 2D). Fixed timestep = 1 tick; telemetry sampled every 10 fixed steps; base playback = 60 ticks/s × user speed multiplier (1×, 2×, 4×, 8×, 16×).

- **World:** toroidal 2D habitat (256–1024 units; default 512), resource grid 32–128² (default 64²), capacity 1.0 food per cell. Resource distribution: uniform, seeded clustered patches, or three separated fertile islands with barren channels.
- **Resources:** initial abundance fraction (0–1) and per-tick regeneration with spatial/time variability (`sin` phase field); resource shocks at exact steps multiply standing food and permanently adjust regeneration; optional linear regeneration ramp (`regenRamp`).
- **Organisms (SoA arrays in Rust):** position, heading, energy budget (max 160), unique ID, lineage root ID, generation, age, reproduction cooldown, and four heritable traits:
  - **Speed** (0.15–3.0 units/tick) — movement cost grows with speed².
  - **Sensing range** (0–140 units) — 16-direction × 2-radii chemotaxis sampling; sensing cost grows with range².
  - **Metabolism** (0.35–2.20×) — scales both energy gained per unit food and all metabolic costs (trade-off between extraction and burn).
  - **Reproductive investment** (0–1) — raises reproduction threshold and the fraction of parent energy invested in each offspring (fewer, larger offspring vs smaller, more frequent offspring).
- **Energy & death:** eating `min(food, 0.15)` from the occupied cell yields `eaten × 4.5 × (0.5 + 0.5×metabolism)` energy; step cost = `(0.035 + 0.028×speed² + 0.000016×sense²) × (0.5 + 0.5×metabolism)`. Reproduction costs 4.0 energy plus the offspring share; maturity age 30 ticks; cooldown 25 ticks; death by starvation (energy ≤ 0) or age > lifespan. Extinction stops the run and is logged as an event.
- **Mutation & bounds:** each trait mutates independently with configured probability and magnitude (proportional to its trait range), clamped to trait bounds. No scripted fitness function, fitness ranking or predetermined outcome exists; selection emerges only from local energy/movement/sensing/reproduction rules and seeded variation.
- **Population bounds:** scenario ceiling 50–2048 with hard core cap 2048; initial population 5–400; lifespan 100–5000; max 8 environmental events; max 35? no — scenario validation bounds: world size 256–1024, grid 32–128, mutation magnitude ≤ 0.5, regen rate ≤ 0.05, events ≤ 8.

### Presets (all synthetic; outcomes depend on seed & settings)

1. **Garden of Plenty** — uniform abundant resources, gentle variability; baseline growth, drift and lineage turnover. Default auto-running simulation.
2. **The Drought** — regeneration ramp from 1.0 to 0.12 between steps 160 and 1400; in the shipped seed the population develops, then declines and eventually goes extinct (~3500 ticks).
3. **Island Hopping** — three separated fertile islands with barren gaps; lineages diverge and subpopulations can cross gaps at an energy cost.
4. **Evolutionary Pressure** — scarce clustered patch resources, wide initial trait distributions and higher mutation; speed/sensing/metabolism/strategy competition.
5. **The Great Extinction** — at step 450 standing food is multiplied by 0.04 and regeneration by 0.25; population peaks then bottlenecks and declines/recover according to its own dynamics.

## 2. Interactive Laboratory & Visualization

- **Live Canvas 2D field:** deep-charcoal microscopy plate with smooth amber food substrate, bioluminescent organism bodies + halos, toroidal graticule, selected-organism ring and sensing radius. **Pan** by drag, **zoom** by wheel or Zoom ± buttons (0.6–8×), **Fit field**, click an organism to inspect. Keyboard: arrows pan, +/− zoom, 0 resets.
- **Overlays:** color organisms by lineage, energy, speed, sensing range, metabolism or reproductive strategy; optional sensing radii for all organisms; selected organism always shows its sensing radius. Live legend/notes update per mode.
- **Playback:** Pause/Resume, Step +1, Restart run, Apply & restart, speed 1×/2×/4×/8×/16×.
- **Specimen inspector:** live energy bar, lineage, generation, age, position and trait bars for the selected organism; remembers last observed values if it dies.
- **Living lineages:** top 8 lineages with palette swatches, counts, shares and bars; total living lineage count.
- **Interactive protocol controls:** seed (+ new random seed), habitat size/grid/distribution, initial/ceiling population, lifespan, initial food, regeneration, variability, mutation probability/magnitude, initial trait means/spreads, regeneration ramp, shock-event add/remove, preset reset, apply & restart. Invalid edits are rejected and reverted with a message.

## 3. Instrumentation, Reproducibility & Comparison

- **Live telemetry (every 10 fixed steps):** step, population, cumulative births/deaths, birth/death rates per 100 steps, food total/fraction, mean speed/sense/metabolism/reproduction/generation, mean energy, living lineage count.
- **Charts:** Canvas 2D population + food time-series with birth/death rate strip and event markers; four-trait live histograms with mean markers and sample size.
- **Events:** automatic detection from telemetry — scheduled shocks at exact steps, population bottlenecks (≥45% decline from running peak, peak ≥20, spaced ≥80 steps), and extinction. Displayed in the event ledger and chart markers.
- **KPI tiles:** population, step, births, deaths, food availability, living lineages, mean generation, event count.
- **CSV export:** `step,population,births_total,deaths_total,birth_rate_per_100_steps,death_rate_per_100_steps,food_total,food_fraction,mean_speed,mean_sense,mean_metabolism,mean_reproduction,mean_generation,lineage_count,mean_energy`.
- **Compare separate runs:** capture up to 3 trajectory snapshots (final metrics, peak population, mean traits, lineage count, event list, downsampled population curve for chart overlay); comparison table + chart overlays; individual delete/clear.
- **Versioned declarative scenario files:** `wasmtastic.emergence-scenario/v0.1` with fixed `engineVersion: wasmtastic-emergence-wasm/0.1.0`. Save/load in localStorage, export/import JSON; unknown fields, wrong engine/schema, out-of-range values and executable fields are rejected. Import runs a fresh seeded replicate.
- **Deterministic replay verification:** spawns **two independent fresh workers** (via `workbench-kit` supervisor), initializes the same scenario, runs the requested fixed step count (1–10,000), and compares final state hash, snapshot hash (FNV over organism + food bytes), sampled trajectory hash, telemetry digest, population, births/deaths and food total. Resulting receipt shows hashes and timestamp; tested for identical hashes and different-seed divergence.
- **Documented reproducibility boundary:** identical results are expected for the same scenario JSON (seed, engineVersion, all parameters) and step count under this engine/ABI version and supported browsers. Speed multiplier affects wall-clock pacing only, not discrete trajectory. Telemetry sampling is fixed at every 10 steps. Not a claim of cross-version or real-world ecological prediction.

## 4. AI Integration

- Optional BYOK OpenRouter drafting via `@wasmtastic/ai-runtime` (`<wt-ai-config>`) and the shared provider; **zero paid inference calls** were made during development/testing (Playwright route interception only; experimental and not live-verified).
- Research question + (optionally, default on) current non-personal scenario parameters are sent with a strict response schema (`emergence_scenario_candidate` containing `name`, `description`, `scenario`). No credentials in prompts; no simulation data uploaded.
- Draft scenario is strictly validated locally with `parseScenario` (envelope fields filled from candidate metadata if omitted; all ranges/fields checked). Nothing is applied until explicit **Apply validated scenario**. Applying loads the scenario and starts the engine **paused at step 0**; the user must press Resume/Restart. AI never controls individual organisms, never runs per timestep, and all experiments execute independently of AI.
- Intercepted verification checks anonymized/parameter-only prompt content, strict schema name, no API key leakage, and paused application with manual resume.

## 5. Engineering, Shared Primitives & Independence

- **Rust core source:** `experiments/emergence-lab/rust/` (`Cargo.toml` edition 2021, `src/lib.rs`, no external crates; std only). Built with `source ~/.cargo/env && node tools/build-emergence-wasm.mjs` → `experiments/emergence-lab/emergence_core.wasm`. CI does not need Rust; `tools/build.mjs` vendors the committed wasm to `assets/lib/emergence/emergence_core.wasm` and writes `manifest.json` with ABI, bytes and SHA-256.
- **Memory model:** structure-of-arrays `Vec<f32/u32/u16>` per organism field with capacity reservation to max population; typed wasm memory observed **1,245,184 bytes (1.19 MiB)** for the default Garden run (Rust allocator + arrays + food/fertility grids), reported live alongside JS heap where available. JS baseline fixed typed-array memory ≈143 KiB; reported separately, not directly comparable.
- **Workers & separation:** main simulation worker (`src/sim-worker.js`, module worker) owns WASM and runs the fixed-step loop + telemetry sampling; main thread only draws Canvas 2D from snapshots (≈30 Hz) and draws charts/UI. Controls stay responsive while simulation runs. Snapshots include a run token so stale messages from a restarting run are ignored.
- **Shared kit reuse (`@wasmtastic/workbench-kit`):** `createWorkerSupervisor` drives ephemeral replay-verification and benchmark workers (request correlation, timeout, dispose/termination); `createCandidateReview` gates AI scenario drafts; `parseJsonText`, `readFileText`, `exportJsonFile`, `downloadTextFile` handle JSON/CSV exchange. The long-lived simulation worker keeps its direct push/stream protocol because a request/response supervisor is not the right fit; existing labs were not forced to migrate.

## 6. Dependency & License Audit

| Component | Version | License | Shipped | Notice |
| --- | --- | --- | --- | --- |
| Emergence core (Rust → WASM) | engine `wasmtastic-emergence-wasm/0.1.0`, ABI 1 | MITNC-1.0 (project source) | 46,410 B wasm + project JS | Source in `experiments/emergence-lab/rust`; sha256 in `assets/lib/emergence/manifest.json` |
| Rust toolchain (build-time) | rustc/cargo 1.101.0 | MIT/Apache-2.0 (toolchain) | Not shipped | Build-time only |
| Cormorant Garamond | `@fontsource/cormorant-garamond` 5.3.1 | OFL-1.1 | 3 WOFF2 subsets | `THIRD-PARTY-NOTICES.md` |
| IBM Plex Sans (now incl. 400) / Space Mono | `@fontsource` 5.3.1 | OFL-1.1 | WOFF2 subsets | `THIRD-PARTY-NOTICES.md` |
| Shared runtime | project local | MITNC-1.0 | shell-bar, ai-runtime, workbench-kit | repo source |

No new paid services/accounts; `npm audit` retains 3 high findings in dev-only wrangler tooling, not shipped.

## 7. Measured Performance (local headless Chromium + Node; honest, workload-dependent)

- **Core payload & init:** 46,410 B wasm (45.3 KiB) · `memory` 1,245,184 B (1.19 MiB) during Garden · worker core init ≈ **15 ms** local cold (WASM load/compile ≈14 ms). Exact numbers shown in live telemetry; vary by device/network.
- **Live default Garden run (2× pacing = 120 ticks/s target):** ~4 s in, step 539, population 559; observed worker throughput ~**2,226 steps/s** average over mix of small/growing population; Canvas 2D average draw **≈0.92 ms/frame**, delivered **≈24.6 fps** (snapshot stream ≈30 Hz; rendering measured separately from simulation throughput).
- **Browser benchmark (Garden of Plenty, 1,200 fixed steps, no rendering, same worker):**
  - Rust/WASM: **2,853 steps/s** (420.6 ms for 1,200 steps), init 1.8 ms, final population 773, memory 1.19 MiB.
  - Typed-array JS baseline: **2,075 steps/s** (578.3 ms), init 1.2 ms, final population 801 (similar but not identical trajectory; own PRNG), memory ~143 KiB.
  - **WASM / JS throughput ratio ≈ 1.37×** at ~700–800 organisms. This is workload-dependent: at small populations/short runs the ratio was larger (browser verifier 300-step cases observed ~2.8–4.6×; Node 1,500-step Garden ~1.67×), because JS↔WASM call overhead matters less as organism count rises. We report the large-population result as the fairer steady-state comparison; no claim of universal speedup.
- **Determinism:** two independent replay workers matched state/snapshot/trajectory/telemetry hashes exactly (e.g. 120-step local smoke: state `0xdef3eae6`, snapshot `0x87f49b60`, trajectory `0x1079296b`, telemetry `0x279b3e8c`; 150-step verification passes in verifier). Different seeds diverge.
- **Scenario behavior observed in tests (seed-specific, not scripted):** Garden grew to ~700–780 organisms with lineages declining from 60 to ~20–50 by step 2500; Drought declined from ~450 to single digits by ~2500 and extinct by ~3500; Islands reached ~250 organisms with lineage loss; Evolutionary Pressure hovered around ~90–110 organisms with sense mean falling from 48 → ~15 and metabolism shifting upward late; Great Extinction shocks food at step 450 and triggers a bottleneck event near step 990. Outcomes change with seed or any protocol parameter.

## 8. Validation

- `npm test` — **69 tests** pass including new Emergence tests: 5 presets & distinct configurations; strict scenario schema/range/AI-code rejection; WASM deterministic state/snapshot hashes; energy/population balance invariants, trait bounds and food bounds over steps; extreme mutation bounds and population ceiling; extinction behavior; shock at exact step; JS baseline determinism/bounds; telemetry summaries/events/CSV/run summary. Existing WT-001–004/runtime/worker tests remain green.
- `npm run security:check` passes (zero credential patterns, clean dist hygiene).
- `python3 tools/verify_preview.py --dist dist-preview` (Chromium, preview CSP) exercises WT-005 end-to-end: auto-start default run, 5 presets, telemetry/status fields, non-blank canvas pixels, pause freeze, exact single-step, speed control, resume, real canvas click selection + specimen inspector, trait/overlay legend updates, zoom buttons/wheel, drag pan, two-worker deterministic replay (verified hashes; seed change diverges + apply/restart), invalid edit rejection/revert, environment event/ramp editor, Great Extinction shock at step 450 + bottleneck event, CSV export, capture 2 runs & comparison table + delete/clear, custom rapid-extinction import & auto-stop event, invalid import rejection, saved/export/import scenario round-trip, intercepted AI draft (strict `emergence_scenario_candidate` schema, scenario prompt, no key leakage, paused application requiring manual resume), WASM-vs-JS benchmark table/results, zero external simulation requests, WCAG AA contrast (241 dynamic nodes), headings, 0 px overflow 320–1440 px, ≥44 px mobile targets.
- `python3 tools/verify_production.py --dist dist --analytics-site-id <fixture>` passes 0 errors with production build.
- Elastic Banana `web_standard_check.py check-build --browser` passes **0 errors / 0 warnings** across portal, AgentForge, runtime config, Local Audit Desk, Pixel Foundry, Constraint Engine and Emergence Lab routes.
- Live production verification (`verify_production.py --url ...`) run after gated CI production deploy.

## 9. Known Limitations & Scientific Caveats

- **Not biology:** a simplified mechanistic individual-based model. Organisms are point particles with four scalar traits; there is no genome, development, species concept, spatial structure beyond the food grid, or validated ecological realism. Results are illustrative computational experiments, not biological predictions or evidence about real evolution.
- **Model simplifications:** sensing samples 16 directions × 2 distances (cheap chemotaxis, not full field of view); toroidal world; no organism–organism physical interactions, disease, age-dependent fertility or sex; reproduction is asexual; mutation is independent per trait with fixed probability/magnitude; energy caps at 160; lifespan fixed by scenario; environmental variability is a deterministic sinusoidal factor plus scheduled shocks/ramp.
- **Population/performance limits:** hard ceiling 2,048 organisms; scenario ceiling 50–2,048; max 8 events; 1,000,000 step positions; telemetry history capped at 20,000 rows (200,000 fixed steps at 10-step sampling) after which app stops appending rows. High populations and 16× speed may run slower than the nominal pacing on weak devices; worker batch size is bounded per timer tick.
- **Reproducibility scope:** deterministic replay is guaranteed within the documented engine version/ABI and browser/support conditions for identical scenario JSON + step count. Floating-point implementation differences across JS engines/browsers could affect low bits; the replay check uses two workers on the same browser session. Changes to engine version or scenario fields invalidate prior hashes.
- **Benchmarking:** WASM-vs-JS comparison is a fixed-step core throughput measurement, not end-to-end rendering; the JS baseline is an independent typed-array implementation with its own 32-bit PRNG (similar but not bit-identical trajectories), so final populations differ slightly. Timing varies with device, JIT warmup, population size and background load; 300-step small-population ratios overstate steady-state advantage.
- **Rendering:** Canvas 2D on main thread, 1–2× DPR cap, 16-direction sensing; 30 Hz snapshots (observed ~25 fps average in headless run); pan/zoom supports mouse/touch drag + wheel/buttons (no pinch gesture implemented); extremely large zoomed populations can lower frame rate. Rendering performance is reported separately from simulation throughput.
- **AI tooling:** experimental, not live-verified with a real OpenRouter key; tests intercept provider requests and make zero paid calls. AI drafts a declarative scenario only, cannot script organisms, and is never invoked during simulation steps. Prompt includes current scenario parameters if checkbox enabled; user question text is sent as typed.
- **Browser/storage:** requires ES module workers, WebAssembly, Canvas 2D, ResizeObserver (fallback: resize event), localStorage for saved scenarios (may be unavailable/full). No server persistence; CSV/comparison captures live in session memory and are lost on reload.
- **Synthetic scenarios** are illustrative demonstrations only; no real-world ecological data or calibration is included.
