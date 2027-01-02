/**
 * WASMtastic preview Worker.
 *
 * Serves static assets from `env.ASSETS` with strict security headers,
 * `X-Robots-Tag: noindex, nofollow` in preview mode, per-route COOP/COEP
 * readiness for future cross-origin-isolated labs, and GET/HEAD enforcement.
 *
 * Production routing is intentionally inactive during Phase 1 preview milestones.
 */

const PREVIEW = 'preview';
const PRODUCTION = 'production';
const PRODUCTION_HOST = 'wasmtastic.elasticbanana.com';
const PRODUCTION_WWW_HOST = `www.${PRODUCTION_HOST}`;

// Routes declaring SharedArrayBuffer / threaded WASM isolation can be added here.
const COI_PATH_PREFIXES = ['/experiments/constraint-engine/', '/assets/lib/z3/'];

export function deploymentEnvironment(url, env = {}) {
  const declared =
    typeof env.DEPLOYMENT_ENVIRONMENT === 'string'
      ? env.DEPLOYMENT_ENVIRONMENT.trim().toLowerCase()
      : '';
  if (declared === PREVIEW) return PREVIEW;
  if (declared === PRODUCTION) return PRODUCTION;
  const target = typeof url === 'string' ? new URL(url) : url;
  const hostname = target.hostname.toLowerCase();
  return hostname === PRODUCTION_HOST || hostname === PRODUCTION_WWW_HOST ? PRODUCTION : PREVIEW;
}

/**
 * Canonicalize production host: www -> apex and http -> https (308 preserving
 * path and query). Preview Workers never redirect. Custom Domains (apex + www)
 * are attached separately in Cloudflare, never committed in wrangler.json.
 */
export function canonicalRedirect(url, environment = PREVIEW) {
  if (environment !== PRODUCTION) return null;
  const target = typeof url === 'string' ? new URL(url) : url;
  const hostname = target.hostname.toLowerCase();
  const isProductionHost = hostname === PRODUCTION_HOST || hostname === PRODUCTION_WWW_HOST;
  if (!isProductionHost) return null;
  if (target.protocol === 'https:' && hostname === PRODUCTION_HOST) return null;
  const canonical = new URL(target.pathname + target.search + target.hash, `https://${PRODUCTION_HOST}`);
  return new Response(null, {
    status: 308,
    headers: {
      Location: canonical.toString(),
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

export function needsCrossOriginIsolation(pathname) {
  return COI_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function buildCsp(environment = PREVIEW) {
  // Preview strictly excludes external analytics collectors and third-party scripts.
  // `'wasm-unsafe-eval'` enables WebAssembly.instantiate without allowing JS eval.
  const connectSrc =
    environment === PRODUCTION
      ? "'self' https://openrouter.ai https://analytics.aismallbizguru.com"
      : "'self' https://openrouter.ai";
  return (
    "default-src 'none'; " +
    "style-src 'self'; " +
    "img-src 'self' data:; " +
    "media-src 'self' blob: data:; " +
    "font-src 'self'; " +
    "script-src 'self' 'wasm-unsafe-eval'; " +
    `connect-src ${connectSrc}; ` +
    "worker-src 'self'; " +
    "object-src 'none'; " +
    "base-uri 'none'; " +
    "form-action 'self'; " +
    "frame-ancestors 'none'; " +
    'upgrade-insecure-requests'
  );
}

const ASSET_CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.gz': 'application/gzip',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export function inferAssetContentType(pathname) {
  const lower = String(pathname || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return null;
  return ASSET_CONTENT_TYPES[lower.slice(dot)] || null;
}

export function secureResponse(response, url, { environment = PREVIEW } = {}) {
  const target = typeof url === 'string' ? new URL(url) : url;
  const mode = environment === PRODUCTION ? PRODUCTION : PREVIEW;
  const headers = new Headers(response.headers);

  headers.set('Content-Security-Policy', buildCsp(mode));
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');

  if (needsCrossOriginIsolation(target.pathname)) {
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  if (target.protocol === 'https:') {
    headers.set('Strict-Transport-Security', 'max-age=31536000');
  }

  let contentType = headers.get('Content-Type') || '';
  if (!contentType) {
    const inferred = inferAssetContentType(target.pathname);
    if (inferred) {
      headers.set('Content-Type', inferred);
      contentType = inferred;
    }
  }
  if (target.pathname === '/version.json' || target.pathname === '/registry.json') {
    headers.set('Cache-Control', 'no-store');
  } else if (contentType.includes('text/html')) {
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate, no-transform');
  } else if (target.pathname.startsWith('/assets/fonts/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  }

  const isUtilityRoute = target.pathname === '/runtime' || target.pathname.startsWith('/runtime/');
  if (mode === PREVIEW || response.status === 404 || (mode === PRODUCTION && isUtilityRoute)) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const environment = deploymentEnvironment(url, env);

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return secureResponse(
        new Response('Method Not Allowed\n', {
          status: 405,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
            Allow: 'GET, HEAD',
          },
        }),
        url,
        { environment },
      );
    }

    const redirect = canonicalRedirect(url, environment);
    if (redirect) {
      return secureResponse(redirect, url, { environment });
    }

    const assetResponse = await env.ASSETS.fetch(request);
    return secureResponse(assetResponse, url, { environment });
  },
};
