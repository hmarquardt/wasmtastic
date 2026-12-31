import { detectCapabilities } from '/assets/lib/telemetry.js';

// 1. Live 44-byte inline WebAssembly kernel: sum(1..n) = n * (n + 1) / 2 in i32
const WASM_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x06, 0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x05, 0x01, 0x01, 0x73, 0x00, 0x00,
  0x0a, 0x0f, 0x01, 0x0d, 0x00,
  0x20, 0x00, 0x20, 0x00, 0x41, 0x01, 0x6a, 0x6c, 0x41, 0x01, 0x76, 0x0b,
]);

const runBtn = document.getElementById('run-wasm-btn');
const statusEl = document.getElementById('wasm-status');
const outEl = document.getElementById('wasm-out');

const caps = detectCapabilities();
if (statusEl) {
  const tier = caps.simd ? 'WASM SIMD ready' : caps.wasm ? 'WASM core ready' : 'WASM unavailable';
  statusEl.textContent = `${WASM_BYTES.byteLength}-byte inline module · ${tier}`;
}

if (runBtn) {
  runBtn.addEventListener('click', async () => {
    try {
      const t0 = performance.now();
      const { instance } = await WebAssembly.instantiate(WASM_BYTES);
      const t1 = performance.now();
      const result = instance.exports.s(10000);
      const t2 = performance.now();
      if (statusEl) {
        statusEl.textContent = `VERIFIED · INIT ${(t1 - t0).toFixed(2)}ms · CALL ${(t2 - t1).toFixed(3)}ms · 0 B NET`;
      }
      if (outEl) outEl.textContent = `SUM(1..10000) = ${result.toLocaleString()}`;
    } catch (err) {
      if (statusEl) {
        statusEl.textContent = `WASM ERROR: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  });
}

// 2. Elementary Cellular Automaton (Rule 110 / Rule 30 / Rule 90)
const caCanvas = document.getElementById('ca-canvas');
const ruleReadout = document.getElementById('ca-rule-readout');
const ruleBtns = Array.from(document.querySelectorAll('[data-rule]'));
const reseedBtn = document.getElementById('ca-reseed');
let currentRule = 110;
let randomSeed = false;

function drawCA() {
  if (!caCanvas) return;
  const ctx = caCanvas.getContext('2d');
  if (!ctx) return;
  const cell = 4;
  const cols = Math.floor(caCanvas.width / cell);
  const rows = Math.floor(caCanvas.height / cell);

  ctx.fillStyle = '#1B2420';
  ctx.fillRect(0, 0, caCanvas.width, caCanvas.height);

  let state = new Uint8Array(cols);
  if (randomSeed) {
    for (let i = 0; i < cols; i += 1) state[i] = Math.random() > 0.62 ? 1 : 0;
  } else {
    state[cols - 6] = 1;
    state[Math.floor(cols / 2)] = 1;
  }

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (state[c]) {
        ctx.fillStyle = r % 16 === 0 ? '#C77957' : r % 23 === 0 ? '#D4A366' : r > rows * 0.72 ? '#E8E5D9' : '#91C99A';
        ctx.fillRect(c * cell, r * cell, cell - 1, cell - 1);
      }
    }
    const next = new Uint8Array(cols);
    for (let c = 0; c < cols; c += 1) {
      const l = state[(c - 1 + cols) % cols];
      const m = state[c];
      const ri = state[(c + 1) % cols];
      next[c] = (currentRule >> ((l << 2) | (m << 1) | ri)) & 1;
    }
    state = next;
  }
}

ruleBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    currentRule = Number(btn.getAttribute('data-rule') || '110');
    ruleBtns.forEach((b) => {
      const on = b === btn;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    if (ruleReadout) ruleReadout.textContent = `Rule ${currentRule}`;
    drawCA();
  });
});

if (reseedBtn) {
  reseedBtn.addEventListener('click', () => {
    randomSeed = true;
    drawCA();
  });
}
drawCA();

// 3. Registry-driven Catalog (honest, zero fake placeholders)
const catalogEl = document.getElementById('catalog-list');
const filterBtns = Array.from(document.querySelectorAll('.filter-btn'));
let experiments = [];
let activeFilter = 'all';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderCatalog() {
  if (!catalogEl) return;
  const rows = experiments.filter((e) => activeFilter === 'all' || e.lane === activeFilter);
  if (rows.length === 0) {
    catalogEl.innerHTML = `<p class="catalog-empty">No laboratories published in the <strong>${escapeHtml(activeFilter)}</strong> lane yet. New labs are added only when real implementation begins.</p>`;
    return;
  }
  catalogEl.innerHTML = rows
    .map(
      (e) => `
      <article class="cat-card">
        <div class="cat-top mono">
          <span class="cat-no">${escapeHtml(e.catalogNo)}</span>
          <span class="cat-status">${escapeHtml(e.status.replace(/-/g, ' '))}</span>
        </div>
        <h3>${escapeHtml(e.title)}</h3>
        <p class="cat-purpose">${escapeHtml(e.plainPurpose || e.tagline)}</p>
        <dl class="cat-outcomes">
          <div><dt>Who it is for</dt><dd>${escapeHtml(e.whoItHelps || '')}</dd></div>
          <div><dt>What you will learn</dt><dd>${escapeHtml(e.youWillLearn || '')}</dd></div>
        </dl>
        <p class="cat-usecase"><strong>Example:</strong> ${escapeHtml((e.useCases || [])[0] || '')}</p>
        ${e.status !== 'planned' ? `<div class="cat-actions"><a class="filter-btn cat-open-link" href="${escapeHtml(e.path)}">Open lab &rarr;</a><a class="cat-walkthrough-link" href="${escapeHtml(e.path)}#first-run">One-minute walkthrough</a></div>` : ''}
      </article>`,
    )
    .join('');
}

filterBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    activeFilter = btn.getAttribute('data-filter') || 'all';
    filterBtns.forEach((b) => {
      const on = b === btn;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    renderCatalog();
  });
});

async function loadRegistry() {
  try {
    const res = await fetch('/registry.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    experiments = Array.isArray(data.experiments) ? data.experiments : [];
    renderCatalog();
  } catch (err) {
    if (catalogEl) {
      catalogEl.innerHTML = `<p class="catalog-empty">Unable to load laboratory registry (${escapeHtml(err instanceof Error ? err.message : String(err))}).</p>`;
    }
  }
}

loadRegistry();
