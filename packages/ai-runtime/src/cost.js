/**
 * Integer micro-USD cost accounting (1 USD = 1,000,000 micros) and BudgetGuard.
 * Always distinguishes provider-reported cost from estimated cost.
 */

export const MICROS_PER_USD = 1_000_000;

/** Conservative fallback list prices (micro-USD per 1M tokens). */
export const FALLBACK_PRICE_TABLE = Object.freeze({
  'openai/gpt-4.1-mini': { prompt: 400_000, completion: 1_600_000 },
  'openai/gpt-4o-mini': { prompt: 150_000, completion: 600_000 },
  'google/gemini-2.5-flash': { prompt: 300_000, completion: 2_500_000 },
  'anthropic/claude-3.5-haiku': { prompt: 800_000, completion: 4_000_000 },
  'meta-llama/llama-3.3-70b-instruct': { prompt: 120_000, completion: 300_000 },
});

const PESSIMISTIC_PRICE = { prompt: 1_000_000, completion: 3_000_000 };

export function microsFromUsd(usd) {
  const n = typeof usd === 'number' ? usd : Number(usd);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * MICROS_PER_USD);
}

export function formatMicrosUsd(micros) {
  const safe = Number.isFinite(micros) ? Math.max(0, Math.round(micros)) : 0;
  return `$${(safe / MICROS_PER_USD).toFixed(6)}`;
}

export function estimateCostMicros(modelId, promptTokens, completionTokens, catalogPricing = null) {
  let promptPerMillion;
  let completionPerMillion;
  if (
    catalogPricing &&
    Number.isFinite(catalogPricing.promptPerTokenUsd) &&
    Number.isFinite(catalogPricing.completionPerTokenUsd) &&
    catalogPricing.promptPerTokenUsd >= 0 &&
    catalogPricing.completionPerTokenUsd >= 0
  ) {
    // $/token * 1,000,000 tokens/M * 1,000,000 micro-USD/$ = 1e12 micro-USD per 1M tokens
    promptPerMillion = catalogPricing.promptPerTokenUsd * 1e12;
    completionPerMillion = catalogPricing.completionPerTokenUsd * 1e12;
  } else {
    const p = FALLBACK_PRICE_TABLE[modelId] ?? PESSIMISTIC_PRICE;
    promptPerMillion = p.prompt;
    completionPerMillion = p.completion;
  }
  const pt = Math.max(0, Math.round(Number(promptTokens) || 0));
  const ct = Math.max(0, Math.round(Number(completionTokens) || 0));
  // Round up to avoid underestimating spend against hard caps
  return Math.ceil((pt * promptPerMillion) / MICROS_PER_USD) + Math.ceil((ct * completionPerMillion) / MICROS_PER_USD);
}

export function computeUsageCost(modelId, rawUsage = {}, catalogPricing = null) {
  const promptTokens = Number.isFinite(Number(rawUsage.prompt_tokens)) ? Math.round(Number(rawUsage.prompt_tokens)) : null;
  const completionTokens = Number.isFinite(Number(rawUsage.completion_tokens))
    ? Math.round(Number(rawUsage.completion_tokens))
    : null;
  const reasoningRaw =
    rawUsage.completion_tokens_details?.reasoning_tokens ?? rawUsage.native_tokens_reasoning ?? null;
  const reasoningTokens = reasoningRaw != null && Number.isFinite(Number(reasoningRaw)) ? Math.round(Number(reasoningRaw)) : 0;

  const reported = microsFromUsd(rawUsage.cost ?? rawUsage.total_cost);
  if (reported !== null) {
    return {
      promptTokens,
      completionTokens,
      reasoningTokens,
      costMicros: reported,
      costReported: true,
    };
  }
  return {
    promptTokens,
    completionTokens,
    reasoningTokens,
    costMicros: estimateCostMicros(modelId, promptTokens, completionTokens, catalogPricing),
    costReported: false,
  };
}

export class BudgetGuard {
  #limitMicros;
  #spentMicros = 0;
  #calls = 0;

  constructor(limitMicros = 250_000) {
    this.#limitMicros = Math.max(0, Math.round(Number(limitMicros) || 0));
  }

  get limitMicros() {
    return this.#limitMicros;
  }

  get spentMicros() {
    return this.#spentMicros;
  }

  get remainingMicros() {
    return Math.max(0, this.#limitMicros - this.#spentMicros);
  }

  get calls() {
    return this.#calls;
  }

  setLimit(limitMicros) {
    this.#limitMicros = Math.max(0, Math.round(Number(limitMicros) || 0));
  }

  canAfford(estimatedMicros = 0) {
    return this.#spentMicros + Math.max(0, Math.round(estimatedMicros)) <= this.#limitMicros;
  }

  record(costMicros) {
    const safe = Math.max(0, Math.round(Number(costMicros) || 0));
    this.#spentMicros += safe;
    this.#calls += 1;
    return this.snapshot();
  }

  reset() {
    this.#spentMicros = 0;
    this.#calls = 0;
  }

  snapshot() {
    return {
      limitMicros: this.#limitMicros,
      spentMicros: this.#spentMicros,
      remainingMicros: this.remainingMicros,
      calls: this.#calls,
    };
  }
}
