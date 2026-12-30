/**
 * Credential redaction & key fingerprinting.
 * Pure and dependency-free for browsers, Web Workers, Cloudflare Workers, and Node.js.
 */

const SENSITIVE_QUERY_PARAM =
  /([?&](?:api[-_]?key|apikey|token|key|secret|auth|access[-_]?token|password|sig|x[-_]?api[-_]?key)=)[^&#\s"'<>]+/gi;
const URL_USERINFO = /(https?:\/\/)[^/@\s"'<>]+@/gi;
const BEARER_TOKEN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi;
const OPENROUTER_KEY = /\bsk-or-v1-[A-Za-z0-9]{10,}\b/g;
const GENERIC_SK_KEY = /\bsk-[A-Za-z0-9_-]{20,}\b/g;

export function redactSecretsInText(text) {
  if (text == null) return '';
  return String(text)
    .replace(SENSITIVE_QUERY_PARAM, '$1[REDACTED]')
    .replace(URL_USERINFO, '$1[REDACTED]@')
    .replace(BEARER_TOKEN, '$1[REDACTED]')
    .replace(OPENROUTER_KEY, 'sk-or-v1-[REDACTED]')
    .replace(GENERIC_SK_KEY, 'sk-[REDACTED]');
}

export function maskKeyFingerprint(key) {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (!trimmed) return 'Not configured';
  if (trimmed.length <= 10) return '••••••';
  const prefix = trimmed.startsWith('sk-or-') ? 'sk-or-…' : `${trimmed.slice(0, 4)}…`;
  return `${prefix}${trimmed.slice(-4)}`;
}
