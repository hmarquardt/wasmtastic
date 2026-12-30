# AgentForge MVP Proposal — Invoice & PO Reconciliation Workbench

> **Working Title:** *AgentForge // Invoice & PO Reconciliation Workbench* (name provisional)  
> **Status:** Phase 0 Proposal — Do NOT implement during Phase 0  
> **Design Stance:** NOT a chatbot. NOT a drag-and-drop node canvas. A focused, inspectable business automation workbench proving WASMtastic's central thesis end-to-end.

---

## 1. Candidate Workflow Comparison

| Candidate Workflow | Real SMB Pain | Deterministic Ground Truth? | Messy Enough for AI Authoring? | Privacy Win (Local-First) | Repeat-Run Proof ($0 Cost) | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Invoice & PO Reconciliation** | High (monthly bookkeeping hours, overpayment risk) | **Exact** (integer cents, row conservation, duplicate IDs) | **High** (vendor aliases, partial shipments, date windows, tax/freight rounding rules) | **Very High** (financial docs stay in browser) | **Instant & vivid** (drop next month's CSVs → 0ms network, $0.00 AI) | **Recommended MVP** |
| CSV / CRM Data Quality Validation | High | High | Medium | High | High | Strong secondary demo / reusable subset of MVP capabilities |
| Periodic Executive Report Generation | Medium | Low (prose-heavy) | High | Medium | Low (templating only) | Weak proof of deterministic compute value |
| Document / Support Classification | Medium-High | Low (subjective labels) | High | High | Medium (often still needs local ML/ONNX) | Better suited to a future ONNX Runtime Web lab |

---

## 2. End-to-End 7-Step User Flow

Directly maps to the conceptual AgentForge loop:

1. **Describe Objective & Provide Samples (Zero-Risk Local Input)**
   - User drops two local CSV/JSON files (Vendor Invoices + Purchase Orders / Ledger) — OR clicks **"Load Synthetic Q1 Dataset"** (bundled realistic SMB fixtures with planted duplicates, vendor aliases like `ACME Supply Co.` vs `Acme Supplies LLC`, split shipments, freight variance, and date drift).
   - User types reconciliation policy in plain language (e.g., *"Match POs within 30 days, flag duplicates, allow up to $2.00 freight variance, normalize LLC/Inc vendor suffixes, export exceptions for my bookkeeper"*).
2. **AI Develops a Declarative Workflow (Optional Authoring Step)**
   - Via `@wasmtastic/ai-runtime` (BYOK OpenRouter key or OAuth PKCE), AI translates the policy + sample CSV column headers (**headers + masked sample schema only — never uploading the full ledger unless explicitly consented!**) into a structured `.aflow.json` DAG selecting strictly from the **vetted deterministic capability library**.
   - **Zero-Key Path:** Users without an OpenRouter key can immediately inspect and run a pre-authored reference workflow (`invoice-po-reconcile@1.0.0`) so the entire app works out of the box with zero cost.
3. **Capability Selection & Composition**
   - Vetted capability modules for MVP (small, auditable, pure functions — implemented in Rust→WASM where compute/determinism shine, benchmarked honestly against pure JS equivalents!):
     - `wt/csv-parse@1.0.0` — RFC 4180 CSV parser with integer-cent currency normalization
     - `wt/normalize-vendor@1.0.0` — deterministic suffix stripping, punctuation folding, alias dictionary
     - `wt/duplicate-guard@1.0.0` — exact + normalized invoice ID / amount+date collision check
     - `wt/po-match@1.0.0` — exact & tolerance-bounded partial/split PO matching
     - `wt/anomaly-rules@1.0.0` — variance, overdue, unapproved vendor, and tax/freight threshold rules
     - `wt/reconcile-report@1.0.0` — structured reconciliation summary, audit trail, exceptions CSV export
4. **Permission & Resource Review Gate**
   - Clear pre-flight panel lists every capability module, version, SHA-256 digest, declared permissions (`network: none`, `storage: session-only`, `maxDurationMs: 5000`, `maxMemoryMb: 64`), and exact data sent to AI during authoring (if any) vs sent during execution (**0 bytes**).
   - User clicks **Approve & Run**.
5. **Isolated Execution**
   - Dedicated Web Worker instantiates the vetted modules with zero network imports and runs the DAG sequentially with bounded wall-clock timeout (`worker.terminate()` kill switch).
   - Telemetry envelope records exact init time, execution latency, WASM bytes, linear memory, and **0 external bytes transmitted**.
6. **Deterministic Validation**
   - Automated invariant assertions execute on every run:
     - Every input invoice is accounted for (`matched + partial + unmatched + duplicate == total_invoices`).
     - Totals balance to exact integer cents (`sum(invoice) == sum(po_matched) + sum(variance)`).
     - Deterministic output SHA-256 checksum matches across repeat runs on identical inputs.
7. **Save & Reuse (The Proof Moment)**
   - User exports the approved workflow as a portable `.aflow.json` file (and optionally saves to local IndexedDB).
   - User drops **"Synthetic Q2 Dataset"** (or their own next-month batch) and clicks **Re-Run Saved Workflow**: executes in milliseconds with **zero AI calls, $0.00 inference cost, and zero bytes leaving the browser**.

---

## 3. Explicit Phase 1 Scope & Non-Goals

### In Scope (MVP)
- 1 polished, independently styled AgentForge workbench inside `experiments/agentforge/`
- 6 vetted deterministic capability modules (dual JS + WASM benchmark comparison on at least `csv-parse` and `po-match` so we publish honest results even if JS wins on small files!)
- Synthetic Q1 + Q2 SMB datasets (realistic messy fixtures, zero PII)
- Optional BYOK OpenRouter workflow authoring via `@wasmtastic/ai-runtime` (header/schema-only transmission by default!)
- Pre-flight capability & permission review gate
- Save/load/export `.aflow.json` workflow manifests + CSV/JSON reconciliation report export
- Live `@wasmtastic/telemetry` readout & comparative benchmark dossier (`benchmarks/agentforge/`)

### Explicitly Out of Scope (Non-Goals)
- Arbitrary AI-generated code execution (`eval`, dynamic unreviewed JS, unvetted remote WASM)
- Drag-and-drop node-graph editor
- Multi-user cloud storage, team RBAC, or ERP/QuickBooks OAuth integrations
- Native Wasmtime / Wassette runtime bundling in the browser (preserve `.aflow.json` export compatibility for Phase 2+!)
- Automatic paid retries or hidden background LLM calls

---

## 4. Honest Success Metrics for Phase 1 Evaluation

- **Correctness:** 100% invariant pass rate on synthetic Q1/Q2 edge cases (planted duplicates, split shipments, rounding cents, missing POs, alias drift).
- **Privacy:** Verified via Playwright request interception that runtime workflow execution sends **0 bytes** outside the browser.
- **Cost Economics:** Authoring step uses at most 1–2 small schema-only calls (typically `< $0.005` on a mini model when BYOK is enabled); every repeat execution costs **$0.00**.
- **Honest Performance:** Publish side-by-side timings at 100 rows, 10,000 rows, and 100,000 rows comparing pure JS vs Rust/WASM — explicitly noting the crossover point where WASM overtakes JS (or stating plainly if JS stays faster for typical SMB batch sizes!).
- **Accessibility & Craft:** Full `WPS-12`–`WPS-18` compliance verified in Playwright across `320–1440px`.
