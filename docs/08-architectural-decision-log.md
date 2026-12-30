# Architectural Decision Log (ADR)

> All decisions below are **Proposed** or **Deferred** pending owner review of Phase 0. Nothing is irreversibly locked.

---

## ADR-001 — Folder-Based Monorepo with Independent Experiments & `registry.json`
- **Status:** Proposed — Pending Owner Approval
- **Context:** WASMtastic will host an umbrella site, shared zero-framework packages, benchmarks, and heterogeneous experiments (some plain HTML/ES modules, some Vite/TS, some Rust/WASM).
- **Decision:** Single monorepo (`site/`, `experiments/`, `packages/`, `benchmarks/`, `docs/`, `research/`, `tools/`, generated `registry.json`) managed with lightweight `npm workspaces`. Each experiment declares its own optional `package.json`, build script, and `experiment.manifest.json`.
- **Alternatives Considered:** (a) Separate repo per experiment (too much CI/shared-runtime overhead early on); (b) Heavy Turborepo/Nx monorepo (unnecessary abstraction at Phase 1 scale); (c) pnpm workspaces (`pnpm` not currently installed locally).
- **Consequences:** Low friction to share packages while preserving independent experiment builds, dependencies, and visual systems.
- **Revisit When:** Repository exceeds ~15 active buildable experiments or requires separate repo access permissions.

## ADR-002 — Static-First Cloudflare Workers Assets & Per-Route COOP/COEP
- **Status:** Proposed — Pending Owner Approval
- **Context:** Browser-first computing needs low-cost global static delivery, custom security headers (`WPS-20`), and selective `SharedArrayBuffer` support (`COOP`/`COEP`) for threaded WASM.
- **Decision:** Deploy via Cloudflare Workers Static Assets (25 MiB per file, 64 MiB uncompressed Worker limit) using **per-route COOP/COEP scoping** triggered by `capabilities.crossOriginIsolation: true` in `experiment.manifest.json`, paired with self-hosted CFLab `/assets/analytics.js` beacon (`WPS-03`) and self-hosted WOFF2 fonts.
- **Alternatives Considered:** (a) GitHub Pages (cannot set custom HTTP headers — blocks `COOP`/`COEP`, `SharedArrayBuffer`, and strict CSP); (b) Global `COEP: require-corp` (breaks unrelated third-party embeds/scripts).
- **Consequences:** Unlocks threaded WASM where needed without breaking non-COI pages; requires explicit planning for assets > 25 MiB.
- **Revisit When:** An experiment requires persistent server state, raw sockets, or edge GPU compute.

## ADR-003 — Vanilla TypeScript/JavaScript Default Over Mandatory UI Frameworks
- **Status:** Proposed — Pending Owner Approval
- **Context:** Umbrella site and shared packages (`ai-runtime`, `telemetry`, `shell-bar`) must stay portable, fast, long-lived, and adoptable by non-framework tools like Junk Drawer single-file HTML apps.
- **Decision:** Default to vanilla TypeScript/ESM + Web Standards (Custom Elements, CSS custom properties, Web Workers, Canvas/WebGPU) in `site/` and `packages/`. Individual experiments may opt into a framework only with demonstrable justification.
- **Alternatives Considered:** Standardizing on React/Next.js or Astro across the monorepo (adds churn, coupling, and bundle weight incompatible with federated single-file or bespoke labs).
- **Consequences:** Smaller bundles, universal interoperability, slightly more explicit DOM code in complex UIs.

## ADR-004 — Shared AI Runtime as Workspace Package Prior to Extraction
- **Status:** Proposed — Pending Owner Approval
- **Context:** 33 Junk Drawer apps plus LedgerHound and Dead Reckoning duplicate OpenRouter integrations.
- **Decision:** Build `@wasmtastic/ai-runtime` first inside `packages/ai-runtime/` with zero app coupling and clean ESM exports. Extract to an independent repo/package only after ≥ 2 external repos adopt it and `v1` stabilizes.
- **Alternatives Considered:** Creating a new standalone repository immediately (premature versioning/CI churn before testing the API in AgentForge MVP).
- **Consequences:** Fast iteration during Phase 1 without migrating sibling repos prematurely.

