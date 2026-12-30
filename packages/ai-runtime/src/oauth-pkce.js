/**
 * OpenRouter OAuth PKCE (S256) browser-native BYOK authorization helper.
 * Uses Web Crypto only. Verifier stays exclusively in sessionStorage and is deleted
 * immediately upon code exchange or cancellation.
 */
import { PKCE_VERIFIER_KEY } from './storage.js';

export const OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth';
export const OPENROUTER_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';

function base64UrlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function generatePkcePair() {
  const random = new Uint8Array(32);
  globalThis.crypto.getRandomValues(random);
  const codeVerifier = base64UrlEncode(random);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
  const codeChallenge = base64UrlEncode(new Uint8Array(digest));
  return { codeVerifier, codeChallenge, method: 'S256' };
}

export async function buildOpenRouterAuthUrl({ callbackUrl, sessionStorageImpl } = {}) {
  const pair = await generatePkcePair();
  const store = sessionStorageImpl ?? globalThis.sessionStorage;
  store?.setItem(PKCE_VERIFIER_KEY, pair.codeVerifier);

  const cb = callbackUrl || `${globalThis.location.origin}${globalThis.location.pathname}`;
  const url = new URL(OPENROUTER_AUTH_URL);
  url.searchParams.set('callback_url', cb);
  url.searchParams.set('code_challenge', pair.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return { authUrl: url.toString(), codeChallenge: pair.codeChallenge };
}

export async function exchangeOpenRouterAuthCode({
  code,
  fetchImpl = globalThis.fetch,
  sessionStorageImpl,
} = {}) {
  const store = sessionStorageImpl ?? globalThis.sessionStorage;
  const verifier = store?.getItem(PKCE_VERIFIER_KEY);
  // Always strip the transient verifier immediately on exchange attempt
  store?.removeItem(PKCE_VERIFIER_KEY);

  if (!code || !verifier) {
    return { ok: false, errorCode: 'pkce_missing', error: 'Missing authorization code or session PKCE verifier' };
  }

  const doFetch = fetchImpl.bind(globalThis);
  try {
    const res = await doFetch(OPENROUTER_EXCHANGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
    });
    if (!res.ok) {
      return { ok: false, errorCode: 'pkce_exchange_failed', error: `OpenRouter key exchange failed (HTTP ${res.status})` };
    }
    const data = await res.json();
    if (typeof data?.key !== 'string' || !data.key.trim()) {
      return { ok: false, errorCode: 'pkce_invalid_response', error: 'OpenRouter did not return a key' };
    }
    return { ok: true, key: data.key.trim() };
  } catch (err) {
    return { ok: false, errorCode: 'network_error', error: err instanceof Error ? err.message : String(err) };
  }
}

export function stripAuthCodeFromUrl() {
  try {
    const url = new URL(globalThis.location.href);
    const code = url.searchParams.get('code');
    if (!code) return null;
    url.searchParams.delete('code');
    globalThis.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
    return code;
  } catch {
    return null;
  }
}
