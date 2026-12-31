/*
 * Local Audit Desk DuckDB-Wasm sandbox bootstrap worker.
 *
 * Network boundary:
 * - self-hosted runtime assets only; external fetch() is rejected
 * - XMLHttpRequest is replaced with a strict allowlist shim that can only
 *   return the pinned, self-hosted DuckDB parquet/json extension files
 * - WebSocket and EventSource are disabled
 * - the gzip-compressed core WASM is decompressed in-memory before instantiation
 */
(function () {
  'use strict';

  var nativeFetch = self.fetch.bind(self);
  var NativeXHR = self.XMLHttpRequest;
  var ORIGIN = self.location.origin;
  var WASM_GZ_PATH = '/assets/lib/duckdb/duckdb-eh.wasm.gz';
  var ALLOWED_FETCH_PREFIX = '/assets/lib/duckdb/';
  var ALLOWED_EXTENSION_FILES = {
    'parquet.duckdb_extension.wasm': true,
    'json.duckdb_extension.wasm': true,
  };

  self.WebSocket = undefined;
  self.EventSource = undefined;

  self.XMLHttpRequest = class SandboxedXHR {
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
      // Only exact allowlisted, pinned files are served from our own origin.
      var xhr = new NativeXHR();
      xhr.open('GET', '/assets/lib/duckdb/extensions/' + basename, false);
      xhr.responseType = 'arraybuffer';
      xhr.send(null);
      this.status = xhr.status;
      this.response = xhr.response;
      this.responseType = xhr.responseType;
      this.readyState = 4;
    }
  };

  self.fetch = async function sandboxedFetch(input, init) {
    var raw = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
    var url;
    try {
      url = new URL(raw, self.location.href);
    } catch (error) {
      throw new Error('Local Audit Desk sandbox blocked an invalid network request.');
    }
    if (url.origin !== ORIGIN) {
      throw new Error('Local Audit Desk sandbox blocked external network access: ' + url.origin);
    }
    if (url.pathname === WASM_GZ_PATH) {
      var assetResponse = await nativeFetch(input, init);
      if (!assetResponse.ok) {
        throw new Error('Failed to fetch self-hosted DuckDB runtime (HTTP ' + assetResponse.status + ').');
      }
      if (typeof DecompressionStream !== 'function') {
        throw new Error('This browser lacks DecompressionStream; cannot unpack the DuckDB WASM runtime.');
      }
      return new Response(assetResponse.body.pipeThrough(new DecompressionStream('gzip')), {
        status: 200,
        headers: { 'Content-Type': 'application/wasm' },
      });
    }
    if (!url.pathname.startsWith(ALLOWED_FETCH_PREFIX)) {
      throw new Error('Local Audit Desk sandbox blocked an unauthorized network request: ' + url.pathname);
    }
    return nativeFetch(input, init);
  };

  self.importScripts('/assets/lib/duckdb/duckdb-browser-eh.worker.js');
})();
