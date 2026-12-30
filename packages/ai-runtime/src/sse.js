/**
 * Incremental Server-Sent Events (SSE) parser for OpenAI/OpenRouter chat completions streaming.
 * Yields typed events: text-delta, reasoning-delta, tool-call-delta, usage, done, error.
 */

export async function* parseOpenRouterSse(response, { signal } = {}) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    yield { type: 'error', error: 'Response body is not streamable' };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const toolCallsByIndex = new Map();

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        yield { type: 'error', errorCode: 'aborted', error: 'Stream aborted by caller' };
        return;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let sepIndex;
      while ((sepIndex = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sepIndex);
        buffer = buffer.slice(sepIndex + 2);

        const dataLines = [];
        for (const rawLine of block.split('\n')) {
          const line = rawLine.replace(/\r$/, '');
          if (line.startsWith(':')) continue; // SSE comment/keepalive
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (dataLines.length === 0) continue;
        const payload = dataLines.join('\n');
        if (payload === '[DONE]') {
          yield { type: 'done', toolCalls: Array.from(toolCallsByIndex.values()) };
          return;
        }

        let parsed;
        try {
          parsed = JSON.parse(payload);
        } catch {
          yield { type: 'error', errorCode: 'parse_error', error: 'Malformed SSE JSON chunk' };
          continue;
        }

        if (parsed.error) {
          yield {
            type: 'error',
            errorCode: 'provider_error',
            error: typeof parsed.error.message === 'string' ? parsed.error.message : 'Stream error',
          };
          return;
        }

        const choice = parsed.choices?.[0];
        const delta = choice?.delta;
        if (typeof delta?.content === 'string' && delta.content.length > 0) {
          yield { type: 'text-delta', text: delta.content };
        }
        if (typeof delta?.reasoning === 'string' && delta.reasoning.length > 0) {
          yield { type: 'reasoning-delta', text: delta.reasoning };
        }
        if (Array.isArray(delta?.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = typeof tc.index === 'number' ? tc.index : 0;
            const cur = toolCallsByIndex.get(idx) ?? { id: tc.id || `call_${idx}`, name: '', argumentsJson: '' };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name += tc.function.name;
            if (tc.function?.arguments) cur.argumentsJson += tc.function.arguments;
            toolCallsByIndex.set(idx, cur);
            yield { type: 'tool-call-delta', index: idx, delta: { ...cur } };
          }
        }
        if (parsed.usage) {
          yield { type: 'usage', usage: parsed.usage, model: parsed.model || null, requestId: parsed.id || null };
        }
      }
    }
    // Flush trailing non-empty SSE block if server closed cleanly without final blank line
    const trailing = buffer.trim();
    if (trailing) {
      const dataLines = trailing
        .split('\n')
        .map((l) => l.replace(/\r$/, ''))
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart());
      if (dataLines.length > 0) {
        const payload = dataLines.join('\n');
        if (payload !== '[DONE]') {
          try {
            const parsed = JSON.parse(payload);
            const delta = parsed.choices?.[0]?.delta;
            if (typeof delta?.content === 'string' && delta.content.length > 0) {
              yield { type: 'text-delta', text: delta.content };
            }
            if (parsed.usage) {
              yield { type: 'usage', usage: parsed.usage, model: parsed.model || null, requestId: parsed.id || null };
            }
          } catch {
            yield { type: 'error', errorCode: 'parse_error', error: 'Malformed trailing SSE JSON chunk' };
          }
        }
      }
    }
    yield { type: 'done', toolCalls: Array.from(toolCallsByIndex.values()) };
  } finally {
    reader.releaseLock();
  }
}
