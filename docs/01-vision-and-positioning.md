# WASMtastic — Vision, Positioning & Federated Identity

> **Status:** Phase 0 Proposal — Provisional pending owner approval  
> **Scope:** Brand positioning, thesis, ecosystem boundaries, and federated identity contract. No permanent domain, publishing, or organizational decisions are made here.

---

## 1. Central Thesis

> **AI can help us develop workflows that deterministic, portable software can execute repeatedly, without requiring an inference call or cloud service for every operation.**

Most AI automation demos stop at "call an LLM on every row, every file, every click." That approach is expensive, slow, non-reproducible, privacy-leaking, and fragile. WASMtastic explores the inverse pattern:

1. Use AI **during development or authoring** to analyze messy inputs, propose transformations, generate rules, or wire together computational steps.
2. Compile or capture the resulting logic as **deterministic, inspectable, portable software** that runs locally in the browser (or optionally on an edge/native runtime) with zero per-run inference cost and zero unnecessary network egress.
3. Reserve live AI calls strictly for genuinely ambiguous, open-ended tasks where deterministic logic cannot yet suffice — and measure that boundary honestly.

### Non-Dogmatic Stance on WebAssembly

WebAssembly is an **enabling technology**, not a religious mandate:

- Use WASM when it brings real advantages: near-native CPU throughput, safe sandboxing of plugin code, portability across browser/edge/CLI, deterministic integer/binary logic, or unlocking mature C/C++/Rust/Python libraries (DuckDB, PGlite, Z3, OpenCascade, FFmpeg, Rapier) inside the browser.
- Use plain JavaScript/TypeScript when JS↔WASM boundary overhead or cold-start download cost outweighs compute gains.
- Use WebGPU when massively parallel shader/tensor compute dominates (local ML inference, fluid simulations, image pipelines).
- Use optional edge/native runtimes only when browser sandboxes genuinely lack a required capability (raw sockets, native `stdio` MCP servers, large local filesystems, privileged secret custody).

---

## 2. Dual Lane Without Manufactured Excuses

WASMtastic intentionally supports two co-equal lanes:

1. **Practical Small-Business Automation:** Invoice and purchase-order reconciliation, local CSV/SQL auditing, data quality validation, constraint-based shift/route scheduling, private document redaction/classification, media preparation, and parametric quoting — software that protects sensitive business data and eliminates recurring SaaS/inference fees.
2. **Curiosity, Science & Creative Computing:** Bioacoustics, artificial life, physics sandboxes, computational fluid dynamics, procedural geometry, and vintage OS emulation — explorations driven by technical curiosity without forcing a fake ROI story.

---

## 3. Provisional Ecosystem Positioning

Relationships between the owner's adjacent properties are **provisional** and preserved here for owner confirmation:

| Property | Provisional Role | Primary Audience | Content & Artifact Shape |
| :--- | :--- | :--- | :--- |
| **Elastic Banana** | Technical experimentation, research, and engineering umbrella | Builders, engineers, technical peers | Essays, architecture notes, research artifacts, open tools, engineering standards (`WPS-01`–`WPS-28`) |
| **AI Small Business Guru** | Practical applications and educational material | Small-business owners & operators | Plain-language guides, adoption playbooks, pragmatic workflow education |
| **WASMtastic** | Working demonstrations, reusable capabilities, and experimental laboratories | Both technical builders and hands-on evaluators | Runnable browser-first labs, portable capability modules, honest benchmarks, reproducible workflows |

### Open Positioning Questions (Owner Approval Required)

1. Should WASMtastic live under its own apex domain (e.g., `wasmtastic.<tld>`), as a subdomain under Elastic Banana, or initially as a standalone GitHub/Cloudflare property?
2. Should WASMtastic share Elastic Banana's publishing registry (`publishing-registry.json`) as a destination, or remain independent during Phase 1?
3. When a practical WASMtastic lab matures into a small-business workflow (e.g., AgentForge Invoice Reconciliation), should educational write-ups cross-link to AI Small Business Guru while the technical dossier links to Elastic Banana?
4. How prominently should Elastic Banana attribution appear in the umbrella header/footer versus keeping WASMtastic visually autonomous?

---

## 4. Federated Identity Model ("Independent Record Label")

WASMtastic is modeled after an **independent record label**, not a homogeneous corporate software suite.

### What Every Laboratory Owns Freely

- Typography and display scale
- Color palette and surface treatment (light archival paper, dark anodized hardware, blueprint cobalt, broadsheet cream, etc.)
- Visual language, illustration/generative-art system, and tone of voice
- Information architecture and interaction model (tabular ledger, spatial canvas, CLI-like stepper, timeline, notebook)
- Naming and personality (e.g., `AGENTFORGE`, `CHORUS FIELD`, `LATTICE 9`, `PHOTON DRIFT` — *working names only*)

### What the Umbrella Contract Requires (Minimal Common Floor)

| Requirement | Purpose | Constraint Level |
| :--- | :--- | :--- |
| **Return navigation** | Subtle, non-intrusive link back to the parent WASMtastic portal (`<wt-shell-bar>` or plain anchor strip) | Styleable via CSS custom properties; zero forced chrome |
| **Accessibility** | WCAG AA contrast, semantic landmarks, single `<h1>`, `:focus-visible`, `>= 44px` primary targets, responsive `320–1440px`, reduced-motion support | Non-negotiable |
| **Transparency & Privacy** | Clear indicator of execution location, network egress (zero-egress vs external API), credential boundary, and AI cost when applicable | Non-negotiable |
| **Honest Measurements** | Report init time, latency, WASM size, compatibility tier, and known limitations/negative results | Required for benchmarked labs |
| **Manifest Metadata** | Small `experiment.manifest.json` describing slug, title, lane, runtime requirements, COI needs, status (`concept`, `prototype`, `alpha`, `stable`, `archived`) | Required for catalog discovery |
| **Shared Infrastructure** | Optional adoption of `@wasmtastic/ai-runtime` and `@wasmtastic/telemetry` — never forced if an experiment has no AI need | Opt-in |

This structure prevents visual monotony while preserving user trust, accessibility, discoverability, and engineering rigor.
