/**
 * OpenRouter provider adapter for @wasmtastic/ai-runtime.
 *
 * - Browser, Worker, and Node compatible (binds globalThis.fetch)
 * - Zero silent paid retries (retries only idempotent GET /models if requested)
 * - Reasoning budget mutual exclusion (never sends effort AND max_tokens together)
 * - Strict json_schema + local downstream validation ("verify, never assume")
 * - Clean 401/402/403 status transitions + secret redaction on every error
 */
import { BudgetGuard, computeUsageCost, estimateCostDetails } from '../cost.js';
import { redactSecretsInText } from '../redact.js';
import { validateJsonSchema } from '../schema.js';
import { parseOpenRouterSse } from '../sse.js';

export const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export function normalizeModel(raw) {
  if (!raw || typeof raw.id !== 'string') return null;
  const id = raw.id.trim();
  const slash = id.indexOf('/');
  const provider = slash > 0 ? id.slice(0, slash) : 'other';
  const supportedParams = Array.isArray(raw.supported_parameters) ? raw.supported_parameters : [];
  const inputModalities = Array.isArray(raw.architecture?.input_modalities)
    ? raw.architecture.input_modalities
    : ['text'];
  const rawPrompt = raw.pricing?.prompt;
  const rawCompletion = raw.pricing?.completion;
  const promptPrice = Number(rawPrompt);
  const completionPrice = Number(rawCompletion);
  const hasFixedPricing =
    rawPrompt !== undefined &&
    rawCompletion !== undefined &&
    rawPrompt !== null &&
    rawCompletion !== null &&
    Number.isFinite(promptPrice) &&
    Number.isFinite(completionPrice) &&
    promptPrice >= 0 &&
    completionPrice >= 0;
  const isDynamicPricing =
    !hasFixedPricing &&
    (String(rawPrompt) === '-1' ||
      String(rawCompletion) === '-1' ||
      (Number.isFinite(promptPrice) && promptPrice < 0) ||
      (Number.isFinite(completionPrice) && completionPrice < 0));

  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
    provider,
    contextLength: Number.isFinite(Number(raw.context_length)) ? Number(raw.context_length) : null,
    pricing: hasFixedPricing
      ? { promptPerTokenUsd: promptPrice, completionPerTokenUsd: completionPrice }
      : null,
    // Explicit pricing provenance: 'known' fixed price, 'dynamic' router sentinel
    // (e.g. openrouter/auto = -1), or 'unknown' missing/unparseable pricing.
    pricingKind: hasFixedPricing ? 'known' : isDynamicPricing ? 'dynamic' : 'unknown',
    capabilities: {
      structuredOutput: supportedParams.includes('structured_outputs') || supportedParams.includes('response_format'),
      toolCalling: supportedParams.includes('tools'),
      vision: inputModalities.includes('image'),
      audio: inputModalities.includes('audio'),
      reasoning: supportedParams.includes('reasoning') || supportedParams.includes('include_reasoning'),
    },
  };
}

export function selectModels(catalog, requirements = {}) {
  const req = requirements.require || {};
  const maxPromptMicrosPerMillion =
    typeof requirements.maxPromptPriceMicrosPerMillion === 'number'
      ? requirements.maxPromptPriceMicrosPerMillion
      : null;

  const matched = [];
  const excluded = [];

  for (const model of catalog) {
    const reasons = [];
    if (req.structuredOutput && !model.capabilities?.structuredOutput) reasons.push('no structured_outputs');
    if (req.toolCalling && !model.capabilities?.toolCalling) reasons.push('no tool_calling');
    if (req.vision && !model.capabilities?.vision) reasons.push('no vision input');
    if (req.audio && !model.capabilities?.audio) reasons.push('no audio input');
    if (req.minContext && (model.contextLength === null || model.contextLength < req.minContext)) {
      reasons.push(`context < ${req.minContext}`);
    }
    if (maxPromptMicrosPerMillion !== null) {
      if (!model.pricing) {
        reasons.push(`pricing ${model.pricingKind === 'dynamic' ? 'dynamic' : 'unknown'} (cannot verify price cap)`);
      } else {
        const promptMicrosPerM = model.pricing.promptPerTokenUsd * 1e12; // $/tok * 1e6 tok/M * 1e6 µ$/$
        if (promptMicrosPerM > maxPromptMicrosPerMillion) reasons.push('price above cap');
      }
    }
    if (reasons.length === 0) matched.push(model);
    else excluded.push({ id: model.id, reasons });
  }

  matched.sort((a, b) => {
    const ap = a.pricing ? a.pricing.promptPerTokenUsd : Number.POSITIVE_INFINITY;
    const bp = b.pricing ? b.pricing.promptPerTokenUsd : Number.POSITIVE_INFINITY;
    return ap !== bp ? ap - bp : a.id.localeCompare(b.id);
  });

  return { matched, excluded };
}

