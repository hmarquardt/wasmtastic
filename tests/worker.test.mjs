import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { buildCsp, deploymentEnvironment, inferAssetContentType, secureResponse } from '../worker/index.mjs';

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
  assert.match(csp, /media-src 'self' blob: data:;/);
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

test('secureResponse infers Media Foundry and local preview MIME types', () => {
  assert.equal(inferAssetContentType('/assets/lib/media-foundry/ffmpeg-core.wasm.gz'), 'application/gzip');
  assert.equal(inferAssetContentType('/experiments/media-foundry/demo/broadcast-test-card.webm'), 'video/webm');
  assert.equal(inferAssetContentType('/experiments/media-foundry/demo/field-tone.wav'), 'audio/wav');
});

test('secureResponse supplies application/octet-stream for ONNX assets when asset store omits Content-Type', () => {
  assert.equal(inferAssetContentType('/assets/lib/papersignal/models/det_ppocrv5_mobile.onnx'), 'application/octet-stream');
  const res = secureResponse(
    new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    'https://wasmtastic-preview.hmarquardt.workers.dev/assets/lib/papersignal/models/det_ppocrv5_mobile.onnx',
    { environment: 'preview' },
  );
  assert.equal(res.headers.get('Content-Type'), 'application/octet-stream');
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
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

import { canonicalRedirect } from '../worker/index.mjs';

test('production environment recognizes apex and www hosts; preview remains isolated', () => {
  assert.equal(deploymentEnvironment('https://wasmtastic.elasticbanana.com/', {}), 'production');
  assert.equal(deploymentEnvironment('https://www.wasmtastic.elasticbanana.com/', {}), 'production');
  assert.equal(deploymentEnvironment('https://wasmtastic-preview.hmarquardt.workers.dev/', {}), 'preview');
  assert.equal(
    deploymentEnvironment('https://wasmtastic.elasticbanana.com/', { DEPLOYMENT_ENVIRONMENT: 'preview' }),
    'preview',
  );
});

test('production CSP allows CFLab collector and OpenRouter BYOK without unsafe-eval', () => {
  const csp = buildCsp('production');
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval';/);
  assert.match(csp, /connect-src 'self' https:\/\/openrouter\.ai https:\/\/analytics\.aismallbizguru\.com;/);
  assert.match(csp, /media-src 'self' blob: data:;/);
  assert.doesNotMatch(csp, /'unsafe-eval'/);
  assert.doesNotMatch(csp, /'unsafe-inline'/);
  assert.doesNotMatch(csp, /http:\/\//);
});

test('production secureResponse omits noindex on public pages, keeps it on 404 and utility routes', () => {
  const publicRes = secureResponse(
    new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    'https://wasmtastic.elasticbanana.com/',
    { environment: 'production' },
  );
  assert.equal(publicRes.headers.get('X-Robots-Tag'), null);
  assert.equal(publicRes.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  assert.match(publicRes.headers.get('Content-Security-Policy') || '', /analytics\.aismallbizguru\.com/);

  const notFound = secureResponse(
    new Response('not found', { status: 404, headers: { 'Content-Type': 'text/html' } }),
    'https://wasmtastic.elasticbanana.com/missing',
    { environment: 'production' },
  );
  assert.equal(notFound.headers.get('X-Robots-Tag'), 'noindex, nofollow');

  const utility = secureResponse(
    new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    'https://wasmtastic.elasticbanana.com/runtime/ai-config/',
    { environment: 'production' },
  );
  assert.equal(utility.headers.get('X-Robots-Tag'), 'noindex, nofollow');
});

test('canonicalRedirect enforces www -> apex and http -> https on production only', () => {
  const www = canonicalRedirect('https://www.wasmtastic.elasticbanana.com/experiments/agentforge/?a=1', 'production');
  assert.equal(www.status, 308);
  assert.equal(www.headers.get('Location'), 'https://wasmtastic.elasticbanana.com/experiments/agentforge/?a=1');

  const http = canonicalRedirect('http://wasmtastic.elasticbanana.com/path?q=1', 'production');
  assert.equal(http.status, 308);
  assert.equal(http.headers.get('Location'), 'https://wasmtastic.elasticbanana.com/path?q=1');

  assert.equal(canonicalRedirect('https://wasmtastic.elasticbanana.com/', 'production'), null);
  assert.equal(canonicalRedirect('https://www.wasmtastic.elasticbanana.com/', 'preview'), null);
  assert.equal(canonicalRedirect('http://wasmtastic-preview.hmarquardt.workers.dev/', 'preview'), null);
});

test('production worker redirects canonical host before asset fetch and serves production headers', async () => {
  let assetCalls = 0;
  const env = {
    DEPLOYMENT_ENVIRONMENT: 'production',
    ASSETS: {
      fetch: async () => {
        assetCalls += 1;
        return new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      },
    },
  };
  const redirectRes = await worker.fetch(
    new Request('https://www.wasmtastic.elasticbanana.com/experiments/agentforge/?x=1'),
    env,
  );
  assert.equal(redirectRes.status, 308);
  assert.equal(redirectRes.headers.get('Location'), 'https://wasmtastic.elasticbanana.com/experiments/agentforge/?x=1');
  assert.equal(assetCalls, 0);

  const okRes = await worker.fetch(new Request('https://wasmtastic.elasticbanana.com/'), env);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('X-Robots-Tag'), null);
  assert.equal(assetCalls, 1);

  const previewRes = await worker.fetch(
    new Request('https://wasmtastic-preview.hmarquardt.workers.dev/'),
    { DEPLOYMENT_ENVIRONMENT: 'preview', ASSETS: { fetch: async () => new Response('ok', { status: 200 }) } },
  );
  assert.equal(previewRes.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.doesNotMatch(previewRes.headers.get('Content-Security-Policy') || '', /analytics\.aismallbizguru\.com/);
});

test('COOP/COEP cross-origin isolation headers are scoped only to Constraint Engine routes and Z3 assets', () => {
  const html = { 'Content-Type': 'text/html; charset=utf-8' };
  const js = { 'Content-Type': 'text/javascript; charset=utf-8' };
  const ce = secureResponse(new Response('<!doctype html>', { headers: html }), 'https://wasmtastic-preview.hmarquardt.workers.dev/experiments/constraint-engine/', { environment: 'preview' });
  assert.equal(ce.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
  assert.equal(ce.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  const z3 = secureResponse(new Response('', { headers: js }), 'https://wasmtastic-preview.hmarquardt.workers.dev/assets/lib/z3/z3-built.js', { environment: 'preview' });
  assert.equal(z3.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
  const pf = secureResponse(new Response('<!doctype html>', { headers: html }), 'https://wasmtastic-preview.hmarquardt.workers.dev/experiments/pixel-foundry/', { environment: 'preview' });
  assert.equal(pf.headers.get('Cross-Origin-Embedder-Policy'), null);
  assert.equal(pf.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  const home = secureResponse(new Response('<!doctype html>', { headers: html }), 'https://wasmtastic.elasticbanana.com/', { environment: 'production' });
  assert.equal(home.headers.get('Cross-Origin-Embedder-Policy'), null);
});
