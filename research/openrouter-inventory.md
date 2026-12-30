# Existing OpenRouter Implementation Inventory (Read-Only Audit)

> **Date:** 2026-12-30  
> **Access mode:** Read-only inspection of local sibling repositories. **Zero files modified** in any sibling repository.  
> **Repositories scanned:** `~/junkdrawer` (`main`, `788e898`), `~/junkdrawer-curiosity` (git worktree of `junkdrawer` on branch `redesign/curiosity-cabinet`, `f051b51` — not double-counted as separate apps), `~/ledgerhound`, `~/dead-reckoning`. Also checked `~/aismallbizguru` and `~/elasticbanana` (only doc/check/standard references, no OpenRouter client implementations).

---

## 1. Executive Summary

Across Elastic Banana repositories, OpenRouter has been implemented independently **more than 35 times**:

- **33 active single-file HTML OpenRouter apps** in `~/junkdrawer` (out of 139 top-level HTML/JS files; 37 files total matched `"openrouter"`, including 4 non-app/meta files: `index.html`, `openrouter.html`, `right-tool-for-the-job.html`, and `storage-manager.html`).
- **2 server/Worker TypeScript implementations**:
  - `~/ledgerhound/src/agent/model/openrouter.ts` (plus `src/core/redact.ts`)
  - `~/dead-reckoning/forecast-worker/src/openrouter.ts`

Every Junk Drawer app re-implements key entry, `localStorage` persistence, `/api/v1/models` fetching, `<optgroup>` selector rendering, error handling, and `/api/v1/chat/completions` dispatching inline inside monolithic HTML files (46 KB – 547 KB each). This creates friction for users (re-entering keys across dozens of bespoke `localStorage` keys on the same `hmarquardt.github.io` origin), inconsistent privacy/quota hygiene, missing streaming/cancellation/budget enforcement, and high maintenance drift.

---

## 2. Server / Worker TypeScript Implementations

| Implementation | Path | Key Capabilities | Notable Patterns Worth Reusing |
| :--- | :--- | :--- | :--- |
| **LedgerHound** | `~/ledgerhound/src/agent/model/openrouter.ts` (`323` lines) + `src/core/redact.ts` (`54` lines) | `ModelProvider` abstraction, `tools`, `parallel_tool_calls: false`, strict `json_schema` `response_format`, `usage: { include: true }`, integer micro-USD cost + pessimistic fallback table (`costReported`), `AbortController` timeout (20s), non-throwing error envelopes (`errorCode: "not_configured" \| "timeout" \| "network_error"`) | `fetch.bind(globalThis)` for Workerd compatibility; "capability is verified, not assumed" downstream validation; pure dependency-free `redactSecretsInText()` scrubbing `sk-or-v1-*`, `Bearer`, query-param keys, and URL userinfo |
| **Dead Reckoning** | `~/dead-reckoning/forecast-worker/src/openrouter.ts` (`204` lines) | Native `fetch` Worker gateway, `reasoning` mutual-exclusion handling (`enabled: false` vs `max_tokens` vs `effort`), `provider` routing (`order`, `require_parameters`, `allow_fallbacks`), `reasoning_tokens` extraction, `requestId` capture for billing reconciliation, `json_object` format, 60s timeout | Explicit `reasoning` parameter mutual-exclusion guard (OpenRouter rejects requests setting both `effort` and `max_tokens`); `require_parameters: true` stops silent parameter dropping by upstream providers; captures `provider`, `returnedModel`, `requestId`, `finishReason` |

---

## 3. Junk Drawer Browser Inventory (33 Active Apps + 4 Support Files)

Legend: `SSE` = streaming (`stream:true` / SSE), `OG` = provider `<optgroup>` grouping, `TL` = `tools`, `SC` = `response_format`/`json_schema`, `VS` = vision/audio modality, `AB` = `AbortController`, `RT` = retry/429 handling, `CT` = cost tracking, `KV` = `/api/v1/key` validation, `HD` = `HTTP-Referer`/`X-Title`, `IDB` = IndexedDB present.

