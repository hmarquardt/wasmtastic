/**
 * Shared first-run onboarding / guided walkthrough controller used by every
 * WASMtastic experiment. The markup owns content (plain purpose, use cases,
 * Try it now, What just happened, Try something different, Use your own data,
 * user guide); this helper owns progressive-disclosure behavior, dismissal
 * memory (session only), busy state and result/status slots.
 */
export function setupOnboarding(options = {}) {
  const root = options.root || document.querySelector('[data-wt-onboarding]');
  if (!root) return null;
  const key = options.key || root.getAttribute('data-onboarding-key') || root.id || 'experiment';
  const storageKey = `wasmtastic.onboarding.${key}.collapsed`;
  const body = root.querySelector('[data-onboarding-body]');
  const toggle = root.querySelector('[data-onboarding-toggle]');
  const startBtn = root.querySelector('[data-walkthrough-start]');
  const variantBtn = root.querySelector('[data-walkthrough-variant]');
  const statusEl = root.querySelector('[data-walkthrough-status]');
  const resultEl = root.querySelector('[data-walkthrough-result]');
  const variantStatusEl = root.querySelector('[data-walkthrough-variant-status]');
  const variantResultEl = root.querySelector('[data-walkthrough-variant-result]');
  const variantOutEl = root.querySelector('[data-walkthrough-variant-out]');
  const followupEl = root.querySelector('[data-walkthrough-followup]');
  if (!body || !toggle) return null;

  let collapsed = false;
  try {
    collapsed = sessionStorage.getItem(storageKey) === '1';
  } catch {
    collapsed = false;
  }
  function applyCollapsed(next, persist = true) {
    collapsed = Boolean(next);
    body.hidden = collapsed;
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.textContent = collapsed ? 'Show guidance' : 'Hide guidance';
    root.classList.toggle('is-collapsed', collapsed);
    if (persist) {
      try {
        if (collapsed) sessionStorage.setItem(storageKey, '1');
        else sessionStorage.removeItem(storageKey);
      } catch {
        /* storage unavailable — panel still works in memory */
      }
    }
  }
  applyCollapsed(collapsed, false);
  toggle.addEventListener('click', () => applyCollapsed(!collapsed));

  function setStatus(text, kind = '') {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.classList.toggle('is-ok', kind === 'ok');
    statusEl.classList.toggle('is-error', kind === 'error');
    statusEl.classList.toggle('is-warn', kind === 'warn');
  }
  function setResult(html) {
    if (resultEl) resultEl.innerHTML = html;
    if (followupEl) followupEl.hidden = false;
    root.classList.add('has-result');
  }
  function setVariantStatus(text, kind = '') {
    if (!variantStatusEl) return;
    variantStatusEl.textContent = text;
    variantStatusEl.classList.toggle('is-ok', kind === 'ok');
    variantStatusEl.classList.toggle('is-error', kind === 'error');
    variantStatusEl.classList.toggle('is-warn', kind === 'warn');
  }
  function setVariantResult(html) {
    if (variantOutEl) variantOutEl.hidden = false;
    if (variantResultEl) variantResultEl.innerHTML = html;
  }
  function setBusy(which, busy) {
    const btn = which === 'variant' ? variantBtn : startBtn;
    if (!btn) return;
    btn.disabled = busy;
    root.classList.toggle(`is-running-${which}`, busy);
  }

  const api = {
    root,
    setStatus,
    setResult,
    setVariantStatus,
    setVariantResult,
    setBusy,
    reveal() {
      applyCollapsed(false);
      root.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    },
  };

  if (startBtn) {
    startBtn.addEventListener('click', async () => {
      if (typeof options.onStart !== 'function') return;
      setBusy('start', true);
      setStatus('Running the demonstration locally in this browser tab…');
      root.dataset.walkthroughState = 'running';
      try {
        await options.onStart(api);
        root.dataset.walkthroughState = 'complete';
        if (followupEl) followupEl.hidden = false;
      } catch (err) {
        root.dataset.walkthroughState = 'error';
        const msg = err instanceof Error ? err.message : String(err);
        setStatus(`The demonstration could not finish: ${msg}`, 'error');
      } finally {
        setBusy('start', false);
      }
    });
  }
  if (variantBtn) {
    variantBtn.addEventListener('click', async () => {
      if (typeof options.onVariant !== 'function') {
        setVariantStatus('Run the main demonstration first, then edit the input named above and run it again using the regular controls.', 'warn');
        return;
      }
      setBusy('variant', true);
      setVariantStatus('Applying the variation and re-running locally…');
      root.dataset.variantState = 'running';
      try {
        await options.onVariant(api);
        root.dataset.variantState = 'complete';
      } catch (err) {
        root.dataset.variantState = 'error';
        const msg = err instanceof Error ? err.message : String(err);
        setVariantStatus(`Variation could not finish: ${msg}`, 'error');
      } finally {
        setBusy('variant', false);
      }
    });
  }
  return api;
}

export function waitForCondition(check, { timeoutMs = 15000, intervalMs = 80 } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      let value = false;
      try {
        value = check();
      } catch {
        value = false;
      }
      if (value) {
        resolve(value);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('Timed out waiting for the local demonstration to finish.'));
        return;
      }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}
