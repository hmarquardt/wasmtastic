/**
 * Three-way separated browser storage for @wasmtastic/ai-runtime:
 *   1. Non-secret preferences: localStorage (wasmtastic.ai.prefs.v1, < 4 KB, guarded)
 *   2. Model catalog cache: IndexedDB (wasmtastic-ai-cache / models, 6h TTL, <= 1,500 records)
 *   3. Credentials: SESSION-SCOPED ONLY (sessionStorage + memory)
 *      Persistent localStorage credential storage is intentionally deferred.
 *
 * BroadcastChannel("wasmtastic-ai-runtime") synchronizes status across tabs
 * without ever transmitting raw API keys.
 */

export const PREFS_KEY = 'wasmtastic.ai.prefs.v1';
export const LAB_PREFS_PREFIX = 'wasmtastic.ai.lab.';
export const SESSION_CRED_KEY = 'wasmtastic.ai.cred.session.v1';
export const PKCE_VERIFIER_KEY = 'wasmtastic.ai.pkce.verifier.v1';
export const CHANNEL_NAME = 'wasmtastic-ai-runtime';

export const CATALOG_DB_NAME = 'wasmtastic-ai-cache';
export const CATALOG_STORE_NAME = 'models';
export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
export const CATALOG_MAX_RECORDS = 1500;
const PREFS_MAX_BYTES = 4096;

export const DEFAULT_PREFS = Object.freeze({
  defaultModel: 'openai/gpt-4.1-mini',
  temperature: 0,
  maxOutputTokens: 1200,
  reasoningEffort: null,
  sessionBudgetMicros: 250_000, // $0.25 default client-side estimate threshold (not a provider cap)
  providerRouting: null,
});

