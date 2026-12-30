# WASMtastic — Phase 0 Architectural Addendum

> **Date:** 2026-12-30  
> **Status:** Addendum to Phase 0 Architecture & Specs — **Do NOT begin Phase 1 yet**  
> **Provisional Owner Decisions Recorded:**
> - Provisional hosting preference: **`https://wasmtastic.elasticbanana.com`** with laboratories deployed under **subpaths** (e.g., `/experiments/<slug>/`).
> - **AgentForge invoice & PO reconciliation MVP** approved in principle.
> - **Shared AI runtime workspace package** (`packages/ai-runtime/`) approved in principle, subject to the credential lifecycle refinement below.
> - **Licensing remains open** for further review (no license file committed).
> - **Final creative direction remains unselected.**

---

## 1. Single OpenRouter Configuration Across Laboratory Navigation

Because the provisional topology hosts the umbrella portal and all first-party laboratories on one origin (`https://wasmtastic.elasticbanana.com/` and `https://wasmtastic.elasticbanana.com/experiments/<slug>/`), the browser shares `localStorage`, `sessionStorage`, `IndexedDB`, and `BroadcastChannel` seamlessly across every navigation inside that origin.

### Exact Storage Layout (`@wasmtastic/ai-runtime`)

| Data Class | Storage Mechanism | Key / Store Name | Growth / Retention Policy | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Non-secret preferences** | `localStorage` | `wasmtastic.ai.prefs.v1` | **BOUNDED (`< 4 KB`)**, guarded writes | Stores default `modelId`, `reasoningCap`, `temperature`, `sessionBudgetMicros`, and preferred `credentialMode`. Never contains keys. |
| **Model catalog cache** | `IndexedDB` | DB `wasmtastic-ai-cache`, store `models` | **AGE-PRUNED + BOUNDED** (`TTL 6h`, max `1,500` records) | Stale-while-revalidate; falls back to memory if IDB is blocked. Never bloats `localStorage`. |
| **Per-lab non-secret overrides** | `localStorage` | `wasmtastic.ai.lab.<slug>.v1` | **BOUNDED (`< 2 KB`)** | Optional lab-specific model pin or capability filter; never overwrites the global default without user choice. |
| **Credential (default)** | **`sessionStorage`** + memory | `wasmtastic.ai.cred.session.v1` | Tab-session lifetime | Persists across top-level navigation between `/` and `/experiments/<slug>/` in the same tab; clears automatically when the tab closes. |
| **Credential (opt-in)** | `localStorage` | `wasmtastic.ai.cred.local.v1` | **Mandatory TTL** (`24h` / `7d` default / `30d` max) | **Unchecked by default.** Hard-purged on expiration before any request or on page load. |

### Cross-Tab Synchronization
- Open tabs subscribe to `BroadcastChannel("wasmtastic-ai-runtime")` (with `window` `storage` event fallback) for three events only: `prefs-updated`, `credential-status-changed`, and `credential-cleared`.
- Updating the default model or signing out in one tab immediately updates `<wt-ai-config>` across all other open WASMtastic tabs — **without broadcasting the raw API key** over the channel.

---

## 2. Credential Lifetime, Logout, Expiration & Optional Persistence

### Three Explicit Lifecycle Modes (Visible in `<wt-ai-config>`)

1. **Session-Only (Default — Recommended):**
   - Stores the OpenRouter key in `sessionStorage` (`wasmtastic.ai.cred.session.v1`) paired with an in-memory runtime handle.
   - Smoothly survives navigation across `wasmtastic.elasticbanana.com/` → `/experiments/agentforge/` → `/experiments/<next>/` within the same tab, without leaving long-lived secrets on disk after the tab closes.
