import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BudgetGuard,
  MockAIProvider,
  OpenRouterProvider,
  buildOpenRouterAuthUrl,
  computeUsageCost,
  createCredentialStore,
  createPrefsStore,
  createSyncChannel,
  generatePkcePair,
  maskKeyFingerprint,
  normalizeModel,
  redactSecretsInText,
  selectModels,
  validateJsonSchema,
} from '../packages/ai-runtime/src/index.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

test('redactSecretsInText and maskKeyFingerprint scrub credentials cleanly', () => {
  const fakeKey = ['sk-or-v1', 'abcdef0123456789abcdef012345'].join('-');
  const scrubbed = redactSecretsInText(`Bearer ${fakeKey} https://u:p@example.com?api_key=xyz123`);
  assert.doesNotMatch(scrubbed, /abcdef0123456789/);
  assert.doesNotMatch(scrubbed, /xyz123/);
  assert.match(scrubbed, /\[REDACTED\]/);
  assert.equal(maskKeyFingerprint(fakeKey), 'sk-or-…2345');
  assert.equal(maskKeyFingerprint(''), 'Not configured');
});

test('three-way storage separation keeps prefs free of keys and session creds ephemeral', () => {
  const local = memoryStorage();
  const session = memoryStorage();
  const events = [];
  const sync = createSyncChannel(`test-${Math.random()}`);
  sync.subscribe((e) => events.push(e));

  const prefs = createPrefsStore({ localStorageImpl: local, syncChannel: sync });
  const creds = createCredentialStore({ sessionStorageImpl: session, syncChannel: sync });

  prefs.save({ defaultModel: 'google/gemini-2.5-flash', apiKey: 'must-be-stripped' });
  assert.equal(prefs.load().defaultModel, 'google/gemini-2.5-flash');
  assert.equal(prefs.load().apiKey, undefined);

  const fake = ['sk-or-v1', '11112222333344445555'].join('-');
  creds.set(fake, { source: 'manual' });
  assert.equal(creds.getKey(), fake);
  assert.equal(local._map.size, 1); // only prefs, never credentials
  assert.equal(events.some((e) => JSON.stringify(e).includes('11112222')), false);

  // Navigate to a new lab in the SAME tab: new CredentialStore reads same sessionStorage!
  const credsTabLab2 = createCredentialStore({ sessionStorageImpl: session, syncChannel: sync });
  assert.equal(credsTabLab2.getKey(), fake);

  creds.signOut();
  assert.equal(creds.getKey(), null);
  assert.equal(session._map.size, 0);
  sync.close();
});

test('cost accounting prefers reported usage.cost and BudgetGuard blocks overspend', () => {
  const rep = computeUsageCost('openai/gpt-4.1-mini', { prompt_tokens: 1000, completion_tokens: 500, cost: 0.0012 });
  assert.equal(rep.costReported, true);
  assert.equal(rep.costMicros, 1200);

  const est = computeUsageCost('openai/gpt-4.1-mini', { prompt_tokens: 1000, completion_tokens: 500 });
  assert.equal(est.costReported, false);
  assert.ok(est.costMicros > 0);

  const guard = new BudgetGuard(2000);
  assert.equal(guard.canAfford(1500), true);
  guard.record(1500);
  assert.equal(guard.canAfford(600), false);
  assert.equal(guard.remainingMicros, 500);
});

test('selectModels filters by capabilities and explains exclusions', () => {
  const catalog = [
    normalizeModel({
      id: 'a/full',
      supported_parameters: ['structured_outputs', 'tools'],
      pricing: { prompt: '0.000001', completion: '0.000002' },
    }),
    normalizeModel({
      id: 'b/basic',
      supported_parameters: ['tools'],
      pricing: { prompt: '0.0000001', completion: '0.0000002' },
    }),
  ];
  const res = selectModels(catalog, { require: { structuredOutput: true, toolCalling: true } });
  assert.deepEqual(res.matched.map((m) => m.id), ['a/full']);
  assert.equal(res.excluded[0].id, 'b/basic');
  assert.match(res.excluded[0].reasons[0], /structured_outputs/);
});

test('OpenRouterProvider validates keys, enforces schema locally, handles 401/402, and streams SSE', async () => {
  const session = memoryStorage();
  const creds = createCredentialStore({ sessionStorageImpl: session });
  creds.set(['sk-or-v1', 'mockedtestkey987654321'].join('-'));

  let mode = 'valid-key';
  const mockFetch = async (url, init) => {
    if (url.endsWith('/key')) {
      return new Response(JSON.stringify({ data: { label: 'test', limit_remaining: 4.5, usage: 0.5 } }), { status: 200 });
    }
    if (mode === '401') return new Response('unauthorized', { status: 401 });
    if (mode === '402') return new Response('credits exhausted', { status: 402 });
    if (mode === 'bad-schema') {
      return new Response(
        JSON.stringify({
          id: 'r1',
          model: 'openai/gpt-4.1-mini',
          choices: [{ message: { content: JSON.stringify({ wrong: 1 }) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 },
        }),
        { status: 200 },
      );
    }
    if (mode === 'stream') {
      const sse =
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"WASM"}}]}\n\n' +
        'data: {"usage":{"prompt_tokens":5,"completion_tokens":2,"cost":0.00001}}\n\n' +
        'data: [DONE]\n\n';
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    const body = JSON.parse(init.body);
    assert.equal(body.reasoning?.max_tokens, 200);
    assert.equal(body.reasoning?.effort, undefined); // mutual exclusion check
    return new Response(
      JSON.stringify({
        id: 'r2',
        model: 'openai/gpt-4.1-mini',
        choices: [{ message: { content: JSON.stringify({ ok: true }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0002 },
      }),
      { status: 200 },
    );
  };

  const provider = new OpenRouterProvider({ credentialStore: creds, fetchImpl: mockFetch, budgetGuard: new BudgetGuard(50_000) });

  const kv = await provider.validateCredential();
  assert.equal(kv.ok, true);
  assert.equal(kv.limitRemainingUsd, 4.5);

  mode = 'ok';
  const res = await provider.complete({
    model: 'openai/gpt-4.1-mini',
    messages: [{ role: 'user', content: 'hi' }],
    reasoningMaxTokens: 200,
    reasoningEffort: 'high',
    responseSchema: { name: 'test', schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } }, additionalProperties: false } },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.parsed, { ok: true });

  mode = 'bad-schema';
  const bad = await provider.complete({
    model: 'openai/gpt-4.1-mini',
    messages: [{ role: 'user', content: 'hi' }],
    responseSchema: { name: 'test', schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } } },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.errorCode, 'schema_mismatch');

  mode = '401';
  const r401 = await provider.complete({ model: 'openai/gpt-4.1-mini', messages: [] });
  assert.equal(r401.errorCode, 'revoked_or_invalid');
  assert.equal(creds.getMetadata().lastStatus, 'revoked_or_invalid');

  mode = '402';
  const r402 = await provider.complete({ model: 'openai/gpt-4.1-mini', messages: [] });
  assert.equal(r402.errorCode, 'credit_exhausted');

  mode = 'stream';
  let text = '';
  for await (const ev of provider.stream({ model: 'openai/gpt-4.1-mini', messages: [] })) {
    if (ev.type === 'text-delta') text += ev.text;
  }
  assert.equal(text, 'Hello WASM');
});

