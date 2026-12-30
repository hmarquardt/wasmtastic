# Shared AI Runtime Specification (`@wasmtastic/ai-runtime`)

> **Status:** Phase 0 Architecture Specification — No implementation yet  
> **Target Location (Phase 1):** `packages/ai-runtime/` inside `hmarquardt/wasmtastic` (npm workspace package)  
> **Future Extraction:** Extract into a standalone versioned repository/package only after ≥ 2 external repositories (e.g., `junkdrawer`, `ledgerhound`) adopt it and the `v1` interface stabilizes.  
> **Initial Provider:** OpenRouter (BYOK browser mode first; optional Worker proxy mode for managed demos)

---

## 1. Design Goals & Non-Goals

### Goals
- Eliminate 30+ duplicated, drifting OpenRouter integrations across Elastic Banana projects.
- Framework-independent TypeScript compiled to clean ESM (`type: "module"`, zero mandatory React/Vue/Svelte dependency).
- Works identically in **browsers** and **Cloudflare Workers / Node.js** (using bound `globalThis.fetch`, standard `AbortSignal`, `ReadableStream`, and Web Crypto).
- Clear separation between **code**, **non-secret preferences**, and **credentials**.
- Provider abstraction designed so local inference (`wllama`, `ONNX Runtime Web`, browser built-ins) plugs in later without rewriting callers.
- Honest cost tracking, hard budget enforcement, and zero silent paid retries.

### Non-Goals (Phase 0 / v0.1)
- Do NOT migrate existing Junk Drawer, LedgerHound, or Dead Reckoning apps during Phase 0.
- Do NOT build a hosted multi-tenant API proxy or store owner API keys in browser bundles.
- Do NOT build a giant prompt-framework or LangChain clone.

---

## 2. Mandatory Three-Way Separation

| Layer | Examples | Storage / Custody | Sharing Policy |
| :--- | :--- | :--- | :--- |
| **1. Shared Implementation** | Provider adapters, SSE parser, schema verifier, cost calculator, secret redactor, headless config controller, `<wt-ai-config>` Web Component | Versioned ESM package (`@wasmtastic/ai-runtime`) | Shared freely across experiments & apps |
| **2. Shared Non-Secret Preferences** | Selected model ID, reasoning cap, temperature default, session budget ceiling, capability filter presets, cached model catalog metadata | `localStorage` (tiny prefs, `< 4 KB`, guarded) + **IndexedDB** (model catalog cache, TTL 6h, capped) under versioned namespace `wasmtastic.ai.prefs.v1` | Safe to share across same-origin experiments; zero secrets allowed |
| **3. Credentials** | OpenRouter API key (`sk-or-v1-...` or OAuth-minted user key), future local auth tokens | **Isolated credential store** with explicit user choice: **memory/session-only (default)** or **opt-in `localStorage` persistence** under dedicated key `wasmtastic.ai.cred.openrouter.v1` (never inside exported settings JSON!) | Never bundled in code; never logged; redacted via `redactSecretsInText()`; explicit one-click **Clear & Forget** |

> **Why keep credentials out of `settings` objects?** In several Junk Drawer apps, API keys live inside the same JSON object as preferences, causing accidental leakage when users export settings or when diagnostics serialize state. `@wasmtastic/ai-runtime` enforces separate interfaces and separate storage keys.

---

## 3. Browser-Origin Isolation & Credential Architecture

Browsers scope `localStorage`, `IndexedDB`, and `sessionStorage` strictly by **origin** (`scheme + host + port`):

| Hosting Topology | Storage & Key Sharing | Security / XSS Blast Radius | Verdict |
| :--- | :--- | :--- | :--- |
| **Single-origin subpaths** (`wasmtastic.<tld>/experiments/<slug>/`) | Shared `localStorage`/`IndexedDB` automatically; users enter their OpenRouter key once if opted in | Any XSS in one experiment can read credentials stored by another experiment on the same origin | Acceptable **only** for tightly vetted, CSP-hardened first-party experiments with memory/session-only default |
| **Per-experiment subdomains** (`<slug>.wasmtastic.<tld>`) | Strict origin isolation — credentials never cross experiment boundaries automatically | Blast radius contained per experiment; COOP/COEP headers also cleanly isolated | Strongest security & isolation model; trades off one-time key re-entry (solved nicely by OAuth PKCE!) |

### OpenRouter OAuth PKCE (Recommended Primary BYOK Flow)

