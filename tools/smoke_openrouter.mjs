#!/usr/bin/env node
/**
 * Explicit, tightly capped authenticated OpenRouter smoke test for WASMtastic.
 *
 * - Requires a dedicated, explicitly authorized test key in OPENROUTER_TEST_KEY.
 * - Requires --confirm-spend to make paid calls.
 * - Hard client-side maximum of $0.05 (50,000 micro-USD). This is an
 *   estimate-based guard, not a provider-enforced spending cap.
 * - Uses only synthetic, non-sensitive inputs. Never loads sibling credentials.
 * - Prints redacted JSON; never prints the API key or raw prompts.
 *
 * Usage:
 *   OPENROUTER_TEST_KEY=... node tools/smoke_openrouter.mjs --confirm-spend
 */
import {
  BudgetGuard,
  OpenRouterProvider,
  PKCE_VERIFIER_KEY,
  buildOpenRouterAuthUrl,
  createCredentialStore,
  formatMicrosUsd,
  generatePkcePair,
  redactSecretsInText,
  selectModels,
} from '../packages/ai-runtime/src/index.js';
import { draftWorkflowWithAI, validateWorkflow } from '../experiments/agentforge/src/workflow.js';

const HARD_MAX_USD = 0.05;
const HARD_MAX_MICROS = Math.round(HARD_MAX_USD * 1_000_000);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    get size() {
      return map.size;
    },
  };
}

function argValue(flag, fallback = null) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const confirmSpend = process.argv.includes('--confirm-spend');
const requestedMaxUsd = Number(argValue('--max-usd', String(HARD_MAX_USD)));
const maxUsd = Number.isFinite(requestedMaxUsd) ? Math.min(HARD_MAX_USD, Math.max(0, requestedMaxUsd)) : HARD_MAX_USD;
const maxMicros = Math.round(maxUsd * 1_000_000);

const result = {
  ok: false,
  blocked: false,
  maxSpendUsd: maxUsd,
  maxSpendNote: 'Client-side estimate-based guard only; not a provider-enforced spending cap.',
  steps: {},
};

if (!confirmSpend) {
  result.blocked = true;
  result.blocker = 'Missing --confirm-spend. Pass --confirm-spend with an explicitly authorized test key.';
  console.log(JSON.stringify(result, null, 2));
  process.exit(2);
}

const apiKey = (process.env.OPENROUTER_TEST_KEY || '').trim();
if (!apiKey) {
  result.blocked = true;
  result.blocker =
    'OPENROUTER_TEST_KEY is not set. Provide a dedicated, explicitly authorized, tightly capped test key; do not reuse sibling credentials.';
  console.log(JSON.stringify(result, null, 2));
  process.exit(2);
}

const sessionStorage = memoryStorage();
const credentialStore = createCredentialStore({ sessionStorageImpl: sessionStorage });
credentialStore.set(apiKey, { source: 'manual' });
const budgetGuard = new BudgetGuard(maxMicros);
const provider = new OpenRouterProvider({
  credentialStore,
  budgetGuard,
  timeoutMs: 45_000,
});

const calls = [];
function recordUsage(label, usage) {
  if (!usage) return;
  calls.push({
    label,
    costMicros: usage.costMicros,
    costReported: usage.costReported,
    costBasis: usage.costBasis || (usage.costReported ? 'provider_reported' : 'estimated'),
    pricingSource: usage.pricingSource || null,
    pricingKind: usage.pricingKind || null,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
  });
}

