# Honest Engineering & Measurement Philosophy

> **Core Principle:** Never assume WebAssembly is faster, smaller, or better than JavaScript, WebGPU, or native software. Measure honestly, report caveats explicitly, and document failed approaches alongside successes.

---

## 1. Standard Measurement Dimensions

Every benchmarked WASMtastic experiment reports these 10 dimensions where measurable — using exact browser APIs and clearly marking unavailable metrics instead of guessing or fabricating numbers:

| # | Dimension | Primary Measurement Method | Honest Caveats to Disclose |
| :-: | :--- | :--- | :--- |
| 1 | **Execution location** | Explicit enum: `browser-main`, `browser-worker`, `browser-wasm`, `browser-webgpu`, `edge-worker`, `remote-ai-api` | Hybrid workflows must label **each phase** separately (e.g., authoring = `remote-ai-api`, execution = `browser-wasm`). |
| 2 | **Initialization time** | `performance.now()` around fetch + `WebAssembly.instantiateStreaming` + runtime warmup | Distinguish **cold** (uncached network) vs **warm** (HTTP/IDB cache) init. |
| 3 | **Computational latency** | Repeated runs (`N >= 5` cold-discarded iterations); report median, p95, min, max | Without `crossOriginIsolated`, browsers coarsen `performance.now()` to ~100 µs (anti-Spectre) — always state `coi: true\|false`. |
| 4 | **WASM / asset download size** | `PerformanceResourceTiming` (`transferSize` compressed vs `decodedBodySize` uncompressed) + exact `.wasm` file bytes | Report total runtime payload (JS glue + `.wasm` + worker + fonts/models), not just the tiny `.wasm` stub! |
| 5 | **Memory consumption** | Exact WASM linear memory (`memory.buffer.byteLength`). Optional JS total via `performance.measureUserAgentSpecificMemory()` | `measureUserAgentSpecificMemory()` works **only** in Chromium with `crossOriginIsolated === true`. On Safari/Firefox, explicitly report `"unavailable (browser API restricted)"`. |
| 6 | **Network activity & data egress** | Request wrapper / Playwright network audit tallying total outbound requests & bytes per run | Explicitly celebrate **0 bytes transmitted** on local-first execution; list exact endpoints when calling remote APIs. |
| 7 | **AI inference cost** | Integer micro-USD (`1 USD = 1,000,000 µ$`) from `@wasmtastic/ai-runtime` | Always display `costReported: true` (provider-reported) vs `false` (estimated), plus `reasoning_tokens` when present. |
| 8 | **Browser compatibility & tier** | Feature probes: `wasm`, `simd`, `threads`, `webgpu`, `opfs`, `userAgent` family/version | Document exact failures or degraded fallback modes (e.g., iOS Safari memory limits, missing `SharedArrayBuffer`). |
| 9 | **Comparative baselines** | Identical input fixture run across **Pure JS**, **WASM (scalar/SIMD)**, **WebGPU** (if applicable), and **Native CLI reference** | Explicitly call out JS↔WASM boundary serialization costs and small-input crossover points where JS wins! |
| 10 | **Limitations & failed approaches** | Required prose section in every experiment README & benchmark dossier | Include abandoned libraries, bloat dead-ends, broken browser APIs, and unfavorable results. |

---

## 2. Proposed `@wasmtastic/telemetry` Envelope Schema (`v0.1`)

Lightweight, zero-dependency JSON emitted locally in-browser (never sent to external trackers; prompt contents, user files, and secrets are **strictly excluded**):

```json
{
  "schema": "wasmtastic.telemetry/v0.1",
  "experiment": "agentforge",
  "runId": "run_01j...",
  "timestampIso": "2026-12-30T19:00:00Z",
  "phase": "execute",
  "executionLocation": "browser-wasm",
  "capabilities": {
    "wasm": true,
    "simd": true,
    "threads": false,
    "crossOriginIsolated": false,
    "webgpu": false,
    "opfs": true
  },
  "timingsMs": {
    "initCold": 18.4,
    "initWarm": 2.1,
    "computeMedian": 4.7,
    "computeP95": 6.2,
    "timerResolutionNote": "coarsened (crossOriginIsolated=false)"
  },
  "assets": {
    "wasmTransferBytes": 42180,
    "wasmDecodedBytes": 112640,
    "totalBundleTransferBytes": 89412
  },
  "memory": {
    "wasmLinearBytes": 131072,
    "jsTotalBytes": null,
    "jsTotalNote": "unavailable (requires crossOriginIsolated + Chromium)"
  },
  "network": {
    "outboundRequests": 0,
    "bytesSent": 0,
    "bytesReceived": 0,
    "endpoints": []
  },
  "ai": {
    "calls": 0,
    "costMicros": 0,
    "costReported": true,
    "promptTokens": 0,
    "completionTokens": 0,
    "reasoningTokens": 0
  }
}
```

---

## 3. Reproducible Benchmark Folder Convention (`benchmarks/`)

Each benchmarked experiment stores reproducible scripts and versioned JSON output:

```text
benchmarks/<slug>/
├── README.md        # Methodology, hardware/browser spec, crossover analysis, failed approaches
├── run.mjs          # Deterministic headless harness (Node / Playwright)
└── results/
    └── YYYY-MM-DD-<env>.json
```

All published benchmark claims on WASMtastic pages must link directly to the underlying harness script and raw result JSON so readers can verify or reproduce the numbers on their own hardware.