const textEncoder = new TextEncoder();

function utf8ByteLength(value) {
  return textEncoder.encode(String(value ?? '')).length;
}

/**
 * Conservative, request-specific input-token estimate for preflight budgeting.
 * Replaces the old fixed 800-token assumption. Uses UTF-8 bytes / 3 (more
 * conservative than typical ~4 chars per token for English), plus message
 * framing, tool schemas, response schemas, and fixed image allowances.
 */
export function estimateRequestInputTokens(request = {}) {
  const messages = Array.isArray(request.messages) ? request.messages : [];
  let bytes = 0;
  let imageParts = 0;

  for (const message of messages) {
    bytes += 24; // role / message framing overhead
    const content = message?.content;
    if (typeof content === 'string') {
      bytes += utf8ByteLength(content);
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (!part || typeof part !== 'object') {
          bytes += utf8ByteLength(JSON.stringify(part ?? null));
          continue;
        }
        if (part.type === 'text' && typeof part.text === 'string') {
          bytes += utf8ByteLength(part.text) + 8;
        } else if (part.type === 'image_url' || part.type === 'input_image') {
          imageParts += 1;
          bytes += 64;
        } else if (part.type === 'input_audio') {
          bytes += utf8ByteLength(JSON.stringify(part)) + 1024;
        } else {
          bytes += utf8ByteLength(JSON.stringify(part));
        }
      }
    } else if (content != null) {
      bytes += utf8ByteLength(JSON.stringify(content));
    }
  }

  if (Array.isArray(request.tools) && request.tools.length > 0) {
    bytes += utf8ByteLength(JSON.stringify(request.tools)) + request.tools.length * 16;
  }
  if (request.responseSchema) {
    bytes += utf8ByteLength(JSON.stringify(request.responseSchema)) + 32;
  }

  return Math.max(16, 16 + Math.ceil(bytes / 3) + imageParts * 1000);
}

export function estimateRequestOutputTokens(request = {}) {
  const maxOut = Number.isFinite(Number(request.maxOutputTokens))
    ? Math.max(0, Math.round(Number(request.maxOutputTokens)))
    : 1200;
  const reasoning = Number.isFinite(Number(request.reasoningMaxTokens))
    ? Math.max(0, Math.round(Number(request.reasoningMaxTokens)))
    : 0;
  return Math.max(maxOut, reasoning);
}

export function estimateRequestCost(request = {}, { catalogPricing = null, pricingKind = null } = {}) {
  const promptTokens = estimateRequestInputTokens(request);
  const completionTokens = estimateRequestOutputTokens(request);
  const details = estimateCostDetails(
    request.model,
    promptTokens,
    completionTokens,
    catalogPricing,
    pricingKind,
  );
  return {
    ...details,
    promptTokens,
    completionTokens,
  };
}

function mergeSignals(callerSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  return {
    signal: controller.signal,
    wasTimeout: () => timedOut,
    cleanup() {
      if (timer) clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    },
  };
}

function classifyHttpError(status) {
  if (status === 401) return 'revoked_or_invalid';
  if (status === 402) return 'credit_exhausted';
  if (status === 403) return 'key_disabled';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'provider_unavailable';
  return 'request_rejected';
}

export class OpenRouterProvider {
  id = 'openrouter';
  kind = 'remote';
  #baseUrl;
  #referer;
  #title;
  #fetch;
  #timeoutMs;
  #credentialStore;
  #catalogCache;
  #budget;
  #onTelemetry;
  #catalogById = new Map();

  constructor({
    baseUrl = DEFAULT_OPENROUTER_BASE_URL,
    referer = 'https://wasmtastic.elasticbanana.com',
    title = 'WASM//TASTIC',
    fetchImpl = globalThis.fetch,
    timeoutMs = 30_000,
    credentialStore,
    catalogCache = null,
    budgetGuard = new BudgetGuard(),
    onTelemetry = null,
  } = {}) {
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#referer = referer;
    this.#title = title;
    this.#fetch = fetchImpl.bind(globalThis);
    this.#timeoutMs = timeoutMs;
    this.#credentialStore = credentialStore;
    this.#catalogCache = catalogCache;
    this.#budget = budgetGuard;
    this.#onTelemetry = typeof onTelemetry === 'function' ? onTelemetry : null;
  }

