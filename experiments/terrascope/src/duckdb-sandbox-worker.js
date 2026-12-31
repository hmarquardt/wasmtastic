/*
 * TerraScope DuckDB-Wasm sandbox bootstrap worker.
 *
 * Network boundary:
 * - same-origin assets only; external fetch() is rejected
 * - XMLHttpRequest is replaced with a strict allowlist shim serving only the
 *   pinned self-hosted DuckDB spatial extension file
 * - WebSocket/EventSource are disabled
 * - compressed DuckDB core WASM is decompressed in-memory
 */
(function () {
  'use strict';
  var nativeFetch = self.fetch.bind(self);
  var NativeXHR = self.XMLHttpRequest;
  var ORIGIN = self.location.origin;
  var WASM_GZ_PATH = '/assets/lib/duckdb/duckdb-eh.wasm.gz';
  var ALLOWED_FETCH_PREFIXES = ['/assets/lib/duckdb/', '/assets/lib/terrascope/'];
  var ALLOWED_EXTENSION_FILES = {
    'spatial.duckdb_extension.wasm': '/assets/lib/terrascope/spatial.duckdb_extension.wasm',
  };

  self.WebSocket = undefined;
  self.EventSource = undefined;

  self.XMLHttpRequest = class TerraScopeSandboxedXHR {
    constructor() {
      this.status = 0;
      this.response = null;
      this.responseType = '';
      this.readyState = 0;
      this._method = 'GET';
      this._url = null;
    }
    open(method, url) {
      this._method = String(method || 'GET').toUpperCase();
      this._url = new URL(String(url), self.location.href);
    }
    setRequestHeader() {}
    abort() {}
    send() {
      var basename = this._url ? this._url.pathname.split('/').pop() : '';
      if (this._method !== 'GET' || !this._url || !ALLOWED_EXTENSION_FILES[basename]) {
        this.status = 0;
        this.response = null;
        this.readyState = 4;
        return;
      }
      var xhr = new NativeXHR();
      xhr.open('GET', ALLOWED_EXTENSION_FILES[basename], false);
      xhr.responseType = 'arraybuffer';
      xhr.send(null);
      this.status = xhr.status;
      this.response = xhr.response;
      this.responseType = xhr.responseType;
      this.readyState = 4;
    }
  };

  self.fetch = async function terraScopeSandboxedFetch(input, init) {
    var raw = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
    var url;
    try { url = new URL(raw, self.location.href); } catch { throw new Error('TerraScope sandbox blocked an invalid network request.'); }
    if (url.origin !== ORIGIN) throw new Error('TerraScope sandbox blocked external network access: ' + url.origin);
    if (url.pathname === WASM_GZ_PATH) {
      var assetResponse = await nativeFetch(input, init);
      if (!assetResponse.ok) throw new Error('Failed to fetch self-hosted DuckDB runtime (HTTP ' + assetResponse.status + ').');
      if (typeof DecompressionStream !== 'function') throw new Error('This browser lacks DecompressionStream; cannot unpack DuckDB WASM runtime.');
      return new Response(assetResponse.body.pipeThrough(new DecompressionStream('gzip')), { status: 200, headers: { 'Content-Type': 'application/wasm' } });
    }
    if (!ALLOWED_FETCH_PREFIXES.some(function (p) { return url.pathname.startsWith(p); })) {
      throw new Error('TerraScope sandbox blocked an unauthorized network request: ' + url.pathname);
    }
    return nativeFetch(input, init);
  };

  self.importScripts('/assets/lib/duckdb/duckdb-browser-eh.worker.js');
})();