try {
  // 1. Zero-cost credential validation.
  const cred = await provider.validateCredential();
  result.steps.credentialValidation = {
    ok: cred.ok,
    status: cred.status,
    limitRemainingUsd: cred.ok ? cred.limitRemainingUsd : null,
  };
  if (!cred.ok) {
    result.blocker = redactSecretsInText(cred.error || 'Credential validation failed.');
    console.log(JSON.stringify(result, null, 2));
    process.exit(1);
  }

  // 2. Model catalog + structured model selection (free).
  const list = await provider.listModels({ forceRefresh: true });
  if (!list.ok) throw new Error(list.error || 'Model catalog request failed');
  const selection = selectModels(list.models, {
    require: { structuredOutput: true, minContext: 8192 },
  });
  const fixedPriceMatches = selection.matched.filter((m) => m.pricing && m.pricingKind === 'known');
  const requestedModel = argValue('--model', null);
  const chosen =
    (requestedModel && list.models.find((m) => m.id === requestedModel)) ||
    list.models.find((m) => m.id === 'openai/gpt-4.1-mini' && m.pricingKind === 'known') ||
    fixedPriceMatches[0];
  if (!chosen) throw new Error('No fixed-priced structured-output model found in catalog');
  result.steps.modelSelection = {
    catalogCount: list.models.length,
    matchedStructured: selection.matched.length,
    selectedModel: chosen.id,
    selectedPricingKind: chosen.pricingKind,
    selectedPricingSource: chosen.pricing ? 'catalog' : 'unknown',
  };

  // 3. Structured workflow parameter generation using synthetic policy + headers only.
  const draft = await draftWorkflowWithAI({
    provider,
    model: chosen.id,
    policyText: 'Match POs by vendor and PO number, allow split shipments, flag variances over $1.00, 14 day window.',
    poHeaders: ['po_number', 'vendor', 'amount', 'po_date'],
    invoiceHeaders: ['invoice_number', 'vendor', 'po_number', 'amount', 'invoice_date', 'memo'],
  });
  recordUsage('structured-workflow-parameters', draft.usage);
  result.steps.structuredWorkflowParameters = draft.ok
    ? {
        ok: true,
        costMicros: draft.usage.costMicros,
        costReported: draft.usage.costReported,
        workflowValid: validateWorkflow(draft.workflow).length === 0,
        parameters: {
          name: draft.workflow.name,
          toleranceCents: draft.workflow.stages.find((s) => s.id === 'reconcile').params.toleranceCents,
          dateWindowDays: draft.workflow.stages.find((s) => s.id === 'reconcile').params.dateWindowDays,
          allowSplitPo: draft.workflow.stages.find((s) => s.id === 'reconcile').params.allowSplitPo,
        },
      }
    : { ok: false, errorCode: draft.errorCode, error: redactSecretsInText(draft.error || 'failed') };
  if (!draft.ok) throw new Error(`Structured workflow generation failed: ${draft.errorCode || draft.error}`);

  // 4. Streaming response handling.
  let streamText = '';
  let streamUsage = null;
  let streamError = null;
  let eventCount = 0;
  for await (const ev of provider.stream({
    model: chosen.id,
    messages: [{ role: 'user', content: 'Reply with exactly: WASMtastic streaming check OK.' }],
    maxOutputTokens: 40,
  })) {
    eventCount += 1;
    if (ev.type === 'text-delta') streamText += ev.text;
    if (ev.type === 'usage') {
      streamUsage = ev.computedUsage;
      recordUsage('streaming-response', ev.computedUsage);
    }
    if (ev.type === 'error') streamError = ev;
  }
  result.steps.streamingResponse = {
    ok: !streamError && streamText.trim().length > 0,
    eventCount,
    textReceivedChars: streamText.length,
    usage: streamUsage
      ? {
          promptTokens: streamUsage.promptTokens,
          completionTokens: streamUsage.completionTokens,
          costMicros: streamUsage.costMicros,
          costReported: streamUsage.costReported,
          pricingSource: streamUsage.pricingSource,
          pricingKind: streamUsage.pricingKind,
        }
      : null,
    errorCode: streamError?.errorCode || null,
  };
  if (streamError) throw new Error(`Streaming failed: ${streamError.errorCode || streamError.error}`);

  // 5. Reported vs estimated cost summary.
  const reportedMicros = calls.filter((c) => c.costReported).reduce((a, c) => a + c.costMicros, 0);
  const estimatedMicros = calls.filter((c) => !c.costReported).reduce((a, c) => a + c.costMicros, 0);
  result.cost = {
    calls,
    reportedMicros,
    reportedUsd: formatMicrosUsd(reportedMicros),
    estimatedMicros,
    estimatedUsd: formatMicrosUsd(estimatedMicros),
    totalTrackedMicros: budgetGuard.spentMicros,
    totalTrackedUsd: formatMicrosUsd(budgetGuard.spentMicros),
    budgetLimitUsd: formatMicrosUsd(budgetGuard.limitMicros),
    budgetSnapshot: budgetGuard.snapshot(),
  };

  // 6. Credential sign-out and session clearing.
  const beforeSignOut = {
    configured: credentialStore.getMetadata().configured,
    sessionStorageEntries: sessionStorage.size,
  };
  credentialStore.signOut();
  const afterSignOut = {
    configured: credentialStore.getMetadata().configured,
    getKeyNull: credentialStore.getKey() === null,
    sessionStorageEntries: sessionStorage.size,
  };
  const postSignOutValidation = await provider.validateCredential();
  result.steps.signOutAndSessionClearing = {
    ok:
      beforeSignOut.configured &&
      beforeSignOut.sessionStorageEntries > 0 &&
      afterSignOut.configured === false &&
      afterSignOut.getKeyNull &&
      afterSignOut.sessionStorageEntries === 0 &&
      postSignOutValidation.status === 'not_configured',
    beforeSignOut,
    afterSignOut,
    postSignOutStatus: postSignOutValidation.status,
  };

  // 7. OAuth PKCE S256 URL generation (offline; interactive callback exchange not run).
  const pkceSession = memoryStorage();
  const pair = await generatePkcePair();
  const { authUrl } = await buildOpenRouterAuthUrl({
    callbackUrl: 'https://wasmtastic.elasticbanana.com/runtime/ai-config/',
    sessionStorageImpl: pkceSession,
  });
  const parsedAuth = new URL(authUrl);
  const storedVerifier = pkceSession.getItem(PKCE_VERIFIER_KEY);
  const verifierDigest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(storedVerifier || ''));
  const expectedChallenge = Buffer.from(verifierDigest).toString('base64url');
  result.steps.oauthPkce = {
    ok:
      pair.method === 'S256' &&
      parsedAuth.searchParams.get('code_challenge_method') === 'S256' &&
      parsedAuth.searchParams.get('code_challenge') === expectedChallenge &&
      Boolean(storedVerifier) &&
      pkceSession.size === 1,
    method: pair.method,
    authUrlGenerated: true,
    callbackUrl: parsedAuth.searchParams.get('callback_url'),
    verifierStoredInSessionOnly: Boolean(storedVerifier),
    liveCallbackExchange: 'not exercised (requires interactive browser OAuth approval)',
  };

  result.ok =
    result.steps.credentialValidation.ok &&
    result.steps.structuredWorkflowParameters.ok &&
    result.steps.streamingResponse.ok &&
    result.steps.signOutAndSessionClearing.ok &&
    result.steps.oauthPkce.ok;
  result.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
} catch (err) {
  result.ok = false;
  result.error = redactSecretsInText(err instanceof Error ? err.message : String(err));
  result.cost = result.cost || { totalTrackedMicros: budgetGuard.spentMicros };
  console.log(JSON.stringify(result, null, 2));
  process.exit(1);
}
