# Comparative Creative Direction Review (Phase 0)

> **Selection Status:** **Unselected — Owner Decision Required.**  
> **Neutrality Note:** None of the three directions has been chosen on the owner's behalf. Each prototype is fully built, zero-build HTML/CSS/JS, verified in headless Chromium via Playwright across `320px`, `390px`, `768px`, `1024px`, and `1440px`, and visually inspected at both desktop and mobile widths.

---

## 1. Local Preview & Captured Screenshots

Serve locally with:

```sh
python3 -m http.server -d prototypes 8787
# Open http://127.0.0.1:8787/
```

| Direction | Prototype | Desktop (1440px) | Mobile (390px) | Full Page (1440px) |
| :--- | :--- | :--- | :--- | :--- |
| **Index** | [prototypes/index.html](../prototypes/index.html) | [index-desktop.png](../prototypes/screenshots/index-desktop.png) | — | — |
| **A — Swiss Instrumentation** | [direction-a-instrument/](../prototypes/direction-a-instrument/index.html) | [direction-a-desktop.png](../prototypes/screenshots/direction-a-desktop.png) | [direction-a-mobile.png](../prototypes/screenshots/direction-a-mobile.png) | [direction-a-desktop-full.png](../prototypes/screenshots/direction-a-desktop-full.png) |
| **B — Cartographic Folio** | [direction-b-cartographic/](../prototypes/direction-b-cartographic/index.html) | [direction-b-desktop.png](../prototypes/screenshots/direction-b-desktop.png) | [direction-b-mobile.png](../prototypes/screenshots/direction-b-mobile.png) | [direction-b-desktop-full.png](../prototypes/screenshots/direction-b-desktop-full.png) |
| **C — Pressing Plant** | [direction-c-pressing-plant/](../prototypes/direction-c-pressing-plant/index.html) | [direction-c-desktop.png](../prototypes/screenshots/direction-c-desktop.png) | [direction-c-mobile.png](../prototypes/screenshots/direction-c-mobile.png) | [direction-c-desktop-full.png](../prototypes/screenshots/direction-c-desktop-full.png) |

---

## 2. Structural Side-by-Side Comparison

| Dimension | Direction A: Swiss Instrumentation | Direction B: Cartographic Folio | Direction C: Pressing Plant |
| :--- | :--- | :--- | :--- |
| **Reference World** | Scientific instrumentation, calibration sheets, technical monographs | Independent technology magazine, historical atlases, architectural plates | Computational brutalism, independent record label, hardware synths |
| **Wordmark & Mark** | Geometric registration crosshair + `WASMTASTIC` | Meridian globe + serif italic `WASM`*`tastic`* | Modular barcode block + stencil `WASM//TASTIC` (`CAT. WT-000`) |
| **Typography** | `Space Grotesk` / `IBM Plex Sans` / `IBM Plex Mono` | `Fraunces` / `Instrument Sans` / `JetBrains Mono` | `Syne` / `Archivo` / `Space Mono` |
| **Color Palette** | Drafting paper `#F4F1EA`, graphite `#141619`, vermilion `#B83220`, teal `#0B6E69` | Uncoated paper `#F7F3EB`, Prussian night `#12202E`, cobalt `#1B4985`, ochre `#D9A128`, sage `#1F5E45` | Anodized charcoal `#0E0F11`, raw bone `#F2EFE9`, acid `#C6FF00` (dark ink), orange `#FF5C28`, cardstock `#EBE7DC` |
| **Opening Architecture** | Exposed 1px drafting grid + live 6-cell browser capability strip + 7:5 monograph split | Centered issue masthead + numbered folio nav + editorial drop-cap essay paired with dark contour plate | 2px hardware strip with **real 44-byte executable WASM kernel probe** + poster-scale kinetic display |
| **Computational Art** | Animated wave-interference isoline field (reseed + pause + reduced-motion aware) | Interactive topographic contour map (layer toggles + live pointer coordinate/elevation + optional drift) | Elementary cellular automaton (`R110`, `R030`, `R090` hardware switches + random seed) |
| **Experiment Discovery** | Filterable tabular **Calibration Ledger** with expandable inline dossiers | Interactive **2D Territory Plot** (Automation↔Curiosity × Browser↔Hybrid) with keyboard-accessible coordinate pins | **Record Catalog Matrix** (`WT-001`–`WT-006`) with Side A (engine) / Side B (AI/note) sleeve toggles |
| **Federated Specimens** | `AGENTFORGE` (dark industrial amber schematic) & `Chorus Field` (botanical bioacoustic serif) | `Reconcile // Ledger` (broadsheet green financial proof) & `LATTICE 9` (cobalt CAD blueprint) | `AGENTFORGE WT-001` (cardstock + vermilion clearance stamp) & `Photon Drift WT-007` (marine CFD vortex field) |
| **Tone / Emotional Register** | Rigorous, calm, trustworthy, measurement-first | Thoughtful, literary, exploratory, inviting | Bold, tactile, energetic, unmistakably independent |