| File | Size | SSE | OG | TL | SC | VS | AB | RT | CT | KV | HD | IDB | Default Model / Storage Note |
| :--- | ---: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :--- |
| `adubench_verifier.html` | 58 KB | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | `adubenchVerifierSettings` |
| `ai_song_factory.html` | 199 KB | 0 | 0 | 0 | 1 | 1 | 0 | 1 | 0 | 0 | 1 | 1 | `songforge_state` |
| `chat_image_transcriber.html` | 61 KB | 0 | 0 | 0 | 0 | 1 | 0 | 1 | 0 | 0 | 1 | 0 | `chatTranscriber` |
| `datecheck.html` | 75 KB | 0 | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 1 | `openai/gpt-4.1-mini` |
| `dating_pyramid_zeitgeist.html` | 114 KB | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 1 | 1 | `dpz_*` |
| `domain_taxonomy_verifier.html` | 165 KB | 0 | 1 | 0 | 1 | 0 | 1 | 1 | 1 | 0 | 1 | 1 | `domainTaxonomyVerifierSettings` |
| `fixed-income-desk.html` | 290 KB | 0 | 1 | 0 | 0 | 0 | 1 | 1 | 1 | **1** | 0 | 0 | `openai/gpt-4.1-mini`; `fixed-income-desk.openrouter`; **only browser app validating via `/api/v1/key`** |
| `food-that-doesnt-suck-low-fat-pancreatitis.html` | 71 KB | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | `lowFatPancreatitisGuideAiSettings` |
| `idea-bench.html` | 210 KB | 0 | 0 | **1** | 1 | 0 | 1 | 0 | 0 | 0 | 1 | 1 | `ideaBench.settings.v1`; uses `openrouter:web_search` / `openrouter:web_fetch` server tools |
| `image-context-inspector.html` | 320 KB | 0 | 1 | 0 | 0 | 1 | 1 | 1 | 0 | 0 | 0 | 1 | `image-context-inspector-*` (stores model catalog key) |
| `kraken_market_radar.html` | 150 KB | **1** | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | `kraken_radar_v2` |
| `lexical_exhaust_cloud.html` | 167 KB | 0 | 0 | 0 | 1 | 0 | 1 | 0 | 0 | 0 | 1 | 0 | `lexical_exhaust_cloud.openrouter_key` & `.openrouter_models` |
| `maiba_rubric_evaluator.html` | 74 KB | 0 | 0 | 0 | 1 | 0 | 1 | 1 | 0 | 0 | 1 | 1 | `maiba.openrouter.apiKey` |
| `maiba_rubric_evaluator_response_quality.html` | 90 KB | 0 | 0 | 0 | 1 | 0 | 1 | 1 | 0 | 0 | 1 | 1 | `maibaResponseQuality:*` |
| `maiba_rubric_evaluator_v2.html` | 88 KB | 0 | 0 | 0 | 1 | 0 | 1 | 1 | 0 | 0 | 1 | 1 | `maiba.openrouter.apiKey` (+ OpenAI/Gemini keys) |
| `migration-watch.html` | 172 KB | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 1 | 1 | `migrationwatch.settings` |
| `model_explorer.html` | 130 KB | **1** | 0 | 0 | 0 | 1 | 1 | 0 | 1 | 0 | 1 | 0 | `model_explorer_state_v1`; multi-provider admin UI |
| `omarchy_omp.html` | 46 KB | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Minimal/embedded ref |
| `openai_image_batch_generator.html` | 100 KB | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 0 | 0 | 0 | 1 | Batch image generation |
| `quack_drawer_v2.html` | 142 KB | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | `qd2_settings` |
| `resume_job_matcher.html` | 74 KB | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | `junkdrawer.resumeMatcher.openRouterKey` |
| `stank-o-meter.html` | 199 KB | 0 | 1 | 0 | 1 | 1 | 1 | 1 | 0 | 0 | 1 | 1 | `stank.prefs.v1` |
| `the-red-flag-forecast.html` | 97 KB | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | `redflag-forecast-settings.json` |
| `ui-berry-3r-evaluator.html` | 159 KB | 0 | 1 | 0 | 1 | 0 | 0 | 1 | 0 | 0 | 1 | 1 | `berry3r.settings` |
| `ui-berry-3r-mhtml-workbench.html` | 326 KB | **1** | 1 | 0 | 1 | 0 | 0 | 1 | 0 | 0 | 1 | 1 | `openai/gpt-4.1-mini`; `berry3w.settings` |
| `ui-berry-3r-visual-evaluator.html` | 159 KB | 0 | 1 | 0 | 1 | 1 | 1 | 1 | 0 | 0 | 1 | 1 | Visual evaluator |
| `ui-jerry-evaluator.html` | 166 KB | 0 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | `uje.settings.v1` |
| `weather_nerd.html` | 67 KB | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | `openrouterKey`, `openrouterModels` (unscoped global names!) |
| `webdev-side-by-side-workbench.html` | 277 KB | 0 | 1 | 0 | 1 | 1 | 0 | 1 | 0 | 0 | 1 | 1 | `openai/gpt-4.1-mini`; `webdev-sbs.openrouter.v1`; also uses `/api/v1/audio/transcriptions` |
| `whatshouldIeat.html` | 61 KB | 0 | 1 | 0 | 1 | 1 | 0 | 1 | 1 | 0 | 1 | 1 | `openai/gpt-5.4-mini`; `whatShouldIEat.settings.v1` |
| `wildlife-field-recorder.html` | 547 KB | 0 | 1 | 0 | 1 | 1 | 1 | 1 | 0 | 0 | 1 | 1 | `wfr_settings`, `wfr_openrouter_catalog` (in IDB) |
| `wildlife-road-cruise-investigator.html` | 172 KB | 0 | 1 | **1** | 1 | 0 | 1 | 1 | 1 | 0 | 1 | 1 | `openai/gpt-4.1-mini`; `wrci.settings.v1`; retries without `response_format` on error |
| `zeitcloud.html` | 93 KB | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | `zeitcloud-settings.json` |