test('PKCE S256 pair and MockAIProvider work cleanly with zero network', async () => {
  const pair = await generatePkcePair();
  assert.equal(pair.method, 'S256');
  assert.ok(pair.codeVerifier.length >= 43);
  assert.ok(pair.codeChallenge.length >= 43);

  const session = memoryStorage();
  const { authUrl } = await buildOpenRouterAuthUrl({
    callbackUrl: 'https://wasmtastic.elasticbanana.com/runtime/ai-config/',
    sessionStorageImpl: session,
  });
  assert.match(authUrl, /^https:\/\/openrouter\.ai\/auth\?/);
  assert.match(authUrl, /code_challenge_method=S256/);

  const mock = new MockAIProvider();
  const res = await mock.complete({ model: 'openai/gpt-4.1-mini', messages: [] });
  assert.equal(res.ok, true);
  assert.equal(res.usage.costMicros, 0);

  const schemaErrs = validateJsonSchema({ a: 'x' }, { type: 'object', required: ['a'], properties: { a: { type: 'number' } } });
  assert.ok(schemaErrs.length === 1);
});

test('Item 10: estimateCostMicros, dynamic -1 pricing, CRLF SSE, stream budget guard, and public /models', async () => {
  // 1. catalogPricing uses exact 1e12 multiplier ($/tok -> micro-USD per 1M tokens)
  const { estimateCostMicros } = await import('../packages/ai-runtime/src/cost.js');
  // $0.000001/tok * 1,000,000 tok = $1.00 = 1,000,000 micro-USD
  assert.equal(
    estimateCostMicros('x/y', 1_000_000, 0, { promptPerTokenUsd: 0.000001, completionPerTokenUsd: 0.000002 }),
    1_000_000,
  );

  // 2. Dynamic router sentinel "-1" pricing normalizes to null (not cheapest!)
  const dynamicRouter = normalizeModel({
    id: 'openrouter/auto',
    pricing: { prompt: '-1', completion: '-1' },
    supported_parameters: ['tools'],
  });
  assert.equal(dynamicRouter.pricing, null);
  const realCheap = normalizeModel({
    id: 'acme/cheap',
    pricing: { prompt: '0.0000001', completion: '0.0000002' },
    supported_parameters: ['tools'],
  });
  const sorted = selectModels([dynamicRouter, realCheap], { require: { toolCalling: true } });
  assert.equal(sorted.matched[0].id, 'acme/cheap');

  // 3. CRLF SSE chunks + unauthenticated listModels + stream BudgetGuard block
  const session = memoryStorage();
  const creds = createCredentialStore({ sessionStorageImpl: session });
  let fetchCalled = 0;
  const mockFetch = async (url) => {
    fetchCalled += 1;
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'acme/free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'] }] }), { status: 200 });
    }
    const sse = 'data: {"choices":[{"delta":{"content":"CR"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"LF"}}]}';
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };

  const pubProvider = new OpenRouterProvider({ credentialStore: creds, fetchImpl: mockFetch, budgetGuard: new BudgetGuard(100) });
  const listRes = await pubProvider.listModels({ allowUnauthenticated: true });
  assert.equal(listRes.ok, true);
  assert.equal(listRes.models[0].id, 'acme/free');

  creds.set(['sk-or-v1', 'budgettestkey000000000'].join('-'));
  const beforeStreamFetch = fetchCalled;
  const blockedEvents = [];
  for await (const ev of pubProvider.stream({ model: 'openai/gpt-4.1-mini', maxOutputTokens: 1200, messages: [] })) {
    blockedEvents.push(ev);
  }
  assert.equal(blockedEvents[0].errorCode, 'budget_exceeded');
  assert.equal(fetchCalled, beforeStreamFetch); // blocked BEFORE hitting network!

  const crlfProvider = new OpenRouterProvider({ credentialStore: creds, fetchImpl: mockFetch, budgetGuard: new BudgetGuard(5_000_000) });
  let crlfText = '';
  for await (const ev of crlfProvider.stream({ model: 'acme/free', messages: [] })) {
    if (ev.type === 'text-delta') crlfText += ev.text;
  }
  assert.equal(crlfText, 'CRLF');
});
