import '/assets/lib/shell-bar.js';
import {
  MOCK_CATALOG,
  MockAIProvider,
  selectModels,
  defineWtAiConfig,
} from '/assets/lib/ai-runtime/index.js';

defineWtAiConfig();

const cfgEl = document.getElementById('ai-config');
const pkceEl = document.getElementById('pkce-preview');
const outEl = document.getElementById('sandbox-out');
const mock = new MockAIProvider();

cfgEl?.addEventListener('wt-pkce-url', (ev) => {
  if (!pkceEl) return;
  pkceEl.hidden = false;
  pkceEl.textContent = `PKCE S256 dry-run URL generated (sessionStorage verifier stored, zero redirect):\n${ev.detail.authUrl}`;
});

document.getElementById('btn-mock-stream')?.addEventListener('click', async () => {
  if (!outEl) return;
  outEl.textContent = '';
  const model = cfgEl?.controller?.activeModel() || 'openai/gpt-4.1-mini';
  for await (const ev of mock.stream({ model, messages: [{ role: 'user', content: 'test' }] })) {
    if (ev.type === 'text-delta') outEl.textContent += ev.text;
    if (ev.type === 'usage') {
      outEl.textContent += `\n\n[usage] costMicros=${ev.computedUsage.costMicros} reported=${ev.computedUsage.costReported}`;
    }
  }
});

document.getElementById('btn-filter-cap')?.addEventListener('click', () => {
  if (!outEl) return;
  const res = selectModels(MOCK_CATALOG, { require: { structuredOutput: true, toolCalling: true } });
  outEl.textContent =
    `MATCHED (${res.matched.length}):\n` +
    res.matched.map((m) => `  + ${m.id}`).join('\n') +
    `\n\nEXCLUDED (${res.excluded.length}):\n` +
    res.excluded.map((e) => `  - ${e.id}: ${e.reasons.join(', ')}`).join('\n');
});