### Support / Non-App Files Mentioning OpenRouter (4 files)

- `openrouter.html` (27 KB) — end-user onboarding guide explaining "What the Heck Is an OpenRouter Key?" (note: uses the older purple/pink/blue neon aesthetic we are intentionally moving beyond in WASMtastic).
- `jd-storage.js` (4.6 KB) — tiny dependency-free guarded `localStorage` helper handling `QuotaExceededError` with optional eviction callbacks (reusable pattern!).
- `storage-manager.html` (88 KB) — cross-app storage inspector & health registry.
- `index.html` & `right-tool-for-the-job.html` — catalog/reference mentions only.

### Feature Coverage Totals (33 Active Junk Drawer Apps)

| Capability | Count / 33 | Coverage |
| :--- | ---: | ---: |
| SSE Streaming (`stream: true`) | 3 | 9% |
| Provider `<optgroup>` selector | 18 | 55% |
| Structured outputs (`response_format`) | 18 | 55% |
| `AbortController` cancellation | 14 | 42% |
| Retry / 429 handling | 19 | 58% |
| Cost estimation / `usage.cost` tracking | 5 | 15% |
| Tool calling (`tools`) | 2 | 6% |
| Key validation (`GET /api/v1/key`) | 1 | 3% |
| `jd-storage.js` guarded writes adopted | 0 | 0% (only `right-tool-for-the-job.html` & `storage-manager.html`) |

---

## 4. Key Patterns to Reuse vs. Shortcomings to Eliminate

### Reusable Patterns (Carry Forward)

1. **Non-throwing structured results** (`ledgerhound`, `dead-reckoning`): return `{ ok: false, errorCode, error, usage, latencyMs }` instead of crashing callers.
2. **Micro-USD integer cost accounting** (`ledgerhound`): avoid floating-point rounding drift; prefer OpenRouter `usage.cost` via `usage: { include: true }`, fall back to catalog pricing then pessimistic table, always mark `costReported: boolean`.
3. **Zero-cost credential verification** (`fixed-income-desk`): `GET /api/v1/key` confirms key validity without spending completion tokens.
4. **No silent paid retries** (`fixed-income-desk`): never auto-retry a failed paid completion without user intent or explicit idempotency guard.
5. **Reasoning budget mutual exclusion & provider routing** (`dead-reckoning`): never send both `reasoning.effort` and `reasoning.max_tokens`; support `require_parameters: true`.
6. **Capability check + graceful fallback** (`webdev-side-by-side-workbench`, `wildlife-road-cruise-investigator`): inspect model metadata before sending `response_format`, and verify actual returned JSON downstream.
7. **Secret redaction** (`ledgerhound/src/core/redact.ts`): scrub `sk-or-v1-*`, `Bearer`, query-param keys, and URL userinfo from all logs, error messages, and exported telemetry.
8. **Junk Drawer UX conventions** (`junkdrawer/AGENTS.md`): provider `<optgroup>` grouping, preserve previously saved model even if absent from refreshed catalog, never fetch `/models` before a key is supplied.
9. **Guarded storage writes** (`jd-storage.js`): catch `QuotaExceededError`, never corrupt previous good values, never store growing catalogs or blobs in `localStorage`.

### Inconsistencies & Shortcomings to Eliminate

1. **Key namespace fragmentation:** 30+ incompatible `localStorage` keys on one origin (`openrouterKey`, `maiba.openrouter.apiKey`, `fixed-income-desk.openrouter`, `lexical_exhaust_cloud.openrouter_key`, etc.), including unscoped global keys (`weather_nerd.html` uses `openrouterKey` and `openrouterModels`).
2. **Shared-origin storage pressure:** Several tools store raw `/api/v1/models` JSON catalogs (hundreds of KB each) directly inside the ~5 MB `localStorage` budget, risking cross-app `QuotaExceededError`.
3. **Inconsistent defaults:** Most apps default to `openai/gpt-4.1-mini`, while `whatshouldIeat.html` defaults to `openai/gpt-5.4-mini` and many omit defaults.
4. **Almost no streaming (9%), tool calling (6%), cost tracking (15%), or key validation (3%).**
5. **No hard session/workflow budget cap** in any browser app.
6. **No shared abort/timeout standard** (more than half omit `AbortController`).
7. **Zero automated redaction** across most browser error banners and state exports.
