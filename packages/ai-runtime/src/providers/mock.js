/**
 * Deterministic MockAIProvider for zero-cost testing, CI contract checks,
 * and offline preview demonstrations. Never makes network requests.
 */
import { normalizeModel } from './openrouter.js';

export const MOCK_CATALOG = [
  normalizeModel({
    id: 'openai/gpt-4.1-mini',
    name: 'OpenAI: GPT-4.1 Mini (Mock)',
    context_length: 1_047_576,
    pricing: { prompt: '0.0000004', completion: '0.0000016' },
    supported_parameters: ['structured_outputs', 'response_format', 'tools'],
    architecture: { input_modalities: ['text', 'image'] },
  }),
  normalizeModel({
    id: 'google/gemini-2.5-flash',
    name: 'Google: Gemini 2.5 Flash (Mock)',
    context_length: 1_048_576,
    pricing: { prompt: '0.0000003', completion: '0.0000025' },
    supported_parameters: ['structured_outputs', 'response_format', 'tools', 'reasoning'],
    architecture: { input_modalities: ['text', 'image', 'audio'] },
  }),
  normalizeModel({
    id: 'meta-llama/llama-3.3-70b-instruct',
    name: 'Meta: Llama 3.3 70B (Mock)',
    context_length: 131_072,
    pricing: { prompt: '0.00000012', completion: '0.0000003' },
    supported_parameters: ['tools'],
    architecture: { input_modalities: ['text'] },
  }),
];

export class MockAIProvider {
  id = 'mock';
  kind = 'local-mock';

  async validateCredential() {
    return { ok: true, status: 'valid', label: 'Mock Provider (No Network)', limitRemainingUsd: 0 };
  }

  async listModels() {
    return { ok: true, models: MOCK_CATALOG, source: 'mock' };
  }

  async complete(request) {
    const text = `Mock response for ${request.model} (0 network bytes, $0.000000)`;
    return {
      ok: true,
      provider: this.id,
      model: request.model,
      returnedModel: request.model,
      content: text,
      parsed: null,
      toolCalls: [],
      finishReason: 'stop',
      requestId: 'mock_req_001',
      usage: { promptTokens: 42, completionTokens: 18, reasoningTokens: 0, costMicros: 0, costReported: true },
      latencyMs: 1,
    };
  }

  async *stream(request) {
    const chunks = ['Mock ', 'stream ', 'complete ', `(${request.model}, `, '$0.00).'];
    for (const text of chunks) {
      yield { type: 'text-delta', text };
    }
    yield {
      type: 'usage',
      usage: { prompt_tokens: 42, completion_tokens: 12, cost: 0 },
      computedUsage: { promptTokens: 42, completionTokens: 12, reasoningTokens: 0, costMicros: 0, costReported: true },
    };
    yield { type: 'done', toolCalls: [] };
  }
}
