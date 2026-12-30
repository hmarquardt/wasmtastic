/**
 * @wasmtastic/telemetry
 * Honest client-side capability probing & measurement envelope (wasmtastic.telemetry/v0.1).
 * Never transmits data externally. Never fabricates restricted browser metrics.
 */

// Minimal valid 128-bit WASM SIMD module (v128.const + i8x16.splat-free check)
const SIMD_PROBE_BYTES = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

export function detectCapabilities(env = globalThis) {
  const hasWasm = typeof env.WebAssembly === 'object' && typeof env.WebAssembly.validate === 'function';
  let simd = false;
  if (hasWasm) {
    try {
      simd = env.WebAssembly.validate(SIMD_PROBE_BYTES);
    } catch {
      simd = false;
    }
  }
  const crossOriginIsolated = Boolean(env.crossOriginIsolated);
  const threads = crossOriginIsolated && typeof env.SharedArrayBuffer === 'function';
  const nav = env.navigator || {};
  const webgpu = Boolean(nav.gpu);
  const opfs = Boolean(nav.storage && typeof nav.storage.getDirectory === 'function');
  const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null;

  return { wasm: hasWasm, simd, threads, crossOriginIsolated, webgpu, opfs, cores };
}

export function createTelemetryEnvelope({
  experiment,
  phase = 'execute',
  executionLocation = 'browser-wasm',
  timingsMs = {},
  assets = {},
  memory = {},
  network = {},
  ai = {},
  capabilities = detectCapabilities(),
}) {
  const coi = Boolean(capabilities.crossOriginIsolated);
  return {
    schema: 'wasmtastic.telemetry/v0.1',
    experiment: String(experiment || 'unknown'),
    timestampIso: new Date().toISOString(),
    phase,
    executionLocation,
    capabilities,
    timingsMs: {
      initCold: timingsMs.initCold ?? null,
      initWarm: timingsMs.initWarm ?? null,
      computeMedian: timingsMs.computeMedian ?? null,
      computeP95: timingsMs.computeP95 ?? null,
      timerResolutionNote: coi
        ? 'high-resolution (crossOriginIsolated=true)'
        : 'coarsened (crossOriginIsolated=false)',
    },
    assets: {
      wasmTransferBytes: assets.wasmTransferBytes ?? null,
      wasmDecodedBytes: assets.wasmDecodedBytes ?? null,
      totalBundleTransferBytes: assets.totalBundleTransferBytes ?? null,
    },
    memory: {
      wasmLinearBytes: memory.wasmLinearBytes ?? null,
      jsTotalBytes: memory.jsTotalBytes ?? null,
      jsTotalNote:
        memory.jsTotalBytes == null
          ? 'unavailable (requires crossOriginIsolated + Chromium)'
          : 'measured',
    },
    network: {
      executionEgressBytes: network.executionEgressBytes ?? 0,
      pageNetworkNote: network.pageNetworkNote ?? 'static assets only',
      endpoints: Array.isArray(network.endpoints) ? network.endpoints : [],
    },
    ai: {
      calls: ai.calls ?? 0,
      costMicros: ai.costMicros ?? 0,
      costReported: ai.costReported ?? true,
      promptTokens: ai.promptTokens ?? 0,
      completionTokens: ai.completionTokens ?? 0,
      reasoningTokens: ai.reasoningTokens ?? 0,
    },
  };
}
