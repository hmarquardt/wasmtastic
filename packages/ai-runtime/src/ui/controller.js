/**
 * Headless configuration controller for @wasmtastic/ai-runtime.
 * Shared across custom UIs and the <wt-ai-config> Web Component.
 */
import { BudgetGuard, formatMicrosUsd } from '../cost.js';
import { buildOpenRouterAuthUrl, exchangeOpenRouterAuthCode, stripAuthCodeFromUrl } from '../oauth-pkce.js';
import { maskKeyFingerprint, redactSecretsInText } from '../redact.js';
import { OpenRouterProvider, selectModels } from '../providers/openrouter.js';
import { MOCK_CATALOG } from '../providers/mock.js';
import { createCatalogCache, createCredentialStore, createPrefsStore, createSyncChannel } from '../storage.js';

export function createConfigController({
  labSlug = null,
  fetchImpl = globalThis.fetch,
  localStorageImpl,
  sessionStorageImpl,
} = {}) {
  const syncChannel = createSyncChannel();
  const prefsStore = createPrefsStore({ localStorageImpl, syncChannel });
  const credentialStore = createCredentialStore({ sessionStorageImpl, syncChannel });
  const catalogCache = createCatalogCache();
  const initialPrefs = prefsStore.load();
  const budgetGuard = new BudgetGuard(initialPrefs.sessionBudgetMicros);
  const provider = new OpenRouterProvider({ fetchImpl, credentialStore, catalogCache, budgetGuard });

  const listeners = new Set();
  let state = {
    prefs: initialPrefs,
    labOverride: labSlug ? prefsStore.loadLabOverride(labSlug) : {},
    credential: credentialStore.getMetadata(),
    keyFingerprint: maskKeyFingerprint(credentialStore.getKey()),
    models: [],
    catalogSource: 'none',
    budget: budgetGuard.snapshot(),
    statusMessage: 'Idle. Credentials stay in sessionStorage for this browser tab only.',
    busy: false,
  };

  function emit() {
    state = {
      ...state,
      credential: credentialStore.getMetadata(),
      keyFingerprint: maskKeyFingerprint(credentialStore.getKey()),
      budget: budgetGuard.snapshot(),
    };
    for (const fn of listeners) fn(state);
  }

  const unsub = syncChannel.subscribe((msg) => {
    if (msg.type === 'prefs-updated') {
      state.prefs = prefsStore.load();
      budgetGuard.setLimit(state.prefs.sessionBudgetMicros);
    }
    emit();
  });

  async function handleOAuthCallbackIfPresent() {
    const code = stripAuthCodeFromUrl();
    if (!code) return null;
    state.busy = true;
    state.statusMessage = 'Completing OpenRouter OAuth PKCE exchange…';
    emit();
    const res = await exchangeOpenRouterAuthCode({ code, fetchImpl });
    state.busy = false;
    if (res.ok) {
      credentialStore.set(res.key, { source: 'pkce' });
      state.statusMessage = 'Connected via OpenRouter OAuth PKCE (session-only).';
    } else {
      state.statusMessage = redactSecretsInText(res.error);
    }
    emit();
    return res;
  }

  function saveManualKey(key) {
    const res = credentialStore.set(key, { source: 'manual' });
    state.statusMessage = res.ok
      ? 'Key saved in sessionStorage for this tab. Persists across WASMtastic subpaths until tab close.'
      : res.error;
    emit();
    return res;
  }

  async function validateKey() {
    state.busy = true;
    state.statusMessage = 'Validating credential via zero-cost GET /api/v1/key…';
    emit();
    const res = await provider.validateCredential();
    state.busy = false;
    state.statusMessage = res.ok
      ? `Valid key${res.limitRemainingUsd != null ? ` · $${res.limitRemainingUsd.toFixed(4)} remaining` : ''}.`
      : res.error;
    emit();
    return res;
  }

  async function loadModels({ forceRefresh = false } = {}) {
    state.busy = true;
    state.statusMessage = 'Loading public OpenRouter model catalog (no key required)…';
    emit();
    const res = await provider.listModels({ forceRefresh, allowUnauthenticated: true });
    state.busy = false;
    if (res.ok) {
      state.models = res.models;
      state.catalogSource = res.source;
      state.statusMessage = `Loaded ${res.models.length} models (${res.source}).`;
    } else {
      state.statusMessage = res.error;
    }
    emit();
    return res;
  }

  function loadMockCatalog() {
    state.models = MOCK_CATALOG;
    state.catalogSource = 'mock';
    state.statusMessage = `Loaded ${MOCK_CATALOG.length} mock models (zero network).`;
    emit();
  }

  function setModel(modelId) {
    if (labSlug) {
      prefsStore.saveLabOverride(labSlug, { modelId });
      state.labOverride = prefsStore.loadLabOverride(labSlug);
    } else {
      const res = prefsStore.save({ defaultModel: modelId });
      if (res.prefs) state.prefs = res.prefs;
    }
    state.statusMessage = `Selected model: ${modelId}`;
    emit();
  }

  function setBudgetUsd(usd) {
    const micros = Math.max(0, Math.round(Number(usd) * 1_000_000));
    const res = prefsStore.save({ sessionBudgetMicros: micros });
    if (res.prefs) state.prefs = res.prefs;
    budgetGuard.setLimit(micros);
    state.statusMessage = `Client-side session budget set to ${formatMicrosUsd(micros)} (estimate-based guard, not a guaranteed cap).`;
    emit();
  }

  async function startOAuthPkce(callbackUrl) {
    const { authUrl } = await buildOpenRouterAuthUrl({ callbackUrl });
    return authUrl;
  }

  function signOut() {
    credentialStore.signOut();
    state.statusMessage = 'Signed out. Key removed from memory and sessionStorage across all tabs.';
    emit();
  }

  function activeModel() {
    return (labSlug && state.labOverride?.modelId) || state.prefs.defaultModel;
  }

  return {
    provider,
    credentialStore,
    prefsStore,
    budgetGuard,
    selectModels,
    activeModel,
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      fn(state);
      return () => listeners.delete(fn);
    },
    saveManualKey,
    validateKey,
    loadModels,
    loadMockCatalog,
    setModel,
    setBudgetUsd,
    startOAuthPkce,
    handleOAuthCallbackIfPresent,
    signOut,
    destroy() {
      unsub();
      listeners.clear();
      syncChannel.close();
    },
  };
}
