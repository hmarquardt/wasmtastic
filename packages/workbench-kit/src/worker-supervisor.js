/**
 * Generic single-worker supervisor with request correlation, timeout watchdog
 * and explicit termination-based cancellation. Domain experiments decide what
 * messages to send; this module only owns worker lifecycle and pending calls.
 */
export function createWorkerSupervisor({ url, workerOptions = {}, createWorker = null, name = 'worker', onEvent = null } = {}) {
  let worker = null;
  let seq = 0;
  let disposed = false;
  const pending = new Map();
  const stats = { spawns: 0, crashes: 0, requests: 0, cancelled: 0, timeouts: 0 };
  const emit = (event) => {
    if (typeof onEvent === 'function') onEvent(event);
  };

  function rejectAll(code, message) {
    for (const entry of pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      const err = new Error(message);
      err.code = code;
      entry.reject(err);
    }
    pending.clear();
  }

  function spawn() {
    if (disposed) throw new Error('Worker supervisor is disposed.');
    if (worker) return worker;
    worker = createWorker ? createWorker(url, workerOptions) : new Worker(url, workerOptions);
    stats.spawns += 1;
    worker.onmessage = (event) => {
      const msg = event.data || {};
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.type === 'error' || msg.ok === false) {
        const err = new Error(msg.error || 'Worker error');
        err.code = msg.code || 'WORKER_ERROR';
        entry.reject(err);
      } else {
        entry.resolve(msg);
      }
    };
    worker.onerror = (event) => {
      stats.crashes += 1;
      const err = new Error(event?.message || 'Worker crashed');
      err.code = 'WORKER_CRASH';
      rejectAll('WORKER_CRASH', err.message);
      emit({ type: 'crash', message: err.message });
    };
    emit({ type: 'spawn' });
    return worker;
  }

  function request(payload, { timeoutMs = 0, transfer = [] } = {}) {
    if (disposed) {
      const err = new Error('Worker supervisor is disposed.');
      err.code = 'DISPOSED';
      return Promise.reject(err);
    }
    const w = spawn();
    const id = ++seq;
    stats.requests += 1;
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!pending.has(id)) return;
          stats.timeouts += 1;
          pending.delete(id);
          const err = new Error(`Worker request timed out after ${timeoutMs} ms.`);
          err.code = 'TIMEOUT';
          reject(err);
          emit({ type: 'timeout', id, timeoutMs });
          // A synchronous solver may still occupy the worker; terminate it so the
          // next request starts from a clean process.
          terminateInternal('Worker terminated after request timeout.', 'TIMEOUT', false);
        }, timeoutMs);
      }
      pending.set(id, entry);
      try {
        w.postMessage({ ...payload, id }, transfer);
      } catch (err) {
        pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        reject(err);
      }
    });
  }

  function terminateInternal(reason, code, countCancelled = true) {
    if (worker) {
      try {
        worker.terminate();
      } catch {
        // ignore terminate failures
      }
      worker = null;
    }
    if (code === 'CANCELLED' && countCancelled) stats.cancelled += pending.size;
    rejectAll(code, reason);
    emit({ type: 'terminate', code });
  }

  function terminate(reason = 'Worker request cancelled.') {
    terminateInternal(reason, 'CANCELLED');
  }

  function dispose() {
    disposed = true;
    terminateInternal('Worker supervisor disposed.', 'CANCELLED', false);
  }

  return {
    request,
    terminate,
    dispose,
    isRunning: () => Boolean(worker),
    pendingCount: () => pending.size,
    stats: () => ({ ...stats }),
  };
}
