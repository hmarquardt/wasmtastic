import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const SOURCE = fs.readFileSync(new URL('../site/assets/analytics.js', import.meta.url), 'utf8');
const SITE_ID = 'as_TestSiteId0000000000000001';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

function runClient({
  siteId = SITE_ID,
  hostname = 'wasmtastic.elasticbanana.com',
  protocol = 'https:',
  pathname = '/',
  search = '',
  referrer = 'https://example.com/article?secret=1',
  dnt = null,
  gpc = null,
  sessionStorage = memoryStorage(),
  readyState = 'complete',
} = {}) {
  const calls = [];
  const fetchMock = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve({ status: 204, ok: true });
  };
  const windowObj = {
    location: { hostname, protocol, pathname, search },
    doNotTrack: dnt,
    fetch: fetchMock,
    setTimeout: (fn) => {
      fn();
      return 0;
    },
    addEventListener: () => {},
  };
  const documentObj = {
    currentScript: {
      getAttribute: (name) => (name === 'data-site' ? siteId : null),
    },
    referrer,
    visibilityState: 'visible',
    readyState,
  };
  const sandbox = {
    window: windowObj,
    document: documentObj,
    navigator: { doNotTrack: dnt, globalPrivacyControl: gpc },
    sessionStorage,
    crypto: globalThis.crypto,
    URL,
    URLSearchParams,
    Uint8Array,
    Date,
    Math,
    JSON,
    Promise,
  };
  vm.runInNewContext(SOURCE, sandbox, { filename: 'site/assets/analytics.js' });
  return { calls, sessionStorage };
}

test('CFLab client captures all five UTM parameters, strips arbitrary query, and sends no sensitive fields', () => {
  assert.doesNotMatch(SOURCE, /localStorage/);
  assert.doesNotMatch(SOURCE, /document\.cookie/);
  const { calls, sessionStorage } = runClient({
    pathname: '/experiments/agentforge/',
    search:
      '?utm_source=newsletter&utm_medium=email&utm_campaign=alpha&utm_content=hero&utm_term=workflow' +
      '&invoice=SECRET-INVOICE&memo=SECRET-MEMO&token=SECRET-TOKEN',
  });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, 'https://analytics.aismallbizguru.com/collect');
  assert.equal(init.method, 'POST');
  assert.equal(init.mode, 'cors');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.keepalive, true);
  const payload = JSON.parse(init.body);
  assert.equal(payload.site, SITE_ID);
  assert.equal(payload.kind, 'pageview');
  assert.equal(payload.name, 'pageview');
  assert.equal(payload.path, '/experiments/agentforge/');
  assert.deepEqual(payload.utm, {
    source: 'newsletter',
    medium: 'email',
    campaign: 'alpha',
    content: 'hero',
    term: 'workflow',
  });
  assert.equal(payload.referrer, 'example.com');
  assert.match(payload.session, /^s_[0-9a-f]+$/);
  assert.match(payload.event_uid, /^e_[0-9a-f]+$/);
  assert.deepEqual(Object.keys(payload).sort(), ['event_uid', 'kind', 'name', 'path', 'referrer', 'session', 'site', 'utm']);
  assert.doesNotMatch(init.body, /SECRET/);
  assert.equal(sessionStorage._map.size, 1);
});

test('CFLab client is inert on preview, localhost, unknown hosts, non-HTTPS, and invalid Site IDs', () => {
  const cases = [
    { hostname: 'wasmtastic-preview.hmarquardt.workers.dev' },
    { hostname: 'localhost' },
    { hostname: '127.0.0.1' },
    { hostname: 'unknown.example.com' },
    { hostname: 'wasmtastic.elasticbanana.com', protocol: 'http:' },
    { hostname: 'wasmtastic.elasticbanana.com', siteId: '' },
    { hostname: 'wasmtastic.elasticbanana.com', siteId: 'not-a-site' },
  ];
  for (const opts of cases) {
    const { calls, sessionStorage } = runClient(opts);
    assert.equal(calls.length, 0, `should be inert for ${JSON.stringify(opts)}`);
    assert.equal(sessionStorage._map.size, 0);
  }
});

test('CFLab client honors Do Not Track and Global Privacy Control independently', () => {
  assert.equal(runClient({ dnt: '1' }).calls.length, 0);
  assert.equal(runClient({ gpc: true }).calls.length, 0);
  assert.equal(runClient({ dnt: '0', gpc: false }).calls.length, 1);
});

test('CFLab anonymous session rotates after 30 minutes of inactivity', () => {
  const storage = memoryStorage();
  const first = runClient({ sessionStorage: storage });
  const firstId = JSON.parse(first.calls[0].init.body).session;
  const old = Date.now() - 31 * 60 * 1000;
  const raw = JSON.parse(storage.getItem('wasmtastic.analytics.session'));
  storage.setItem('wasmtastic.analytics.session', JSON.stringify({ id: raw.id, at: old }));
  const second = runClient({ sessionStorage: storage });
  const secondId = JSON.parse(second.calls[0].init.body).session;
  assert.notEqual(secondId, firstId);
});
