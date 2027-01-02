/**
 * Typed capability contracts describing Media Foundry for future Flow Foundry
 * composition. These are declarative metadata only: this first release does not
 * register them into Flow Foundry's editor or runtime.
 *
 * A workflow node would pass a local file-set / recipe input and receive output
 * artifacts plus telemetry. No media bytes travel over a network; a Flow Foundry
 * adapter would have to run these in the same browser tab with explicit limits.
 */
export const MEDIA_CONTRACT_SCHEMA = 'wasmtastic.flow-capability-contract/v1';

const jsonType = (value, type, description) => ({ value, type, description });

export const MEDIA_CAPABILITY_CONTRACTS = Object.freeze([
  Object.freeze({
    id: 'wt/media-foundry.inspect-media@1.0.0',
    schema: MEDIA_CONTRACT_SCHEMA,
    title: 'Inspect local video/audio metadata',
    lane: 'automation',
    execution: 'browser-worker',
    deterministic: true,
    aiRequiredAtRuntime: false,
    inputs: Object.freeze({
      media: jsonType('media-file-set', 'list<local-file>', 'One local video/audio file reference bound by Flow Foundry; bytes remain in the tab.'),
    }),
    outputs: Object.freeze({
      metadata: jsonType('media-inspection/v0.1', 'object', 'Container, duration, size, codecs, dimensions, frame rate, channels and sample rate with measured/reported/estimated labels.'),
    }),
    limits: Object.freeze({ maxFiles: 1, maxBytesPerFile: 100 * 1024 * 1024, maxDurationSec: 600 }),
    telemetry: Object.freeze(['durationMs', 'initMs', 'dataEgressBytes', 'assetDownloads']),
  }),
  Object.freeze({
    id: 'wt/media-foundry.process-media@1.0.0',
    schema: MEDIA_CONTRACT_SCHEMA,
    title: 'Apply a declarative media recipe locally',
    lane: 'automation',
    execution: 'browser-worker',
    deterministic: true,
    aiRequiredAtRuntime: false,
    inputs: Object.freeze({
      media: jsonType('media-file-set', 'list<local-file>', 'One to six local video/audio files; originals are never modified or uploaded.'),
      recipe: jsonType('wasmtastic.mediafoundry-recipe/v0.1', 'object', 'Declarative recipe validated against the allow-listed operation schema; raw FFmpeg arguments are rejected.'),
    }),
    outputs: Object.freeze({
      artifacts: jsonType('media-artifacts', 'list<artifact>', 'Primary media, optional audio sidecar, thumbnail, labelled contact sheet, numbered MP4 segments and per-file JSON manifest.'),
      manifest: jsonType('wasmtastic.mediafoundry-manifest/v0.1', 'object', 'Source-relative timestamp map, hashes, recipe settings, verification checks and telemetry.'),
    }),
    limits: Object.freeze({
      maxFiles: 6, maxBytesPerFile: 100 * 1024 * 1024, maxTotalBytes: 180 * 1024 * 1024,
      maxDurationSec: 600, maxOperations: 12, maxSegments: 12, maxContactFrames: 12, maxCommandTimeoutMs: 90000,
    }),
    telemetry: Object.freeze(['wallMs', 'commandMs', 'throughputX', 'probeMs', 'sourceBytes', 'outputBytes', 'dataEgressBytes', 'assetDownloads']),
  }),
]);

export function getMediaCapabilityContract(id) {
  return MEDIA_CAPABILITY_CONTRACTS.find((contract) => contract.id === id) || null;
}

export function validateMediaCapabilityContract(contract) {
  const errors = [];
  if (!contract || typeof contract !== 'object') return ['Contract must be an object.'];
  if (contract.schema !== MEDIA_CONTRACT_SCHEMA) errors.push('Invalid contract schema.');
  if (typeof contract.id !== 'string' || !/^wt\/media-foundry\.[a-z-]+@\d+\.\d+\.\d+$/.test(contract.id)) errors.push('Invalid capability id.');
  if (contract.aiRequiredAtRuntime !== false) errors.push('Media Foundry processing must not require remote AI at runtime.');
  if (!contract.inputs || typeof contract.inputs !== 'object' || !Object.keys(contract.inputs).length) errors.push('Contract requires typed inputs.');
  if (!contract.outputs || typeof contract.outputs !== 'object' || !Object.keys(contract.outputs).length) errors.push('Contract requires typed outputs.');
  if (!contract.limits || typeof contract.limits !== 'object') errors.push('Contract requires explicit limits.');
  return errors;
}
