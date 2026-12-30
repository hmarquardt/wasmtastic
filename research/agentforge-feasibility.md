# AgentForge — Technical Feasibility Assessment

> **Date:** 2026-12-30  
> **Status:** Phase 0 Research Assessment — Provisional name (*AgentForge*)  
> **Key Question:** Which WebAssembly component, sandboxing, and MCP technologies actually work **directly inside web browsers**, and which require native, desktop, or server runtimes?

---

## 1. Reality Check: Browser-Native vs. Native/Edge/Server

A common mistake in WebAssembly planning is assuming that WASI, Wasmtime, Component Model binaries, or MCP servers run directly inside a browser tab. **They do not.** The table below reflects verified 2025–2026 status:

| Technology | Primary License | Runs Directly in Browser? | Browser Mechanism / Requirement | Native / Edge / Server Role | Maturity |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **Core WebAssembly (Wasm 2.0 / 3.0)** — SIMD, GC, Exception Handling, Memory64, Tail Calls | Open W3C Standard | **Yes (Native)** | Built into Chrome, Firefox, Safari. Threads require `COOP`/`COEP` (`SharedArrayBuffer`). | Universal | Production |
| **WebAssembly Component Model + WIT** | Open Standard (Bytecode Alliance) | **No (Not Native)** | Requires **`jco`** transpilation into ES modules + core `.wasm` + JS glue. | Native in Wasmtime, Spin, wasmCloud | Mature server-side; transpile-only in browser |
| **WASI 0.2 (Preview 2)** | Open Standard | **No (Shim only)** | Requires `jco` browser shims (`wasi:io`, `wasi:cli`, `wasi:http` mapped to JS/fetch). `pollable` async has the composition "sandwich problem." | Supported in Wasmtime & CLI/edge hosts | Mature server-side; partial in browser |
| **WASI 0.3 (Preview 3)** | Open Standard (WASI Subgroup) | **No (Shim only)** | Native Canonical ABI `async func`, `stream<T>`, `future<T>` solve WASI 0.2 async composition; browser still requires `jco` experimental shims. | Wasmtime supports 0.3 alongside 0.2 | Ratified / rolling out |
| **Wasmtime** | Apache-2.0 with LLVM Exception | **No** | Cannot run in browser tabs (it is a native Rust/Cranelift engine). | Ideal CLI, local daemon, server, and desktop host | Production |
| **`jco` (Bytecode Alliance)** | Apache-2.0 with LLVM Exception | **Yes (Transpiled Output)** | Build-time tool turning `.wasm` Components into browser-native ES modules + core Wasm + WASI shims. | Build/CI pipeline + Node.js runtime | Production for core transpilation; experimental for full WASI 0.3 browser shims |
| **Extism (`@extism/extism` JS SDK)** | BSD-3-Clause | **Yes** | Runs host runtime in JS on top of browser's native Wasm engine; optional `{ useWasi: true }` shim; threading requires `COOP`/`COEP`. | Also runs in Node, Deno, Bun, Cloudflare Workers; native apps use `libextism` (Wasmtime) | Production-ready for pure compute plugins |
| **Microsoft Wassette** (`microsoft/wassette`) | Open Source (MIT — verify per release) | **No** | Standalone Rust binary embedding Wasmtime + OCI registry pull (`ghcr.io`) + automatic MCP server with deny-by-default permissions. | Excellent **optional local companion daemon / MCP export target** for power users & servers | Active (introduced mid-2025) |
| **MCP (Model Context Protocol)** | Open Spec (MIT) | **Partial (HTTP/JSON-RPC only)** | Browsers **cannot** spawn local `stdio` MCP subprocesses and are bound by CORS. Remote/local Streamable HTTP MCP requires explicit CORS & user consent. | Full `stdio` + HTTP support in desktop clients, Claude Code, VS Code, Wassette | Production |

### Bottom Line Recommendation
**Do not build AgentForge MVP on an assumption of native browser Wasmtime or browser-runnable Wassette.** For a browser-first laboratory:
1. Execute deterministic workflow capabilities directly in **dedicated browser Web Workers** using **core WebAssembly modules** (compiled from Rust/`wasm-pack` or `@extism/extism` plugins) alongside plain JS/TS where simpler.
2. Define capability contracts using **clean JSON Schema input/output definitions** that are **isomorphic with MCP tool schemas and WIT concepts**, keeping the door cleanly open for later `jco`/Component Model compilation and optional **Wassette** / local HTTP MCP bridging.

---

## 2. Capability-Based Security Model

AgentForge must enforce **deny-by-default isolation**, even when executing first-party or AI-composed workflows:

