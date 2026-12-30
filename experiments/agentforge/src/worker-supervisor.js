/**
 * AgentForge Web Worker supervisor with separate initialization and execution
 * timeouts. Initialization (module load, WASM fetch/hash/instantiate) has its
 * own generous budget; the declared `permissions.maxDurationMs` limit applies
 * to execution only, measured from the worker's `started` handshake.
 */

export const WORKER_INIT_TIMEOUT_MS = 15_000;
export const DEFAULT_EXECUTION_TIMEOUT_MS = 5_000;
export const BENCHMARK_EXECUTION_TIMEOUT_MS = 15_000;
export const DEFAULT_WORKER_URL = '/experiments/agentforge/src/worker.js';

export function runWorkerTask(
  payload,
  {
    requestId,
    createWorker = () => new Worker(DEFAULT_WORKER_URL, { type: 'module' }),
    initTimeoutMs = WORKER_INIT_TIMEOUT_MS,
    executionTimeoutMs = DEFAULT_EXECUTION_TIMEOUT_MS,
  } = {},
) {
  return new Promise((resolve, reject) => {
    const worker = createWorker();
    const createdAt = Date.now();
    let phase = 'initializing';
    let executionStartedAt = null;
    let startedMeta = null;
    let settled = false;

    const clearTimer = (timer) => {
      if (timer) clearTimeout(timer);
    };

    let timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(
        new Error(
          `Worker initialization timed out after ${initTimeoutMs}ms (module load + WASM fetch/verify/instantiate).`,
        ),
      );
    }, initTimeoutMs);

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimer(timer);
      worker.terminate();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const beginExecutionPhase = (msg) => {
      if (phase !== 'initializing') return;
      phase = 'executing';
      executionStartedAt = Date.now();
      startedMeta = msg;
      clearTimer(timer);
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        worker.terminate();
        reject(
          new Error(
            `Worker execution terminated after ${executionTimeoutMs}ms resource limit (initialization time excluded).`,
          ),
        );
      }, executionTimeoutMs);
    };

    worker.addEventListener('message', (ev) => {
      if (ev.data?.requestId !== requestId) return;
      if (ev.data.type === 'started') {
        beginExecutionPhase(ev.data);
        return;
      }
      if (settled) return;
      settled = true;
      clearTimer(timer);
      worker.terminate();
      if (ev.data.type === 'error') {
        reject(new Error(ev.data.error || 'Worker error'));
        return;
      }
      resolve({
        ...ev.data,
        supervisorTiming: {
          phase: phase === 'executing' ? 'executing' : 'initializing',
          initPhaseMs: executionStartedAt != null ? executionStartedAt - createdAt : Date.now() - createdAt,
          executionMs: executionStartedAt != null ? Date.now() - executionStartedAt : 0,
          initTimeoutMs,
          executionTimeoutMs,
          workerStartupMs: startedMeta?.startupMs ?? null,
        },
      });
    });

    worker.addEventListener('error', (err) => {
      fail(new Error(err?.message || 'Worker error'));
    });
    worker.addEventListener('messageerror', () => {
      fail(new Error('Worker message deserialization error'));
    });

    worker.postMessage({ ...payload, requestId });
  });
}