2. **Optional Device Persistence ("Remember on this device"):**
   - Strictly **opt-in** (unchecked by default) with explicit warning copy explaining browser storage risk on shared computers.
   - Stored isolated under `wasmtastic.ai.cred.local.v1` as:
     ```json
     {
       "v": 1,
       "key": "<user-key>",
       "source": "pkce | manual",
       "createdAtIso": "2026-12-30T19:00:00Z",
       "expiresAtIso": "2027-01-06T19:00:00Z",
       "lastValidatedAtIso": "2026-12-30T19:00:00Z"
     }
     ```
   - **Mandatory TTL:** User selects `24 hours`, `7 days` (default), or `30 days` — never silent infinite persistence.
   - **Pre-flight expiry check:** On page load and immediately before any OpenRouter request, if `Date.now() >= Date.parse(expiresAtIso)`, the runtime **hard-deletes** `wasmtastic.ai.cred.local.v1`, clears memory, and transitions to `expired` state.
3. **OpenRouter OAuth PKCE (`S256`) Onboarding (Primary UX):**
   - Redirects to `https://openrouter.ai/auth?callback_url=...&code_challenge=...&code_challenge_method=S256` where the user can set a **per-app OpenRouter credit cap** and remotely revoke the key at any time.
   - Transient PKCE `code_verifier` lives exclusively in `sessionStorage` and is deleted immediately upon code exchange (or abort).
   - Manual API key paste remains available as fallback with zero-cost `GET /api/v1/key` validation.

### Explicit Logout & Revocation Flow
One-click **"Sign Out / Forget Key"** (accessible inside `<wt-ai-config>` and as a lightweight status action in `<wt-shell-bar>`) executes atomically:
1. Overwrites/zeroes the in-memory credential reference.
2. Removes `wasmtastic.ai.cred.session.v1`, `wasmtastic.ai.cred.local.v1`, and any transient PKCE state.
3. Broadcasts `{ type: "credential-cleared" }` over `BroadcastChannel` so every open WASMtastic tab drops the key immediately.
4. Displays a direct link to `https://openrouter.ai/settings/keys` for remote revocation if the device is shared or compromised.
5. **Preserves** non-secret preferences, saved workflows (`.aflow.json`), and unsent user work.

### Provider-Side Revocation & Limit Handling
- `401 Unauthorized` → mark state `revoked_or_invalid`, clear cached validation badge, preserve user input, prompt reconnect.
- `402 Payment Required` → mark state `credit_exhausted`, show remaining limit / OpenRouter top-up link, **no auto-retry**.
- `403 Forbidden` → mark state `key_disabled`, prompt reconnect or alternate key.
- Paid completions **never auto-retry** on auth, quota, or timeout failures.

---

## 3. Protection Against Accidental Credential Disclosure

Hosting laboratories under subpaths of `wasmtastic.elasticbanana.com` creates a **shared-origin trust boundary**: any JavaScript executing inside one subpath runs with access to the origin's storage. Defense-in-depth is therefore mandatory:

1. **Strict storage separation:** Credentials never appear inside `wasmtastic.ai.prefs.v1`, app-state JSON snapshots, URL query strings or fragments (PKCE `?code=` stripped immediately via `history.replaceState`), `.aflow.json` workflow exports, or `@wasmtastic/telemetry` envelopes.
2. **Strict per-route CSP (`WPS-20`):**
   - `script-src 'self'` (`'wasm-unsafe-eval'` added **only** on WASM-enabled routes — zero `'unsafe-eval'`, zero inline `<script>`, zero `on*=` attributes).
   - Tight `connect-src`: `'self' https://openrouter.ai https://analytics.aismallbizguru.com` (prevents arbitrary third-party exfiltration even if a DOM bug occurs).
   - `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`.
