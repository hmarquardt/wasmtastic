/* WASMtastic first-party CFLab Analytics client.
 *
 * Collector: the existing CFLab Analytics Worker. Self-hosted to preserve the
 * strict CSP (no third-party executable script).
 *
 * Privacy contract:
 * - Requires a valid public Site ID (`as_...`) on this script tag's data-site.
 * - Activates only on the canonical production host (https://wasmtastic.elasticbanana.com).
 * - Inert on localhost, workers.dev previews, unknown hosts, non-HTTPS, and 404 pages.
 * - Honors Do Not Track and Global Privacy Control.
 * - No cookies, no persistent browser storage, no fingerprinting, no form/page content.
 * - Anonymous session ID lives in sessionStorage only and rotates after 30m idle.
 * - Sends one pageview per load: pathname only (never query string), optional
 *   hostname-only referrer, and only the five standard UTM parameters.
 * - Failures are silent and never affect page rendering or navigation.
 */
(function () {
  'use strict';

  var COLLECTOR = 'https://analytics.aismallbizguru.com/collect';
  var ALLOWED_HOSTS = ['wasmtastic.elasticbanana.com'];
  var SESSION_KEY = 'wasmtastic.analytics.session';
  var SESSION_IDLE_MS = 30 * 60 * 1000;
  var UTM_KEYS = ['source', 'medium', 'campaign', 'content', 'term'];

  var script = document.currentScript;
  var SITE_ID = script && script.getAttribute ? script.getAttribute('data-site') : '';
  if (!SITE_ID || !/^as_[A-Za-z0-9]{8,64}$/.test(SITE_ID)) return;

  function allowedHost() {
    try {
      if (window.location.protocol !== 'https:') return false;
      return ALLOWED_HOSTS.indexOf(window.location.hostname.toLowerCase()) !== -1;
    } catch (error) {
      return false;
    }
  }

  function privacyOptOut() {
    try {
      if (navigator.doNotTrack === '1' || window.doNotTrack === '1') return true;
      if (navigator.globalPrivacyControl === true) return true;
    } catch (error) {}
    return false;
  }

  function randomToken(prefix) {
    try {
      var bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      var out = '';
      for (var i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
      return prefix + out;
    } catch (error) {
      return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }
  }

  function sessionId() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (
          parsed &&
          typeof parsed.id === 'string' &&
          parsed.id &&
          typeof parsed.at === 'number' &&
          Date.now() - parsed.at < SESSION_IDLE_MS
        ) {
          sessionStorage.setItem(SESSION_KEY, JSON.stringify({ id: parsed.id, at: Date.now() }));
          return parsed.id;
        }
      }
      var next = randomToken('s_');
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ id: next, at: Date.now() }));
      return next;
    } catch (error) {
      return null;
    }
  }

  function utm() {
    var out = {};
    try {
      var params = new URLSearchParams(window.location.search || '');
      for (var i = 0; i < UTM_KEYS.length; i += 1) {
        var value = params.get('utm_' + UTM_KEYS[i]);
        if (value) out[UTM_KEYS[i]] = value.slice(0, 200);
      }
    } catch (error) {}
    return out;
  }

  function referrerHost() {
    try {
      if (!document.referrer) return undefined;
      var parsed = new URL(document.referrer);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
      return parsed.hostname.toLowerCase() || undefined;
    } catch (error) {
      return undefined;
    }
  }

  var pageviewSent = false;

  function pageview() {
    if (pageviewSent || document.visibilityState === 'prerender') return false;
    pageviewSent = true;
    try {
      if (!allowedHost() || privacyOptOut()) return false;
      if (typeof window.fetch !== 'function') return false;
      var session = sessionId();
      if (!session) return false;
      var payload = {
        site: SITE_ID,
        kind: 'pageview',
        name: 'pageview',
        path: window.location.pathname || '/',
        session: session,
        event_uid: randomToken('e_'),
        utm: utm(),
      };
      var ref = referrerHost();
      if (ref) payload.referrer = ref;
      window.fetch(COLLECTOR, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
        mode: 'cors',
        credentials: 'omit',
      }).catch(function () {});
      return true;
    } catch (error) {
      return false;
    }
  }

  function start() {
    pageview();
  }

  if (document.readyState === 'complete') window.setTimeout(start, 0);
  else window.addEventListener('load', start, { once: true });
}());