## ADR-005 — Credential Isolation, Origin Strategy & OpenRouter OAuth PKCE
- **Status:** Proposed — Pending Owner Approval
- **Context:** Junk Drawer stores 30+ fragmented OpenRouter keys in `localStorage` on one origin, occasionally mixed into exported settings JSON.
- **Decision:** Enforce strict three-way separation (code / non-secret prefs / isolated credential store defaulting to memory/session-only). Support **OpenRouter OAuth PKCE (`S256`)** as primary BYOK UX with manual API key paste + zero-cost `/api/v1/key` check as fallback. Keep privileged/owner keys strictly server-side. Start with vetted single-origin subpaths (`/experiments/<slug>/`), reserving subdomain promotion (`<slug>.wasmtastic.<tld>`) for untrusted or credential-sensitive labs.
- **Alternatives Considered:** Shared single global `localStorage` key across unrelated apps without consent; shipping an unauthenticated owner-funded proxy (abuse/bill risk).
- **Consequences:** Eliminates accidental key leaks and manual copy-paste friction; keeps cost liability squarely on user BYOK unless explicitly funded.

## ADR-006 — AgentForge Browser-First Runtime (Web Workers + WASM/Extism) vs. Native Wassette/Wasmtime
- **Status:** Proposed — Pending Owner Approval
- **Context:** Microsoft Wassette, Wasmtime, and native WASI 0.2/0.3 Component Model execution are **not** natively supported inside browsers.
- **Decision:** Target **browser-native core WASM** (and/or `@extism/extism` JS SDK plugins) inside dedicated Web Workers with SHA-256-pinned vetted modules for AgentForge MVP. Express capability schemas cleanly using JSON Schema compatible with MCP tools and `.aflow.json` DAGs so Phase 2+ can add `jco` transpilation or optional **Wassette / local HTTP MCP** bridging.
- **Alternatives Considered:** Requiring users to install Wasmtime/Wassette locally (breaks browser-first accessibility); running arbitrary AI-generated `eval()` JS (unacceptable security risk).
- **Consequences:** Zero-install local-first browser execution today with an honest portability bridge to native Component Model runtimes later.

## ADR-007 — Mandatory Honest Telemetry Envelope & Negative Results Policy
- **Status:** Proposed — Pending Owner Approval
- **Context:** WASM hype often hides cold-start download cost, JS↔WASM boundary overhead, and browser API blind spots.
- **Decision:** Publish `@wasmtastic/telemetry` (`wasmtastic.telemetry/v0.1`) recording execution location, cold/warm init, median/p95 latency, asset transfer/decoded bytes, exact WASM linear memory (honestly flagging restricted JS heap APIs), outbound network bytes, micro-USD AI cost, and comparative JS/WebGPU/native baselines. Require a *"Limitations & Failed Approaches"* section per benchmarked lab.
- **Alternatives Considered:** Ad-hoc console logs or marketing-style cherry-picked benchmarks.
- **Consequences:** High engineering credibility; extra rigor required per experiment release.

## ADR-008 — Software & Content Licensing Strategy
- **Status:** **Deferred — Owner Approval Required**
- **Context:** No license file has been committed yet. Future third-party integrations carry mixed licenses (MIT, Apache-2.0, BSD, MPL-2.0, LGPL/GPL caveats in FFmpeg/OpenCascade, CC-BY-NC-SA 4.0 in BirdNET weights).
- **Owner Preference (not yet finalized):** **MIT-NC / No Claude** — a custom noncommercial license with a No Claude / Anthropic restriction. It is not a standard OSI license; exact proposed text and implications are in [`docs/license-proposal.md`](license-proposal.md). No `LICENSE` file is committed until the owner approves the exact wording.
- **Options Preserved (earlier):**
  - **Option A — MIT** (maximally simple, familiar across portfolio).
  - **Option B — Apache-2.0** (explicit patent grant, aligns with Wasmtime/Rapier/Photon).
  - **Option C — Dual MIT OR Apache-2.0** (standard Rust/WASM ecosystem convention for `packages/` & capability modules; separate license note for site copy/artwork and third-party notices).
- **Consequences:** No license file committed until owner chooses; all rights reserved by default in the interim.

## ADR-009 — Brand Hierarchy, Domain Naming & Publishing Integration
- **Status:** **Deferred — Owner Approval Required**
- **Context:** Relationship among Elastic Banana, AI Small Business Guru, and WASMtastic is provisional.
- **Options Preserved:**
  - **Option A — Independent apex domain** (e.g., `wasmtastic.<tld>`) with subtle Elastic Banana colophon attribution.
  - **Option B — Subdomain** (`wasmtastic.elasticbanana.com`) integrating cleanly into Elastic Banana DNS and publishing registry.
  - **Option C — GitHub / `*.workers.dev` preview-only during Phase 1** until creative direction and initial labs prove traction.
- **Consequences:** Domain, DNS, CFLab Site registration, and `publishing-registry.json` entries remain untouched until owner decides.
