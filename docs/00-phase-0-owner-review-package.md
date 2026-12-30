# WASMtastic — Phase 0 Owner Review Package

> **Date:** 2026-12-30  
> **Git State:** Single documentation-only bootstrap commit pushed to `origin/main` (`7ad471b`). All Phase 0 research, architecture specs, prototypes, screenshots, review packages, and addenda below remain **strictly local and unpushed** until you review and approve them.  
> **Deployment State:** Nothing deployed. No Wrangler config or CI deploy created. No external repo modified. No paid AI calls made. No license finalized. Phase 1 **not started**.

### Consolidated ChatGPT-Shareable Review Package

- **Self-contained 16-page PDF (4.65 MB):** [WASMtastic-Phase0-Creative-and-Architecture-Review.pdf](../review-package/WASMtastic-Phase0-Creative-and-Architecture-Review.pdf)
- **Standalone PNGs & Markdown folder:** [review-package/](../review-package/README.md) (`18` actual rendered PNGs in `review-package/images/`, zero conceptual artwork)
- **Architectural Addendum:** [docs/10-phase-0-architectural-addendum.md](10-phase-0-architectural-addendum.md)

### Provisional Decisions Recorded (Phase 1 Still Held)

- **Hosting preference:** `wasmtastic.elasticbanana.com` with laboratories deployed under **subpaths** (`/experiments/<slug>/`).
- **AgentForge MVP:** *Invoice & PO Reconciliation Workbench* approved in principle.
- **Shared AI runtime:** Workspace package `packages/ai-runtime/` approved in principle, subject to the credential lifecycle refinement in [10-phase-0-architectural-addendum.md](10-phase-0-architectural-addendum.md).
- **Licensing:** Kept open for further review.
- **Creative direction:** Unselected (awaiting owner choice).

---

## 1. Quick Start — Inspect the Three Creative Directions

```sh
cd /Users/hmarquardt/wasmtastic
python3 -m http.server -d prototypes 8787
# Open http://127.0.0.1:8787/
```

- **Neutral Prototype Index:** [prototypes/index.html](../prototypes/index.html)
- **Comparative Review (No Winner Chosen):** [docs/02-creative-direction-review.md](02-creative-direction-review.md)
- **Screenshots:**
  - Direction A (Swiss Instrumentation): [desktop](../prototypes/screenshots/direction-a-desktop.png) · [mobile](../prototypes/screenshots/direction-a-mobile.png) · [full](../prototypes/screenshots/direction-a-desktop-full.png)
  - Direction B (Cartographic Folio): [desktop](../prototypes/screenshots/direction-b-desktop.png) · [mobile](../prototypes/screenshots/direction-b-mobile.png) · [full](../prototypes/screenshots/direction-b-desktop-full.png)
  - Direction C (Pressing Plant): [desktop](../prototypes/screenshots/direction-c-desktop.png) · [mobile](../prototypes/screenshots/direction-c-mobile.png) · [full](../prototypes/screenshots/direction-c-desktop-full.png)

All prototypes passed Playwright Chromium verification (`0` console errors, `0` page errors, `458/458` WCAG AA contrast checks, `0px` horizontal overflow across `320–1440px`, `0` mobile target failures `< 44px`). Direction C's inline 44-byte WebAssembly kernel genuinely compiled and executed in-browser (`SUM(1..10000) = 50,005,000`, `0 B NET`).

---

## 2. Phase 0 Deliverable Map

| Deliverable | File | Key Takeaway |
| :--- | :--- | :--- |
| Repository Principles | [AGENTS.md](../AGENTS.md) | Thesis, federated identity, anti-generic mandate, `WPS-01`–`WPS-28`, honest telemetry & gates |
| Vision & Positioning | [docs/01-vision-and-positioning.md](01-vision-and-positioning.md) | Non-dogmatic WASM stance, dual SMB/curiosity lane, provisional ecosystem table |
| Creative Direction Review | [docs/02-creative-direction-review.md](02-creative-direction-review.md) | Side-by-side comparison of Directions A, B, and C + hybrid options (neutral) |
| Monorepo & Hosting Architecture | [docs/03-architecture-proposal.md](03-architecture-proposal.md) | Thin `npm workspaces`, Cloudflare Workers Static Assets, **per-route COOP/COEP**, subpath vs subdomain |
| Shared AI Runtime Spec | [docs/04-shared-ai-runtime-spec.md](04-shared-ai-runtime-spec.md) | `@wasmtastic/ai-runtime` workspace package, 3-way separation, OpenRouter OAuth PKCE + BYOK fallback, styleable Web Component |
| AgentForge MVP Proposal | [docs/05-agentforge-mvp-proposal.md](05-agentforge-mvp-proposal.md) | *Invoice & PO Reconciliation Workbench* with `.aflow.json` save/replay & $0 repeat execution |
| Future Experiment Backlog | [docs/06-future-experiments-backlog.md](06-future-experiments-backlog.md) | All 11 domains tiered across SMB automation & curiosity lanes with verified license/size/COI caveats |
| Measurement & Telemetry | [docs/07-measurement-and-telemetry.md](07-measurement-and-telemetry.md) | 10-dimension honest measurement spec + `wasmtastic.telemetry/v0.1` envelope |
| Architectural Decision Log | [docs/08-architectural-decision-log.md](08-architectural-decision-log.md) | `ADR-001`–`ADR-009` (all Proposed or Deferred — nothing locked) |
| Phase 1 Implementation Plan | [docs/09-phase-1-implementation-plan.md](09-phase-1-implementation-plan.md) | Staged milestones 1.1–1.4 gated on owner approvals |
| OpenRouter Inventory (Read-Only) | [research/openrouter-inventory.md](../research/openrouter-inventory.md) | Complete audit: **33 active Junk Drawer apps + 2 Worker TS clients** (`ledgerhound`, `dead-reckoning`) |
| AgentForge Feasibility Research | [research/agentforge-feasibility.md](../research/agentforge-feasibility.md) | Browser-native vs native reality check (`jco`, WASI 0.2/0.3, Wasmtime, Extism, Wassette, MCP) |