  get budget() {
    return this.#budget;
  }

  #headers(apiKey) {
    return {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': this.#referer,
      'X-Title': this.#title,
    };
  }

  #emit(event) {
    if (this.#onTelemetry) {
      try {
        this.#onTelemetry({ provider: this.id, ...event });
      } catch {
        // telemetry failures must never break inference
      }
    }
  }

  /**
   * Zero-cost credential check via GET /api/v1/key (spends zero completion tokens).
   */
  async validateCredential({ signal } = {}) {
    const apiKey = this.#credentialStore?.getKey();
    if (!apiKey) {
      return { ok: false, status: 'not_configured', error: 'No OpenRouter key is configured in this session.' };
    }
    const merged = mergeSignals(signal, 15_000);
    try {
      const res = await this.#fetch(`${this.#baseUrl}/key`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}`, 'HTTP-Referer': this.#referer, 'X-Title': this.#title },
        signal: merged.signal,
      });
      if (!res.ok) {
        const errorCode = classifyHttpError(res.status);
        this.#credentialStore?.updateValidation({ status: errorCode, creditLimitUsd: null });
        return {
          ok: false,
          httpStatus: res.status,
          status: errorCode,
          error: redactSecretsInText(`OpenRouter rejected credential (HTTP ${res.status}).`),
        };
      }
      const json = await res.json();
      const limitRemaining = typeof json?.data?.limit_remaining === 'number' ? json.data.limit_remaining : null;
      this.#credentialStore?.updateValidation({ status: 'valid', creditLimitUsd: limitRemaining });
      return {
        ok: true,
        status: 'valid',
        label: typeof json?.data?.label === 'string' ? redactSecretsInText(json.data.label) : null,
        limitRemainingUsd: limitRemaining,
        usageUsd: typeof json?.data?.usage === 'number' ? json.data.usage : null,
      };
    } catch (err) {
      const code = merged.wasTimeout() ? 'timeout' : err?.name === 'AbortError' ? 'aborted' : 'network_error';
      return { ok: false, status: code, error: redactSecretsInText(err instanceof Error ? err.message : String(err)) };
    } finally {
      merged.cleanup();
    }
  }

  /**
   * Fetch & normalize /api/v1/models (only called when credential exists unless allowUnauthenticated=true).
   */
  async listModels({ forceRefresh = false, allowUnauthenticated = false, signal } = {}) {
    const apiKey = this.#credentialStore?.getKey();
    if (!apiKey && !allowUnauthenticated) {
      return { ok: false, models: [], errorCode: 'not_configured', error: 'Add an OpenRouter key before loading models.' };
    }
    if (!forceRefresh && this.#catalogCache) {
      const cached = await this.#catalogCache.read('openrouter');
      if (cached) {
        this.#catalogById = new Map(cached.models.map((m) => [m.id, m]));
        return { ok: true, models: cached.models, source: cached.source };
      }
    }

    const merged = mergeSignals(signal, 20_000);
    const headers = { 'HTTP-Referer': this.#referer, 'X-Title': this.#title };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    try {
      const res = await this.#fetch(`${this.#baseUrl}/models`, { method: 'GET', headers, signal: merged.signal });
      if (!res.ok) {
        return {
          ok: false,
          models: [],
          httpStatus: res.status,
          errorCode: classifyHttpError(res.status),
          error: redactSecretsInText(`Failed to load model catalog (HTTP ${res.status}).`),
        };
      }
      const json = await res.json();
      if (!Array.isArray(json?.data)) {
        return { ok: false, models: [], errorCode: 'invalid_catalog', error: 'Unexpected model catalog format.' };
      }
      const models = json.data.map(normalizeModel).filter(Boolean).slice(0, 1500);
      this.#catalogById = new Map(models.map((m) => [m.id, m]));
      if (this.#catalogCache) await this.#catalogCache.write(models, 'openrouter');
      return { ok: true, models, source: 'network' };
    } catch (err) {
      const code = merged.wasTimeout() ? 'timeout' : err?.name === 'AbortError' ? 'aborted' : 'network_error';
      return { ok: false, models: [], errorCode: code, error: redactSecretsInText(err instanceof Error ? err.message : String(err)) };
    } finally {
      merged.cleanup();
    }
  }

  #buildRequestBody(request, { stream = false } = {}) {
    const body = {
      model: request.model,
      messages: request.messages,
      temperature: request.temperature ?? 0,
      max_tokens: request.maxOutputTokens ?? 1200,
      usage: { include: true },
      stream,
    };
    if (Array.isArray(request.tools) && request.tools.length > 0) {
      body.tools = request.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      body.tool_choice = request.toolChoice ?? 'auto';
      if (request.parallelToolCalls === false) body.parallel_tool_calls = false;
    }
    if (request.responseSchema) {
      body.response_format = {
        type: 'json_schema',
        json_schema: {
          name: request.responseSchema.name || 'output',
          strict: true,
          schema: request.responseSchema.schema,
        },
      };
    }
    // Mutual-exclusion guard (per dead-reckoning): never send BOTH effort and max_tokens
    if (request.reasoningDisabled) body.reasoning = { enabled: false };
    else if (request.reasoningMaxTokens) body.reasoning = { max_tokens: request.reasoningMaxTokens };
    else if (request.reasoningEffort) body.reasoning = { effort: request.reasoningEffort };

    if (request.providerRouting) {
      body.provider = {
        order: request.providerRouting.order,
        require_parameters: Boolean(request.providerRouting.requireParameters),
        allow_fallbacks: Boolean(request.providerRouting.allowFallbacks),
      };
    }
    return body;
  }

  async complete(request) {
    const started = Date.now();
    const apiKey = this.#credentialStore?.getKey();
    const base = { provider: this.id, model: request.model };

    if (!apiKey) {
      return {
        ...base,
        ok: false,
        content: null,
        parsed: null,
        toolCalls: [],
        usage: { promptTokens: null, completionTokens: null, reasoningTokens: 0, costMicros: 0, costReported: false },
        latencyMs: 0,
        errorCode: 'not_configured',
        error: 'No OpenRouter key is configured in this session.',
      };
    }

    const catalogModel = this.#catalogById.get(request.model);
    const catalogPricing = catalogModel?.pricing ?? null;
    const pricingKind = catalogModel?.pricingKind ?? null;
    const preEstimate = estimateRequestCost(request, { catalogPricing, pricingKind });
    if (!this.#budget.canAfford(request.skipPreBudgetCheck ? 0 : preEstimate.costMicros)) {
      return {
        ...base,
        ok: false,
        content: null,
        parsed: null,
        toolCalls: [],
        usage: { promptTokens: null, completionTokens: null, reasoningTokens: 0, costMicros: 0, costReported: true },
        latencyMs: 0,
        errorCode: 'budget_exceeded',
        error:
          'Client-side budget estimate prevents starting this request (estimate-based guard, not a provider-enforced cap).',
        budgetEstimate: preEstimate,
      };
    }

    const merged = mergeSignals(request.signal, request.timeoutMs ?? this.#timeoutMs);
    const bodyJson = JSON.stringify(this.#buildRequestBody(request, { stream: false }));

    try {
      const res = await this.#fetch(`${this.#baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.#headers(apiKey),
        body: bodyJson,
        signal: merged.signal,
      });
      const rawText = await res.text();
      const latencyMs = Date.now() - started;

      if (!res.ok) {
        const errorCode = classifyHttpError(res.status);
        if (res.status === 401 || res.status === 402 || res.status === 403) {
          this.#credentialStore?.updateValidation({ status: errorCode });
        }
        return {
          ...base,
          ok: false,
          httpStatus: res.status,
          content: null,
          parsed: null,
          toolCalls: [],
          usage: { promptTokens: null, completionTokens: null, reasoningTokens: 0, costMicros: 0, costReported: false },
          latencyMs,
          errorCode,
          error: redactSecretsInText(rawText.slice(0, 240) || `HTTP ${res.status}`),
        };
      }

      const json = JSON.parse(rawText);
      const choice = json?.choices?.[0];
      const message = choice?.message ?? {};
      const content = typeof message.content === 'string' ? message.content : null;
      const toolCalls = Array.isArray(message.tool_calls)
        ? message.tool_calls.map((tc, i) => ({
            id: tc.id || `call_${i}`,
            name: tc.function?.name || '',
            argumentsJson: typeof tc.function?.arguments === 'string' ? tc.function.arguments : '{}',
          }))
        : [];
      const usage = computeUsageCost(request.model, json?.usage || {}, catalogPricing, pricingKind);
      this.#budget.record(usage.costMicros);

      // Verify structured output schema locally if requested
      let parsed = null;
      if (request.responseSchema && content !== null) {
        try {
          parsed = JSON.parse(content);
        } catch {
          return {
            ...base,
            ok: false,
            content,
            parsed: null,
            toolCalls,
            usage,
            latencyMs,
            requestId: json?.id || null,
            returnedModel: json?.model || null,
            errorCode: 'schema_invalid_json',
            error: 'Provider returned invalid JSON despite response_format.',
          };
        }
        const schemaErrors = validateJsonSchema(parsed, request.responseSchema.schema);
        if (schemaErrors.length > 0) {
          return {
            ...base,
            ok: false,
            content,
            parsed,
            toolCalls,
            usage,
            latencyMs,
            requestId: json?.id || null,
            returnedModel: json?.model || null,
            errorCode: 'schema_mismatch',
            error: `Structured output failed local validation: ${schemaErrors[0]}`,
            schemaErrors,
          };
        }
      }

      this.#emit({
        model: request.model,
        returnedModel: json?.model || null,
        requestId: json?.id || null,
        latencyMs,
        bytesSent: bodyJson.length,
        bytesReceived: rawText.length,
        ...usage,
      });

      return {
        ...base,
        ok: true,
        content,
        parsed,
        toolCalls,
        finishReason: choice?.finish_reason ?? null,
        returnedModel: json?.model ?? null,
        requestId: json?.id ?? null,
        usage,
        budgetEstimate: preEstimate,
        latencyMs,
      };
    } catch (err) {
      const code = merged.wasTimeout() ? 'timeout' : err?.name === 'AbortError' ? 'aborted' : 'network_error';
      return {
        ...base,
        ok: false,
        content: null,
        parsed: null,
        toolCalls: [],
        usage: { promptTokens: null, completionTokens: null, reasoningTokens: 0, costMicros: 0, costReported: false },
        latencyMs: Date.now() - started,
        errorCode: code,
        error: redactSecretsInText(err instanceof Error ? err.message : String(err)),
      };
    } finally {
      merged.cleanup();
    }
  }

  async *stream(request) {
    const apiKey = this.#credentialStore?.getKey();
    if (!apiKey) {
      yield { type: 'error', errorCode: 'not_configured', error: 'No OpenRouter key is configured in this session.' };
      return;
    }
    const catalogModel = this.#catalogById.get(request.model);
    const catalogPricing = catalogModel?.pricing ?? null;
    const pricingKind = catalogModel?.pricingKind ?? null;
    const preEstimate = estimateRequestCost(request, { catalogPricing, pricingKind });
    if (!this.#budget.canAfford(request.skipPreBudgetCheck ? 0 : preEstimate.costMicros)) {
      yield {
        type: 'error',
        errorCode: 'budget_exceeded',
        error:
          'Client-side budget estimate prevents starting this stream (estimate-based guard, not a provider-enforced cap).',
        budgetEstimate: preEstimate,
      };
      return;
    }
    const merged = mergeSignals(request.signal, request.timeoutMs ?? this.#timeoutMs);

    try {
      const res = await this.#fetch(`${this.#baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.#headers(apiKey),
        body: JSON.stringify(this.#buildRequestBody(request, { stream: true })),
        signal: merged.signal,
      });
      if (!res.ok) {
        const errorCode = classifyHttpError(res.status);
        if (res.status === 401 || res.status === 402 || res.status === 403) {
          this.#credentialStore?.updateValidation({ status: errorCode });
        }
        yield { type: 'error', errorCode, httpStatus: res.status, error: `Stream request failed (HTTP ${res.status})` };
        return;
      }
      for await (const ev of parseOpenRouterSse(res, { signal: merged.signal })) {
        if (ev.type === 'usage') {
          const usage = computeUsageCost(request.model, ev.usage, catalogPricing, pricingKind);
          this.#budget.record(usage.costMicros);
          yield { ...ev, computedUsage: usage, budgetEstimate: preEstimate };
        } else {
          yield ev;
        }
      }
    } catch (err) {
      const code = merged.wasTimeout() ? 'timeout' : err?.name === 'AbortError' ? 'aborted' : 'network_error';
      yield { type: 'error', errorCode: code, error: redactSecretsInText(err instanceof Error ? err.message : String(err)) };
    } finally {
      merged.cleanup();
    }
  }
}