OpenRouter supports browser-native **OAuth with PKCE (`S256`)** ([docs](https://openrouter.ai/docs/guides/overview/auth/oauth)):
1. Generate cryptographically random `code_verifier` and SHA-256 `code_challenge` via Web Crypto (`crypto.subtle.digest`).
2. Redirect user to:
   `https://openrouter.ai/auth?callback_url=<origin_callback>&code_challenge=<challenge>&code_challenge_method=S256`
3. User approves and optionally sets a **per-app credit limit** inside OpenRouter.
4. Exchange returned `code` + `code_verifier` for a **user-scoped API key** billed to the user's own OpenRouter account.

**Fallback:** Always retain a manual API key paste input (with zero-cost `GET /api/v1/key` validation) for local file/offline setups, restricted browsers, or power users.

### Managed / Owner-Funded Demo Rule
- Privileged/owner API keys MUST **never** appear in frontend code, static assets, or public Worker responses.
- Any experiment offering a zero-key hosted demo must use **bundled synthetic/precomputed responses** or a **dedicated authenticated/rate-limited Cloudflare Worker proxy** with Worker secrets (`OPENROUTER_API_KEY`) and hard daily spend caps.

---

## 4. Core Interfaces & Module Architecture

```text
packages/ai-runtime/
├── src/
│   ├── index.ts                 # Public API exports
│   ├── types.ts                 # AIProvider, AIRequest, AIResponse, AIStreamEvent, ModelInfo, TelemetryHook
│   ├── redact.ts                # Ported/extended from ledgerhound/src/core/redact.ts
│   ├── storage.ts               # Guarded prefs (localStorage) + IndexedDB catalog cache + CredentialStore
│   ├── catalog.ts               # Model discovery, TTL cache, capability filtering, <optgroup> helper
│   ├── cost.ts                  # Integer micro-USD pricing, usage.cost preference, pessimistic fallback, BudgetGuard
│   ├── sse.ts                   # Streaming SSE parser (text deltas + incremental tool_calls + cancellation)
│   ├── schema.ts                # JSON Schema validation + capability verification (never assume strict honored)
│   ├── oauth-pkce.ts            # OpenRouter OAuth PKCE S256 helper (Web Crypto)
│   ├── providers/
│   │   ├── openrouter.ts        # Default remote provider (chat/completions + optional responses + /key + /models)
│   │   ├── wllama-stub.ts       # Phase 2 contract: local GGUF WASM CPU/SAB inference
│   │   └── onnx-web-stub.ts     # Phase 2 contract: local WebGPU/WASM embeddings, classifiers & SLMs
│   └── ui/
│       ├── controller.ts        # Headless state machine (framework-independent)
│       └── wt-ai-config.ts      # Optional zero-dependency Web Component styled via --wt-ai-* CSS vars & ::part()
└── test/                        # Mocked fetch unit tests (zero live/paid inference in CI)
```

### Feature Specification Checklist

| Requirement | Concrete Design |
| :--- | :--- |
| **Provider abstraction** | `AIProvider` interface exposing `id`, `kind` (`"remote" \| "local-wasm" \| "local-webgpu"`), `listModels()`, `validateCredential()`, `complete()`, `stream()`, `dispose()`. |
| **Credential config & validation** | Explicit `CredentialStore` (`memory`, `session`, `local-opt-in`). Zero-cost validation via `GET /api/v1/key`, displaying validity and remaining limit/usage metadata without exposing raw key. |
| **Model catalog discovery & caching** | `GET /api/v1/models` fetched only after credential is present (or from public endpoint when explicitly opted in). Normalized into IndexedDB object store (`max 1,500` records, `6h` TTL, stale-while-revalidate, in-memory fallback if IDB unavailable). Never bloats `localStorage`. |
| **Capability-based selection** | `selectModel(catalog, { require: { structuredOutput, toolCalling, vision, audio, minContext }, maxPromptPriceMicros, preferredProviders })` returning ranked matches plus human-readable exclusion reasons. |
| **Explicit model selection** | User override (`pinnedModelId`) always takes precedence; saved model is preserved in `<optgroup>` UI even if absent from refreshed catalog. |
| **Streaming responses** | Async iterable `stream(request)` yielding typed events: `text-delta`, `reasoning-delta`, `tool-call-delta`, `usage`, `done`, `error`. Handles partial UTF-8/SSE chunks and clean abort. |
| **Structured outputs** | Sends `response_format: { type: "json_schema", json_schema: { name, strict: true, schema } }` when supported; **always validates returned JSON locally** before trusting it; surfaces explicit error or caller-approved fallback to `json_object` when provider ignores schema. |
| **Tool calling** | Standard JSON Schema tool declarations, normalized `ToolCall[]` extraction, optional `parallelToolCalls: false`, mandatory caller-supplied confirmation hook before side-effecting tool execution. |
| **Multimodal requests** | Normalized content parts (`text`, `image_url` / data URL, `input_audio` / Blob helper) gated on model `input_modalities` metadata. |
| **Cancellation, timeouts & retries** | Every request accepts caller `AbortSignal` merged with per-request `timeoutMs` (default 30s). Exponential backoff with jitter (respecting `Retry-After`) applies **only to idempotent reads** (`/models`, `/key`). Paid completions **never auto-retry** unless caller passes `{ retryPaid: true }` explicitly. |
| **Cost estimation & budgets** | Integer **micro-USD** (`1 USD = 1_000_000 micros`). Uses provider-reported `usage.cost` (`usage: { include: true }`, `costReported: true`) when returned, else request-specific token estimates against catalog pricing or static fallback (`costReported: false`), with explicit `pricingSource` / `pricingKind` (`known`/`dynamic`/`unknown`). Unknown/dynamic pricing uses an explicit pessimistic fallback. `BudgetGuard` is a **client-side estimate-based guard**, not a guaranteed spending cap, and refuses requests whose conservative request-specific estimate would exceed the configured threshold (`errorCode: "budget_exceeded"`). |
| **Reasoning & routing controls** | Carries forward `dead-reckoning` guards: never send both `reasoning.effort` and `reasoning.max_tokens`; support `provider: { order, require_parameters, allow_fallbacks }`. |
| **Usage & performance telemetry** | Emits structured telemetry events (`provider`, `model`, `returnedModel`, `requestId`, `latencyMs`, `ttftMs`, `promptTokens`, `completionTokens`, `reasoningTokens`, `costMicros`, `costReported`, `bytesSent`, `bytesReceived`, `finishReason`, `errorCode`) to `@wasmtastic/telemetry` — **zero prompt/secret content included**. |
| **Styleable configuration UI** | 1. Headless `createConfigController()` for experiments with bespoke UI (tables, terminals, editorial forms).<br>2. Optional `<wt-ai-config>` Custom Element using Shadow DOM with **zero hardcoded brand palette** — exposed entirely through CSS custom properties (`--wt-ai-bg`, `--wt-ai-fg`, `--wt-ai-accent`, `--wt-ai-border`, `--wt-ai-font`, `--wt-ai-mono`) and `::part(...)` hooks so every federated experiment keeps its own visual identity. |

---

## 5. Future Local Inference Adapters (Contract Ready, Phase 2+)

- **`WllamaAdapter` (`kind: "local-wasm"`):** Runs quantized GGUF models via `llama.cpp` compiled to WASM (MIT). Requires `crossOriginIsolated` + `SharedArrayBuffer` for practical multi-threaded speed; caches weights in OPFS/IndexedDB with explicit user byte-size consent. `costMicros: 0`, `bytesSent: 0` during inference.
- **`OnnxWebAdapter` (`kind: "local-webgpu"`):** Runs embeddings, classifiers, OCR, and small language models via ONNX Runtime Web (MIT) preferring WebGPU with WASM SIMD fallback.
- **`BrowserBuiltInAdapter`:** Optional progressive enhancement wrapper when browser-provided local model APIs are available and stable.

Switching from OpenRouter to a local adapter should require changing only the configured `AIProvider` instance and declaring its supported capabilities — downstream workflow code remains identical.

---

## 6. Extraction Criteria (Workspace → Standalone Package)

Keep `@wasmtastic/ai-runtime` inside `wasmtastic/packages/ai-runtime/` until **all** of these hold:
1. AgentForge MVP runs cleanly on v0.1 in production-equivalent browser tests.
2. At least **one additional repository** (e.g., a Junk Drawer app or a future Elastic Banana tool) is ready to adopt it.
3. Public API shape (`types.ts`, `AIProvider`, `BudgetGuard`, `CredentialStore`) has survived real-world use without weekly breaking changes.
4. Licensing for WASMtastic packages is settled under MITNC-1.0 (`ADR-008`; source-available, not OSI open source).

---

## 7. Authoritative References

- OpenRouter Models API: `https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties`
- OpenRouter Streaming & Responses API: `https://openrouter.ai/docs/guides/overview/streaming`
- OpenRouter Structured Outputs: `https://openrouter.ai/docs/guides/features/structured-outputs`
- OpenRouter OAuth PKCE: `https://openrouter.ai/docs/guides/overview/auth/oauth`
- Existing portfolio references: `~/ledgerhound/src/agent/model/openrouter.ts`, `~/ledgerhound/src/core/redact.ts`, `~/dead-reckoning/forecast-worker/src/openrouter.ts`, `~/junkdrawer/jd-storage.js`