3. **Zero-credential computation Workers:** Deterministic execution Web Workers (e.g., AgentForge's invoice reconciliation runner) **never receive API keys** and are served under `connect-src 'none'`.
4. **Automatic secret redaction:** All error messages, status banners, console wrappers, and diagnostic exports pass through `redactSecretsInText()` (scrubbing `sk-or-v1-*`, `Bearer` tokens, query-param keys, and URL userinfo).
5. **Input & DOM hygiene:** Key fields use `type="password"`, `autocomplete="off"`, `spellcheck="false"`; status UI renders only masked fingerprints (`sk-or-…abcd`) — never raw key strings in DOM text, attributes, or screenshots.
6. **Subpath Trust-Boundary Rule:** Only audited, first-party, CSP-hardened laboratories may deploy under `wasmtastic.elasticbanana.com/<subpath>`. Any future experiment requiring untrusted third-party scripts, user-supplied JS, or relaxed CSP **must** be isolated onto its own separate origin/subdomain so it cannot touch shared OpenRouter credentials.

---

## 4. Constrained, Declarative Workflow Execution Model (AgentForge MVP)

AgentForge MVP will **not** execute arbitrary AI-generated JavaScript or unvetted remote code. Execution follows a closed, auditable contract:

- **Closed-set capability registry (6 vetted modules):**
  1. `wt/csv-parse@1.0.0` (RFC 4180 parse + integer-cent currency normalization)
  2. `wt/normalize-vendor@1.0.0` (suffix stripping, case/punctuation folding, explicit alias map)
  3. `wt/duplicate-guard@1.0.0` (exact & normalized invoice ID / amount+date collision check)
  4. `wt/po-match@1.0.0` (exact & tolerance-bounded partial/split PO matching)
  5. `wt/anomaly-rules@1.0.0` (freight/tax variance, date-window drift, unapproved vendor flags)
  6. `wt/reconcile-report@1.0.0` (summary, audit trail, exceptions CSV export)
- **Strict `.aflow.json` schema validation before run:**
  - Acyclic DAG verified via topological sort (zero loops, zero recursion).
  - Hard step limit (`<= 20` steps) and bounded parameter ranges (e.g., `amountToleranceCents >= 0`, `dateWindowDays` bounded).
  - Every step references a known capability ID, pinned semver, and matching **SHA-256 integrity digest**.
  - Rejects unknown fields, dynamic expressions, `eval`, URL imports, or network permissions.
- **Human Permission & Diff Review Gate:** Displays modules, versions, digests, declared permissions (`network: "none"`, `storage: "session-only"`, `maxDurationMs: 5000`, `maxMemoryMb: 64`), and highlights parameter diffs whenever AI proposes edits to an existing workflow.
- **Hard Worker Isolation:** Runs inside an ephemeral Web Worker with zero network access, bounded `WebAssembly.Memory`, and a main-thread `worker.terminate()` wall-clock kill switch.

---

## 5. Workflow Portability & Deterministic Replay Without Repeated Paid Inference

| Phase | Network Egress | AI Cost | Inputs | Output |
| :--- | :---: | :---: | :--- | :--- |
| **Authoring (Optional, One-Time)** | `openrouter.ai` only (explicit BYOK) | Typically `< $0.005` (mini model) | Plain-language policy + **CSV column headers & masked schema only** (never full ledger unless user opts in) | Candidate `.aflow.json` DAG for human review |
| **Execution & Monthly Replay** | **0 bytes outbound** | **$0.00** | Saved `.aflow.json` + local Q1/Q2/production CSV batches + explicit `runContext` | Balanced report, exceptions CSV, invariant proof, SHA-256 checksum |

### Portability & Determinism Guarantees
- **Portable artifact:** `.aflow.json` is plain, versioned JSON — exportable/importable across browsers, devices, and machines (and optionally stored in local IndexedDB).
- **Zero hidden ambient state:** Capabilities must not call `Date.now()`, `Math.random()`, or read implicit system locale/timezone. `runContext` (`referenceDate`, `currencyMinorUnits`, `locale: "en-US"`, `timezone: "UTC"`) is passed explicitly and recorded with every run.
- **Exact arithmetic & canonical sorting:** Currency totals use integer cents (zero IEEE-754 float drift). Output rows and keys are canonically sorted before computing the output SHA-256 checksum.
- **Mandatory mathematical invariants:** Every run verifies `matched + partial + unmatched + duplicates == total_invoices` and exact cent-level balance (`sum(invoice) == sum(po_matched) + sum(variance)`).
- **Forward native bridge:** Because `.aflow.json` references typed, pure capabilities via JSON Schema contracts, Phase 2+ can execute identical workflows on native **Wasmtime / Microsoft Wassette / OCI component** runners without changing workflow semantics.