---

## 3. Key Trade-Offs & Unresolved Decisions

1. **Creative Direction (`docs/02-creative-direction-review.md`):** A (trustworthy Swiss instrumentation), B (warm literary/cartographic atlas), C (bold record-label brutalism + live 44B WASM probe), or a named hybrid.
2. **Origin & Domain Topology (`ADR-002`, `ADR-009`):** Single-origin subpaths (`/experiments/<slug>/` — simpler, shared storage requires discipline) vs per-experiment subdomains (`<slug>.wasmtastic.<tld>` — strongest XSS/credential/COOP+COEP isolation), and apex domain vs `wasmtastic.elasticbanana.com` vs preview-only during Phase 1.
3. **Software & Asset Licensing (`ADR-008`):** MIT vs Apache-2.0 vs Dual `MIT OR Apache-2.0` (standard Rust/WASM convention), plus documenting third-party copyleft/NC caveats (`FFmpeg` LGPL/GPL, `OpenCascade` LGPL+exception, `Pyodide` MPL-2.0, `BirdNET` CC BY-NC-SA 4.0 weights).
4. **OpenRouter Auth UX (`ADR-005`):** Approve **OpenRouter OAuth PKCE (`S256`)** as primary BYOK browser onboarding alongside manual API key paste (memory/session-only default).
5. **AgentForge Runtime Scope (`ADR-006`):** Confirm **browser-first Web Worker + core WASM / `@extism/extism`** with `.aflow.json` DAGs (leaving native Wasmtime / Microsoft Wassette / local HTTP MCP bridging cleanly for Phase 2+).
6. **Shared AI Runtime Timing (`ADR-004`):** Confirm starting `@wasmtastic/ai-runtime` as a workspace package in `wasmtastic/packages/ai-runtime/` before migrating any Junk Drawer or LedgerHound apps.

---

## 4. Owner Approval Checklist to Proceed to Phase 1

Please reply confirming your choices on these 7 items:

1. **[ ] Creative Direction:** Select Direction **A**, **B**, **C**, or describe a hybrid direction.
2. **[ ] Branding & Domain Positioning:** Confirm WASMtastic's provisional relationship with Elastic Banana / AI Small Business Guru, preferred domain topology (apex / subdomain / preview-only), and whether to list WASMtastic in Elastic Banana's `publishing-registry.json`.
3. **[ ] Licensing (`ADR-008`):** Choose `MIT`, `Apache-2.0`, or `MIT OR Apache-2.0` (plus any content/artwork exception).
4. **[ ] Shared AI Runtime (`ADR-004`, `ADR-005`):** Approve building `packages/ai-runtime/` inside `wasmtastic` with three-way separation (code / prefs / isolated creds), memory/session-only default, and OpenRouter OAuth PKCE + manual key fallback.
5. **[ ] AgentForge MVP (`docs/05`, `ADR-006`):** Approve *Invoice & PO Reconciliation Workbench* (synthetic Q1/Q2 datasets, 6 vetted deterministic modules, pre-flight permission gate, `.aflow.json` save/replay, dual JS vs WASM benchmark).
6. **[ ] Phase 0 Commit/Push & Phase 1 Start:** Authorize committing & pushing the local Phase 0 docs/prototypes to `origin/main` and beginning Phase 1 Milestones 1.1–1.3 (with production deploys still disabled).
7. **[ ] Future Infrastructure & Release Gate:** Confirm that CFLab Analytics Site registration and Cloudflare deployment remain **paused** until the Phase 1 Release Readiness Packet (Milestone 1.4) is presented for separate approval.
