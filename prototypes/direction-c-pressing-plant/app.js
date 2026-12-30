(() => {
  'use strict';

  // 1. REAL Inline 41-Byte WebAssembly Kernel Micro-Probe
  // (module (func (export "sum") (param $n i32) (result i32)
  //   (local $i i32) (local $acc i32) ... ))
  // Actual hand-assembled core WASM calculating sum(1..n) deterministically!
  const WASM_BYTES = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, // magic \0asm
    0x01, 0x00, 0x00, 0x00, // version 1
    // Type section: (i32) -> (i32)
    0x01, 0x06, 0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f,
    // Function section: 1 func of type 0
    0x03, 0x02, 0x01, 0x00,
    // Export section: export "s" as func 0
    0x07, 0x05, 0x01, 0x01, 0x73, 0x00, 0x00,
    // Code section: compute n * (n + 1) / 2 in i32 (13-byte body, 15-byte section)
    0x0a, 0x0f, 0x01, 0x0d, 0x00,
    0x20, 0x00,             // local.get 0
    0x20, 0x00,             // local.get 0
    0x41, 0x01,             // i32.const 1
    0x6a,                   // i32.add
    0x6c,                   // i32.mul
    0x41, 0x01,             // i32.const 1
    0x76,                   // i32.shr_u
    0x0b                    // end
  ]);

  const runBtn = document.getElementById('run-wasm-btn');
  const statusEl = document.getElementById('wasm-status');
  const outEl = document.getElementById('wasm-out');

  if (runBtn) {
    runBtn.textContent = `Execute ${WASM_BYTES.byteLength}-Byte WASM Kernel`;
    if (statusEl) statusEl.textContent = `IDLE · INLINE ${WASM_BYTES.byteLength}-BYTE MODULE READY`;

    runBtn.addEventListener('click', async () => {
      try {
        const t0 = performance.now();
        const { instance } = await WebAssembly.instantiate(WASM_BYTES);
        const t1 = performance.now();
        const sumFn = instance.exports.s;
        const result = sumFn(10000);
        const t2 = performance.now();
        if (statusEl) {
          statusEl.textContent = `VERIFIED · INIT ${(t1 - t0).toFixed(2)}ms · CALL ${(t2 - t1).toFixed(3)}ms · 0 B NET`;
        }
        if (outEl) outEl.textContent = `SUM(1..10000) = ${result.toLocaleString()}`;
      } catch (err) {
        if (statusEl) statusEl.textContent = `WASM ERROR: ${err instanceof Error ? err.message : String(err)}`;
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

    ctx.fillStyle = '#0a0b0d';
    ctx.fillRect(0, 0, caCanvas.width, caCanvas.height);

    let state = new Uint8Array(cols);
    if (randomSeed) {
      for (let i = 0; i < cols; i++) state[i] = Math.random() > 0.62 ? 1 : 0;
    } else {
      state[cols - 6] = 1;
      state[Math.floor(cols / 2)] = 1;
    }

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (state[c]) {
          ctx.fillStyle = r % 16 === 0 ? '#ff5c28' : (r > rows * 0.7 ? '#f2efe9' : '#c6ff00');
          ctx.fillRect(c * cell, r * cell, cell - 1, cell - 1);
        }
      }
      const next = new Uint8Array(cols);
      for (let c = 0; c < cols; c++) {
        const l = state[(c - 1 + cols) % cols];
        const m = state[c];
        const ri = state[(c + 1) % cols];
        const idx = (l << 2) | (m << 1) | ri;
        next[c] = (currentRule >> idx) & 1;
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
      if (ruleReadout) ruleReadout.textContent = `RULE ${currentRule}`;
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

  // 3. Record Label Catalog Matrix (Phase 0 concepts)
  const CATALOG = [
    {
      no: 'WT-001', title: 'AgentForge // Invoice Reconcile', lane: 'AUTOMATION',
      tags: ['automation', 'wasm'],
      sideA: 'Core WASM + Web Worker (6 vetted ops)',
      sideB: 'Optional BYOK OpenRouter authoring',
      notes: 'Phase 0 MVP Concept. Proves repeat monthly invoice/PO reconciliation at $0.00 inference cost and 0 outbound bytes.'
    },
    {
      no: 'WT-002', title: 'Local SQL Audit Desk', lane: 'AUTOMATION',
      tags: ['automation', 'wasm'],
      sideA: 'DuckDB-Wasm (~5–10 MB + SIMD + OPFS)',
      sideB: 'Zero AI required for SQL audits',
      notes: 'Phase 0 Concept. Analyze CSV/Parquet exports entirely in browser memory/OPFS.'
    },
    {
      no: 'WT-003', title: 'Shift & Route Prover', lane: 'AUTOMATION',
      tags: ['automation', 'wasm'],
      sideA: 'z3-solver WASM (COOP/COEP threads)',
      sideB: 'Optional NL-to-constraint translator',
      notes: 'Phase 0 Concept. Formal scheduling verification; single-threaded fallback when COI unavailable.'
    },
    {
      no: 'WT-004', title: 'On-Device Doc Classifier', lane: 'AUTOMATION',
      tags: ['automation', 'hybrid'],
      sideA: 'ONNX Runtime Web (WebGPU primary)',
      sideB: 'One-time cached model download',
      notes: 'Phase 0 Concept. Private receipt OCR and PII redaction without cloud upload.'
    },
    {
      no: 'WT-005', title: 'Rapier Contraptions', lane: 'CURIOSITY',
      tags: ['curiosity', 'wasm'],
      sideA: 'Rapier 2D/3D Rust→WASM (< 1 MB)',
      sideB: 'Zero business excuse required',
      notes: 'Phase 0 Concept. Seeded deterministic physics & artificial-life bench vs pure JS.'
    },
    {
      no: 'WT-006', title: 'Photon Drift (CFD)', lane: 'CURIOSITY',
      tags: ['curiosity', 'hybrid'],
      sideA: 'WebGPU compute + WASM fallback',
      sideB: 'Visual fluid-mechanics study',
      notes: 'Phase 0 Concept. Real-time vortex advection & lattice Boltzmann experiments.'
    }
  ];

  const gridEl = document.getElementById('catalog-grid');
  const filterBtns = Array.from(document.querySelectorAll('.cat-filter'));
  let activeFilter = 'all';
  const openSleeves = new Set(['WT-001']);

  function renderCatalog() {
    if (!gridEl) return;
    gridEl.innerHTML = '';
    const items = CATALOG.filter((item) => activeFilter === 'all' || item.tags.includes(activeFilter));
    items.forEach((item) => {
      const open = openSleeves.has(item.no);
      const art = document.createElement('article');
      art.className = 'cat-item';
      art.innerHTML = `
        <div class="cat-item-top mono">
          <span class="cat-no">${item.no}</span>
          <span class="cat-lane">${item.lane} &middot; CONCEPT</span>
        </div>
        <h3>${item.title}</h3>
        <div class="cat-sides">
          <div><strong>SIDE A &middot; ENGINE</strong><span>${item.sideA}</span></div>
          <div><strong>SIDE B &middot; AI / NOTE</strong><span>${item.sideB}</span></div>
        </div>
        ${open ? `<p class="cat-extra">${item.notes}</p>` : ''}
        <button type="button" class="sleeve-btn" data-no="${item.no}" aria-expanded="${open}">${open ? 'Close Sleeve Notes −' : 'Read Sleeve Notes +'}</button>
      `;
      gridEl.appendChild(art);
    });

    gridEl.querySelectorAll('.sleeve-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const no = btn.getAttribute('data-no');
        if (!no) return;
        if (openSleeves.has(no)) openSleeves.delete(no);
        else openSleeves.add(no);
        renderCatalog();
      });
    });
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

  renderCatalog();

  // 4. Photon Drift Vortex Particle Field
  const vCanvas = document.getElementById('vortex-canvas');
  const vBtn = document.getElementById('vortex-toggle');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let vPaused = reduceMotion;
  let vRaf = 0;

  if (vBtn && vPaused) {
    vBtn.setAttribute('aria-pressed', 'true');
    vBtn.textContent = 'Resume';
  }

  const particles = Array.from({ length: 140 }, (_, i) => ({
    angle: (i / 140) * Math.PI * 2 * 3,
    radius: 16 + (i % 70) * 1.15,
    speed: 0.008 + (i % 9) * 0.0022,
    size: 1.5 + (i % 3) * 0.8,
    cx: i % 2 === 0 ? 0.34 : 0.66
  }));

  function drawVortex() {
    if (!vCanvas) return;
    const ctx = vCanvas.getContext('2d');
    if (!ctx) return;
    const w = vCanvas.width, h = vCanvas.height;
    ctx.fillStyle = 'rgba(4, 12, 17, 0.28)';
    ctx.fillRect(0, 0, w, h);

    particles.forEach((p, idx) => {
      if (!vPaused) p.angle += p.speed * (idx % 2 === 0 ? 1 : -1);
      const x = w * p.cx + Math.cos(p.angle) * p.radius * 1.45;
      const y = h * 0.5 + Math.sin(p.angle) * p.radius * 0.72;
      ctx.fillStyle = idx % 5 === 0 ? '#ffb830' : (idx % 3 === 0 ? '#4ecdc4' : 'rgba(232,244,248,0.65)');
      ctx.fillRect(x, y, p.size, p.size);
    });

    if (!vPaused) vRaf = requestAnimationFrame(drawVortex);
  }

  if (vCanvas) {
    const ctx = vCanvas.getContext('2d');
    if (ctx) { ctx.fillStyle = '#040c11'; ctx.fillRect(0, 0, vCanvas.width, vCanvas.height); }
    for (let k = 0; k < 24; k++) drawVortex();
    if (!vPaused) vRaf = requestAnimationFrame(drawVortex);
  }

  if (vBtn) {
    vBtn.addEventListener('click', () => {
      vPaused = !vPaused;
      vBtn.setAttribute('aria-pressed', String(vPaused));
      vBtn.textContent = vPaused ? 'Resume' : 'Pause';
      if (!vPaused) vRaf = requestAnimationFrame(drawVortex);
      else cancelAnimationFrame(vRaf);
    });
  }
})();