function safeLocal(storageOverride) {
  if (storageOverride) return storageOverride;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function safeSession(storageOverride) {
  if (storageOverride) return storageOverride;
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function guardedSet(store, key, value) {
  if (!store) return { ok: false, error: 'Storage unavailable' };
  try {
    store.setItem(key, value);
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const quota = (err && err.name === 'QuotaExceededError') || /quota/i.test(msg);
    return { ok: false, quota, error: quota ? 'Storage quota exceeded' : msg };
  }
}

function guardedGet(store, key) {
  if (!store) return null;
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function guardedRemove(store, key) {
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // ignore storage errors on clear
  }
}

/**
 * Strip any credential-shaped keys defensively before persisting non-secret prefs.
 */
function stripSecrets(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (/api[-_]?key|secret|token|credential|authorization|password/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

export function createSyncChannel(name = CHANNEL_NAME) {
  const listeners = new Set();
  let bc = null;
  if (typeof globalThis.BroadcastChannel === 'function') {
    try {
      bc = new globalThis.BroadcastChannel(name);
      bc.addEventListener('message', (event) => {
        if (event && event.data && typeof event.data === 'object') {
          for (const fn of listeners) fn(event.data);
        }
      });
    } catch {
      bc = null;
    }
  }
  return {
    publish(type, payload = {}) {
      // Hard invariant: never broadcast raw keys over BroadcastChannel
      const safe = { type, ...stripSecrets(payload), ts: Date.now() };
      try {
        bc?.postMessage(safe);
      } catch {
        // ignore closed channel
      }
      for (const fn of listeners) fn(safe);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      listeners.clear();
      try {
        bc?.close();
      } catch {
        // ignore
      }
    },
  };
}

export function createPrefsStore({ localStorageImpl, syncChannel } = {}) {
  const local = safeLocal(localStorageImpl);

  function load() {
    const raw = guardedGet(local, PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    try {
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_PREFS, ...stripSecrets(parsed) };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  function save(partial) {
    const merged = { ...load(), ...stripSecrets(partial) };
    const serialized = JSON.stringify(merged);
    if (serialized.length > PREFS_MAX_BYTES) {
      return { ok: false, error: `Preferences exceed ${PREFS_MAX_BYTES}-byte limit` };
    }
    const res = guardedSet(local, PREFS_KEY, serialized);
    if (res.ok) syncChannel?.publish('prefs-updated', { defaultModel: merged.defaultModel });
    return { ...res, prefs: merged };
  }

  function loadLabOverride(slug) {
    const raw = guardedGet(local, `${LAB_PREFS_PREFIX}${slug}.v1`);
    if (!raw) return {};
    try {
      return stripSecrets(JSON.parse(raw));
    } catch {
      return {};
    }
  }

  function saveLabOverride(slug, partial) {
    const clean = stripSecrets({ ...loadLabOverride(slug), ...partial });
    const serialized = JSON.stringify(clean);
    if (serialized.length > 2048) {
      return { ok: false, error: 'Lab override exceeds 2048-byte limit' };
    }
    return { ...guardedSet(local, `${LAB_PREFS_PREFIX}${slug}.v1`, serialized), override: clean };
  }

  return { load, save, loadLabOverride, saveLabOverride };
}

/**
 * Session-scoped credential store (in-memory + sessionStorage).
 * Persists across subpath navigation within the same browser tab and clears automatically
 * when the tab closes. Persistent localStorage credential storage is intentionally deferred.
 */
export function createCredentialStore({ sessionStorageImpl, syncChannel } = {}) {
  const session = safeSession(sessionStorageImpl);
  let memoryCred = null;

  function hydrate() {
    if (memoryCred) return memoryCred;
    const raw = guardedGet(session, SESSION_CRED_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.key === 'string' && parsed.key.trim()) {
        memoryCred = {
          key: parsed.key.trim(),
          source: parsed.source === 'pkce' ? 'pkce' : 'manual',
          savedAtIso: typeof parsed.savedAtIso === 'string' ? parsed.savedAtIso : new Date().toISOString(),
          lastStatus: parsed.lastStatus || 'unverified',
          lastValidatedAtIso: parsed.lastValidatedAtIso || null,
          creditLimitUsd: typeof parsed.creditLimitUsd === 'number' ? parsed.creditLimitUsd : null,
        };
        return memoryCred;
      }
    } catch {
      guardedRemove(session, SESSION_CRED_KEY);
    }
    return null;
  }

  function set(key, { source = 'manual' } = {}) {
    const trimmed = typeof key === 'string' ? key.trim() : '';
    if (!trimmed) return { ok: false, error: 'API key is empty' };
    memoryCred = {
      key: trimmed,
      source: source === 'pkce' ? 'pkce' : 'manual',
      savedAtIso: new Date().toISOString(),
      lastStatus: 'unverified',
      lastValidatedAtIso: null,
      creditLimitUsd: null,
    };
    const res = guardedSet(session, SESSION_CRED_KEY, JSON.stringify(memoryCred));
    syncChannel?.publish('credential-status-changed', { configured: true, source: memoryCred.source });
    return { ok: res.ok, error: res.error, metadata: getMetadata() };
  }

  function getKey() {
    const c = hydrate();
    return c ? c.key : null;
  }

  function updateValidation({ status, creditLimitUsd = null }) {
    const c = hydrate();
    if (!c) return;
    c.lastStatus = status;
    c.lastValidatedAtIso = new Date().toISOString();
    c.creditLimitUsd = creditLimitUsd;
    guardedSet(session, SESSION_CRED_KEY, JSON.stringify(c));
    syncChannel?.publish('credential-status-changed', { configured: true, status });
  }

  function getMetadata() {
    const c = hydrate();
    if (!c) {
      return {
        configured: false,
        storageMode: 'session',
        source: null,
        lastStatus: 'none',
        savedAtIso: null,
        lastValidatedAtIso: null,
        creditLimitUsd: null,
      };
    }
    return {
      configured: true,
      storageMode: 'session',
      source: c.source,
      lastStatus: c.lastStatus,
      savedAtIso: c.savedAtIso,
      lastValidatedAtIso: c.lastValidatedAtIso,
      creditLimitUsd: c.creditLimitUsd,
    };
  }

  function signOut() {
    memoryCred = null;
    guardedRemove(session, SESSION_CRED_KEY);
    guardedRemove(session, PKCE_VERIFIER_KEY);
    syncChannel?.publish('credential-cleared', { configured: false });
  }

  return { set, getKey, updateValidation, getMetadata, signOut };
}

/**
 * Bounded IndexedDB model catalog cache (6h TTL, <= 1,500 records) with in-memory fallback.
 */
export function createCatalogCache({ ttlMs = CATALOG_TTL_MS, maxRecords = CATALOG_MAX_RECORDS } = {}) {
  let memEntry = null;

  function openDb() {
    if (typeof globalThis.indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const req = globalThis.indexedDB.open(CATALOG_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(CATALOG_STORE_NAME)) {
            db.createObjectStore(CATALOG_STORE_NAME, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function read(cacheKey = 'openrouter') {
    const now = Date.now();
    if (memEntry && memEntry.id === cacheKey && now - memEntry.fetchedAt < ttlMs) {
      return { models: memEntry.models, fetchedAt: memEntry.fetchedAt, source: 'memory' };
    }
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CATALOG_STORE_NAME, 'readonly');
        const req = tx.objectStore(CATALOG_STORE_NAME).get(cacheKey);
        req.onsuccess = () => {
          const val = req.result;
          if (val && Array.isArray(val.models) && now - val.fetchedAt < ttlMs) {
            memEntry = val;
            resolve({ models: val.models, fetchedAt: val.fetchedAt, source: 'indexeddb' });
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function write(models, cacheKey = 'openrouter') {
    const bounded = Array.isArray(models) ? models.slice(0, maxRecords) : [];
    const entry = { id: cacheKey, models: bounded, fetchedAt: Date.now() };
    memEntry = entry;
    const db = await openDb();
    if (!db) return { ok: true, backend: 'memory' };
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CATALOG_STORE_NAME, 'readwrite');
        tx.objectStore(CATALOG_STORE_NAME).put(entry);
        tx.oncomplete = () => resolve({ ok: true, backend: 'indexeddb' });
        tx.onerror = () => resolve({ ok: false, backend: 'memory' });
      } catch {
        resolve({ ok: false, backend: 'memory' });
      }
    });
  }

  async function clear() {
    memEntry = null;
    const db = await openDb();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(CATALOG_STORE_NAME, 'readwrite');
        tx.objectStore(CATALOG_STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  return { read, write, clear };
}