---

## 3. Anti-Generic Checklist (All 3 Directions)

- Zero `Inter` as default typography
- Zero rounded-card SaaS grids
- Zero centered hero-with-3-cards template
- Zero purple/blue AI gradients or glassmorphism blur
- Zero excessive pill/badge spam or stock icon libraries
- Zero fake "shipped" labs (every entry explicitly labeled Phase 0 Concept / Specimen)

---

## 4. Verified Playwright Browser Audit Summary

Run via `python3 prototypes/verify_prototypes.py` (embedded local HTTP server, Chromium):

| Prototype | Console / Page Errors | Inline SVG Favicon | Heading Checks | Contrast Nodes Passed | Overflow `320–1440px` | Mobile Targets `< 44px` | Interactive Check |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `index` | 0 / 0 | Yes (219 B) | 1 `<h1>`, 0 skips | **57 / 57** | **0 px** all 5 widths | **0** | — |
| `direction-a` | 0 / 0 | Yes (254 B) | 1 `<h1>`, 0 skips | **164 / 164** | **0 px** all 5 widths | **0** | Filter `curiosity` → 2 rows |
| `direction-b` | 0 / 0 | Yes (356 B) | 1 `<h1>`, 0 skips | **105 / 105** | **0 px** all 5 widths | **0** | Pin `chorus` → `Chorus Field` |
| `direction-c` | 0 / 0 | Yes (186 B) | 1 `<h1>`, 0 skips | **132 / 132** | **0 px** all 5 widths | **0** | Real 44B WASM: `50,005,000` (`INIT 3.30ms`, `CALL 0.300ms`, `0 B NET`) |

---

## 5. Honest Trade-Offs & Hybrid Possibilities

### Direction A — Swiss Instrumentation
- **Strengths:** Natural home for honest benchmarks, capability probes, and SMB trust; handles dense technical ledgers effortlessly; federated specimens contrast sharply against the calm drafting grid.
- **Risks:** Could drift toward dry documentation aesthetics if future photography/generative art isn't given prominent visual space.

### Direction B — Cartographic Folio
- **Strengths:** Highest editorial warmth and memorability; makes the dual lane (business automation + curiosity) feel unified in one magazine; the 2D Territory Plot communicates WASMtastic's architecture at a glance.
- **Risks:** `Fraunces` drop-cap editorial framing leans more literary/essay-first than quick utility workbench; 2D coordinate plot needs thoughtful layout adjustments once catalog grows past ~15–20 labs.

### Direction C — Pressing Plant
- **Strengths:** Purest embodiment of the "independent record label" metaphor; unforgettable visual punch; the live 44-byte executable WASM kernel probe immediately *proves* the medium instead of describing it.
- **Risks:** High-contrast brutalism + acid chartreuse may feel intense to conservative small-business buyers evaluating invoicing/bookkeeping tools (mitigated somewhat when practical tools like `AGENTFORGE` adopt their own calmer sleeve!).

### Viable Hybrid Directions (If Desired)
- **A + C:** Direction A's calm, high-trust archival layout + Direction C's **live executable 44-byte WASM probe strip** and Side A / Side B record-label metadata framing.
- **B + A:** Direction B's Prussian navy/paper editorial warmth and Territory Plot + Direction A's tabular Calibration Ledger underneath for dense benchmarks.
- **C + B:** Direction C's record-label catalog structure (`WT-001`, Side A/Side B) softened with Direction B's uncoated paper and ochre palette.

> **Decision Needed:** Select **Direction A**, **Direction B**, **Direction C**, or specify a **hybrid brief** before Phase 1 site scaffolding begins.