| Security Control | Browser Implementation | Limits / Honest Caveats |
| :--- | :--- | :--- |
| **Zero Network by Default** | Workflow capabilities run inside a Web Worker; **never** pass `fetch` host imports unless a step explicitly declares `network: ["<origin>"]` and the user approves it. Optionally enforce tighter Worker CSP (`connect-src 'none'` inside worker script response!). | Requires Worker served with dedicated CSP header in deployed mode (Cloudflare Worker / `_headers`). |
| **No Ambient DOM / Storage Access** | Web Workers have zero access to `document`, `window`, `localStorage`, or cookies. All data enters via explicit `postMessage` input payloads and exits via validated return values. | Cannot stop a malicious Worker script with same-origin rights from using `indexedDB` unless isolated further (e.g., sandboxed `iframe` / separate origin) — hence Phase 1 executes **only vetted, SHA-256-pinned capability modules**, never arbitrary AI-generated JS `eval`! |
| **Memory & CPU Bounds** | Configure Wasm `WebAssembly.Memory({ initial, maximum })` caps; enforce hard wall-clock `maxDurationMs` via `worker.terminate()` from the main thread. | `worker.terminate()` is reliable for runaway loops; cooperative progress events give better UX. |
| **Human Permission Review Gate** | Before every new/modified workflow runs, display an explicit capability manifest (modules, versions, SHA-256 digests, declared permissions, input/output bindings) requiring human confirmation. | Users can click through warnings if UX is noisy — keep permission summaries concise, legible, and free of jargon. |

---

## 3. Declarative, Portable & Versioned Workflow Format (`.aflow.json`)

To fulfill the central thesis (AI authors once → deterministic software executes repeatedly), workflows should be represented as **plain, inspectable, versioned JSON DAGs** — not opaque prompts or fragile imperative scripts:

```json
{
  "schema": "wasmtastic.aflow/v0.1",
  "id": "invoice-po-reconcile",
  "name": "Monthly Vendor Invoice & PO Reconciliation",
  "version": "1.0.0",
  "createdWith": {
    "mode": "ai-assisted",
    "provider": "openrouter",
    "model": "openai/gpt-4.1-mini",
    "deterministicRuntime": true
  },
  "permissions": {
    "network": "none",
    "storage": "session-only",
    "maxDurationMs": 5000,
    "maxMemoryMb": 64
  },
  "inputs": {
    "invoices": { "mediaType": "text/csv", "required": true },
    "purchaseOrders": { "mediaType": "text/csv", "required": true }
  },
  "steps": [
    {
      "id": "parse-inv",
      "capability": "wt/csv-parse@1.0.0",
      "integrity": "sha256-...",
      "inputs": { "raw": "$inputs.invoices" },
      "params": { "header": true, "trim": true }
    },
    {
      "id": "match",
      "capability": "wt/invoice-po-match@1.0.0",
      "integrity": "sha256-...",
      "inputs": { "invoices": "$steps.parse-inv.rows", "pos": "$steps.parse-po.rows" },
      "params": { "amountToleranceCents": 0, "dateWindowDays": 30, "vendorAliasMap": {} }
    }
  ],
  "invariants": [
    "sum(matched.invoiceCents) == sum(matched.poCents) + sum(matched.varianceCents)",
    "count(inputInvoices) == count(matched) + count(unmatched) + count(duplicates)"
  ],
  "outputs": {
    "report": "$steps.report.summary",
    "exceptionsCsv": "$steps.report.exceptionsCsv"
  }
}
```

### Portability & Export Path
- **Phase 1 (Browser):** Executes natively via `@wasmtastic/agentforge-runner` in Web Workers using vetted core WASM / JS capability modules.
- **Phase 2+ (Native / MCP Bridge):** The same `.aflow.json` DAG can compile/map its capability references to OCI-packaged Wasm Components executed via **Wasmtime** or exposed to desktop AI agents via **Microsoft Wassette (MCP)**.

---

## 4. Determinism & Reproducibility — Honest Caveats

Exact bit-for-bit reproducibility is achievable **only under strict discipline**:

1. **Integer money & fixed-point math:** Never use IEEE-754 floating point for currency totals or tax rounding. Pass amounts as integer cents / minor units.
2. **Injected ambient state:** Capabilities must NOT call `Date.now()`, `Math.random()`, or read browser locale/timezone implicitly. Pass `runContext: { referenceDate, locale: "en-US", timezone: "UTC" }` explicitly as workflow inputs.
3. **Canonical ordering:** Sort map keys, CSV tie-breakers, and output rows deterministically before checksumming output artifacts.
4. **Floating-point NaN caveat:** If a capability uses floats (e.g., fuzzy similarity scoring), canonicalize NaN representations if comparing SHA-256 digests across x86 vs ARM engines.
5. **Segregating AI non-determinism:** Clearly mark every step as either `deterministic: true` (WASM/pure JS) or `deterministic: false` (live AI call). In the AgentForge MVP, **all runtime execution steps are `deterministic: true`**; AI participates strictly at authoring/rule-generation time.

---

## 5. Authoritative Sources Checked (2025–2026)

- Microsoft Wassette announcement & repo: `https://github.com/microsoft/wassette` and Microsoft Open Source Blog (mid-2025)
- Bytecode Alliance WASI 0.3 & async Canonical ABI: `https://bytecodealliance.org/` and `https://wasi.dev/`
- Bytecode Alliance `jco` (JS Component Model toolchain): `https://github.com/bytecodealliance/jco`
- Extism & `@extism/extism` JS SDK (browser/Worker WASI support): `https://github.com/extism/js-sdk` and `https://extism.org/`
- Model Context Protocol specification: `https://modelcontextprotocol.io/`
- Cloudflare Workers Static Assets & Wasm limits (25 MiB static asset / 64 MiB uncompressed Worker / 128 MB V8 isolate memory): `https://developers.cloudflare.com/workers/`
