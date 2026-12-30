import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { buildCsp, deploymentEnvironment, secureResponse } from '../worker/index.mjs';

test('deploymentEnvironment defaults to preview on workers.dev and declared preview', () => {
  assert.equal(deploymentEnvironment('https://wasmtastic-preview.hmarquardt.workers.dev/', {}), 'preview');
  assert.equal(
    deploymentEnvironment('https://wasmtastic.elasticbanana.com/', { DEPLOYMENT_ENVIRONMENT: 'preview' }),
    'preview',
  );
  assert.equal(deploymentEnvironment('https://wasmtastic.elasticbanana.com/', {}), 'production');
});

test('preview CSP allows wasm-unsafe-eval, self fonts/scripts, BYOK OpenRouter, and blocks analytics & unsafe-eval', () => {
  const csp = buildCsp('preview');
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval';/);
  assert.match(csp, /connect-src 'self' https:\/\/openrouter\.ai;/);
  assert.match(csp, /font-src 'self';/);
  assert.match(csp, /img-src 'self' data:;/);
  assert.match(csp, /object-src 'none';/);
  assert.match(csp, /frame-ancestors 'none';/);
  assert.doesNotMatch(csp, /'unsafe-eval'/);
  assert.doesNotMatch(csp, /analytics\.aismallbizguru\.com/);
});

test('secureResponse applies noindex, nofollow, HSTS, and cache controls on preview', () => {
  const htmlRes = secureResponse(
    new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    'https://wasmtastic-preview.hmarquardt.workers.dev/',
    { environment: 'preview' },
  );
  assert.equal(htmlRes.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.equal(htmlRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(htmlRes.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(htmlRes.headers.get('Strict-Transport-Security'), 'max-age=31536000');
  assert.equal(htmlRes.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  assert.equal(htmlRes.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.match(htmlRes.headers.get('Cache-Control') || '', /no-transform/);

  const verRes = secureResponse(
    new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    'https://wasmtastic-preview.hmarquardt.workers.dev/version.json',
    { environment: 'preview' },
  );
  assert.equal(verRes.headers.get('Cache-Control'), 'no-store');
  assert.equal(verRes.headers.get('X-Robots-Tag'), 'noindex, nofollow');

  const fontRes = secureResponse(
    new Response('', { status: 200, headers: { 'Content-Type': 'font/woff2' } }),
    'https://wasmtastic-preview.hmarquardt.workers.dev/assets/fonts/syne-800.woff2',
    { environment: 'preview' },
  );
  assert.equal(fontRes.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
});

test('worker rejects non-GET/HEAD requests with 405 and security headers', async () => {
  const res = await worker.fetch(
    new Request('https://wasmtastic-preview.hmarquardt.workers.dev/', { method: 'POST' }),
    { DEPLOYMENT_ENVIRONMENT: 'preview', ASSETS: { fetch: async () => new Response('should not run') } },
  );
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
  assert.equal(res.headers.get('X-Robots-Tag'), 'noindex, nofollow');
});

test('worker passes GET through ASSETS binding and secures 404 responses', async () => {
  const res = await worker.fetch(
    new Request('https://wasmtastic-preview.hmarquardt.workers.dev/missing', { method: 'GET' }),
    {
      DEPLOYMENT_ENVIRONMENT: 'preview',
      ASSETS: { fetch: async () => new Response('<h1>404</h1>', { status: 404, headers: { 'Content-Type': 'text/html' } }) },
    },
  );
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.ok(res.headers.get('Content-Security-Policy'));
});
