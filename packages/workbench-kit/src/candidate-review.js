/**
 * Generic human review gate for AI-authored candidates. Nothing is applied or
 * executed until an explicit apply() call after local validation succeeds.
 */
export function createCandidateReview({ validate } = {}) {
  let pending = null;
  let applied = null;
  let status = 'idle';
  let errors = [];
  let meta = {};

  function propose(raw, proposalMeta = {}) {
    const result = typeof validate === 'function' ? validate(raw) : { ok: true, value: raw, errors: [] };
    meta = proposalMeta;
    if (!result || !result.ok) {
      pending = null;
      status = 'rejected';
      errors = result?.errors?.length ? result.errors : ['Candidate failed validation.'];
      return { ok: false, errors, status };
    }
    pending = { raw, value: result.value };
    status = 'pending';
    errors = [];
    return { ok: true, errors: [], status };
  }

  function apply() {
    if (!pending) return null;
    applied = pending.value;
    pending = null;
    status = 'applied';
    return applied;
  }

  function reject() {
    pending = null;
    status = 'rejected';
  }

  function clear() {
    pending = null;
    applied = null;
    status = 'idle';
    errors = [];
    meta = {};
  }

  return {
    propose,
    apply,
    reject,
    clear,
    get pending() { return pending ? { raw: pending.raw, value: pending.value } : null; },
    get applied() { return applied; },
    get status() { return status; },
    get errors() { return [...errors]; },
    get meta() { return { ...meta }; },
    snapshot: () => ({ status, errors: [...errors], pending: Boolean(pending), applied: applied !== null, meta: { ...meta } }),
  };
}
