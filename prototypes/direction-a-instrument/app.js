(() => {
  'use strict';

  // 1. Live Browser Capability Probe (real checks, zero faked data)
  const setCap = (key, text, cls) => {
    const el = document.querySelector(`[data-cap="${key}"]`);
    if (!el) return;
    el.textContent = text;
    if (cls) el.classList.add(cls);
  };

  const hasWasm = typeof WebAssembly === 'object' && typeof WebAssembly.validate === 'function';
  setCap('wasm', hasWasm ? 'AVAILABLE' : 'MISSING', hasWasm ? 'cap-good' : 'cap-warn');

  let hasSimd = false;
  if (hasWasm) {
    try {
      // Minimal valid 128-bit WASM v128.const module
      hasSimd = WebAssembly.validate(new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11
      ]));
    } catch {
      hasSimd = false;
    }
  }
  setCap('simd', hasSimd ? 'SUPPORTED' : 'SCALAR ONLY', hasSimd ? 'cap-good' : 'cap-warn');

  const coi = Boolean(globalThis.crossOriginIsolated && typeof SharedArrayBuffer === 'function');
  setCap('coi', coi ? 'ISOLATED' : 'OFF (NO COI)', coi ? 'cap-good' : 'cap-warn');

  const hasWebGpu = Boolean(navigator.gpu);
  setCap('webgpu', hasWebGpu ? 'ADAPTER API' : 'FALLBACK', hasWebGpu ? 'cap-good' : 'cap-warn');

  setCap('cores', navigator.hardwareConcurrency ? `${navigator.hardwareConcurrency} LOGICAL` : 'UNKNOWN');

  // 2. Procedural Wave-Interference Isoline Field
  const canvas = document.getElementById('isoline-canvas');
  const seedEl = document.getElementById('iso-seed');
  const reseedBtn = document.getElementById('iso-reseed');
  const toggleBtn = document.getElementById('iso-toggle');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let seed = 421;
  let phase = 0;
  let paused = reduceMotion;
  let rafId = 0;

  if (toggleBtn && paused) {
    toggleBtn.setAttribute('aria-pressed', 'true');
    toggleBtn.textContent = 'Resume Field';
  }

  function seeded(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return x - Math.floor(x);
  }

  function drawIsolines() {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#f4f1ea';
    ctx.fillRect(0, 0, w, h);

    // Drafting grid
    ctx.strokeStyle = 'rgba(20,22,25,0.09)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= w; x += 40) {
      ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, h); ctx.stroke();
    }
    for (let y = 0; y <= h; y += 40) {
      ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke();
    }

    const s1 = 0.7 + seeded(seed) * 0.9;
    const s2 = 0.8 + seeded(seed + 11) * 1.1;
    const cx1 = w * (0.28 + seeded(seed + 2) * 0.25);
    const cy1 = h * (0.32 + seeded(seed + 5) * 0.22);
    const cx2 = w * (0.58 + seeded(seed + 7) * 0.2);
    const cy2 = h * (0.52 + seeded(seed + 9) * 0.25);

    const step = 10;
    const rows = Math.floor(h / step);
    const cols = Math.floor(w / step);

    // Draw contour dots / horizontal isoline ribbons
    for (let r = 0; r <= rows; r++) {
      const y = r * step;
      ctx.beginPath();
      let started = false;
      for (let c = 0; c <= cols; c++) {
        const x = c * step;
        const d1 = Math.hypot(x - cx1, y - cy1);
        const d2 = Math.hypot(x - cx2, y - cy2);
        const v = Math.sin(d1 * 0.055 * s1 - phase) + Math.cos(d2 * 0.048 * s2 + phase * 0.7);
        const yy = y + v * 12;
        if (!started) { ctx.moveTo(x, yy); started = true; }
        else { ctx.lineTo(x, yy); }
      }
      ctx.lineWidth = r % 6 === 0 ? 1.8 : 0.85;
      ctx.strokeStyle = r % 9 === 0 ? '#b83220' : (r % 6 === 0 ? '#0b6e69' : 'rgba(20,22,25,0.52)');
      ctx.stroke();
    }

    // Registration crosshairs at wave sources
    [[cx1, cy1, '#b83220'], [cx2, cy2, '#0b6e69']].forEach(([cx, cy, color]) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 8, 0, Math.PI * 2);
      ctx.moveTo(cx - 15, cy); ctx.lineTo(cx + 15, cy);
      ctx.moveTo(cx, cy - 15); ctx.lineTo(cx, cy + 15);
      ctx.stroke();
    });
  }

  function tick() {
    drawIsolines();
    if (!paused) {
      phase += 0.03;
      rafId = requestAnimationFrame(tick);
    }
  }

  if (reseedBtn) {
    reseedBtn.addEventListener('click', () => {
      seed = Math.floor(100 + Math.random() * 8999);
      if (seedEl) seedEl.textContent = `SEED ${String(seed).padStart(4, '0')}`;
      drawIsolines();
    });
  }
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      paused = !paused;
      toggleBtn.setAttribute('aria-pressed', String(paused));
      toggleBtn.textContent = paused ? 'Resume Field' : 'Pause Field';
      if (!paused) rafId = requestAnimationFrame(tick);
      else cancelAnimationFrame(rafId);
    });
  }
  tick();

  // 3. Chorus Field procedural spectrogram (static botanical instrument drawing)
  const spec = document.getElementById('spec-canvas');
  if (spec) {
    const sctx = spec.getContext('2d');
    if (sctx) {
      const w = spec.width, h = spec.height;
      sctx.fillStyle = '#162920';
      sctx.fillRect(0, 0, w, h);
      sctx.strokeStyle = 'rgba(216,229,220,0.12)';
      for (let y = 25; y < h; y += 35) {
        sctx.beginPath(); sctx.moveTo(0, y + 0.5); sctx.lineTo(w, y + 0.5); sctx.stroke();
      }
      // Subtle bird-call harmonic contours
      const calls = [
        { x: 40, y: 120, len: 68, slope: -0.45, color: '#e6b86a' },
        { x: 125, y: 92, len: 42, slope: 0.3, color: '#8fd1a6' },
        { x: 185, y: 140, len: 80, slope: -0.55, color: '#e6b86a' },
        { x: 280, y: 74, len: 54, slope: 0.22, color: '#d97252' },
        { x: 345, y: 128, len: 76, slope: -0.35, color: '#8fd1a6' },
      ];
      calls.forEach((c) => {
        for (let hIdx = 0; hIdx < 3; hIdx++) {
          sctx.beginPath();
          sctx.lineWidth = hIdx === 0 ? 3.2 : 1.4;
          sctx.strokeStyle = hIdx === 0 ? c.color : 'rgba(230,184,106,0.35)';
          for (let t = 0; t <= c.len; t += 2) {
            const px = c.x + t;
            const py = c.y - hIdx * 24 + t * c.slope + Math.sin(t * 0.28) * 6;
            if (t === 0) sctx.moveTo(px, py); else sctx.lineTo(px, py);
          }
          sctx.stroke();
        }
      });
    }
  }

  // 4. Filterable Calibration Ledger (explicitly labeled Phase 0 Concept Specimens)
  const SPECIMENS = [
    {
      id: 'SPC-01',
      title: 'AgentForge // Invoice Reconcile',
      sub: 'Phase 0 Concept — Flagship MVP Candidate',
      lane: 'automation',
      tags: ['automation', 'wasm'],
      runtime: 'Web Worker + Core WASM',
      payload: '~120 KB est.',
      egress: 'zero',
      egressLabel: '0 B (Execution)',
      thesis: 'AI authors a portable .aflow.json DAG once; deterministic browser code reconciles future monthly CSV batches at $0.00.',
      privacy: 'CSV ledgers never leave the tab. Optional AI authoring sends headers/schema only with BYOK OpenRouter.',
      question: 'Open: measure crossover row count where Rust/WASM beats plain JS parsing on typical SMB batches.'
    },
    {
      id: 'SPC-02',
      title: 'Local SQL Audit Desk',
      sub: 'Phase 0 Concept — DuckDB-Wasm',
      lane: 'automation',
      tags: ['automation', 'wasm'],
      runtime: 'WASM + SIMD + OPFS',
      payload: '~5–10 MB est.',
      egress: 'zero',
      egressLabel: '0 B (Local)',
      thesis: 'Drop messy Stripe, bank, or inventory CSV/Parquet exports and run analytical SQL anomaly queries offline.',
      privacy: 'Zero cloud warehouse upload; files reside only in memory or Origin Private File System.',
      question: 'Open: evaluate PGlite vs DuckDB-Wasm memory ceilings on mobile Safari.'
    },
    {
      id: 'SPC-03',
      title: 'Shift & Route Constraint Lab',
      sub: 'Phase 0 Concept — Z3 Solver',
      lane: 'automation',
      tags: ['automation', 'wasm'],
      runtime: 'WASM + Threads (COI)',
      payload: '~10–15 MB est.',
      egress: 'zero',
      egressLabel: '0 B (Local)',
      thesis: 'Verify small-business scheduling and pricing-rule conflicts with formal SAT/SMT proofs rather than fragile heuristics.',
      privacy: 'Requires per-route COOP/COEP headers for SharedArrayBuffer threaded speed.',
      question: 'Open: measure single-threaded fallback latency when COI is unavailable.'
    },
    {
      id: 'SPC-04',
      title: 'On-Device Doc Classifier',
      sub: 'Phase 0 Concept — ONNX Runtime Web',
      lane: 'automation',
      tags: ['automation', 'hybrid'],
      runtime: 'WebGPU / WASM SIMD',
      payload: 'Weights vary',
      egress: 'opt',
      egressLabel: 'One-time model DL',
      thesis: 'Private receipt OCR, tagging, and PII redaction using hardware-accelerated WebGPU inference inside the browser.',
      privacy: 'Documents stay local after optional cached model download into OPFS/IDB.',
      question: 'Open: quantify model download UX consent threshold and mobile WebGPU coverage.'
    },
    {
      id: 'SPC-05',
      title: 'Chorus Field',
      sub: 'Phase 0 Concept — BirdNET / WebAudio',
      lane: 'curiosity',
      tags: ['curiosity', 'hybrid'],
      runtime: 'WebAudio + WASM/ONNX',
      payload: 'TBD (weights)',
      egress: 'zero',
      egressLabel: '0 B (Local mic)',
      thesis: 'Dawn-chorus spectrogram listening notebook built purely for scientific curiosity — zero manufactured business angle.',
      privacy: 'Microphone and recording buffers stay completely on-device.',
      question: 'Open: verify BirdNET CC BY-NC-SA 4.0 weight restrictions before any public release.'
    },
    {
      id: 'SPC-06',
      title: 'Deterministic Physics & A-Life',
      sub: 'Phase 0 Concept — Rapier / Rust WASM',
      lane: 'curiosity',
      tags: ['curiosity', 'wasm'],
      runtime: 'Core WASM + Canvas',
      payload: '< 1 MB est.',
      egress: 'zero',
      egressLabel: '0 B (Local)',
      thesis: 'Seeded rigid-body contraptions and evolving artificial-life habitats replayable bit-for-bit from a compact seed.',
      privacy: 'Pure local compute with deterministic frame-step benchmarks vs JS.',
      question: 'Open: compare SIMD speedups vs Canvas 2D draw-call bottlenecks.'
    }
  ];

  const tbody = document.getElementById('ledger-body');
  const filterBtns = Array.from(document.querySelectorAll('.filter-btn'));
  let activeFilter = 'all';
  const expanded = new Set(['SPC-01']);

  function renderLedger() {
    if (!tbody) return;
    tbody.innerHTML = '';
    const rows = SPECIMENS.filter((s) => activeFilter === 'all' || s.tags.includes(activeFilter));
    rows.forEach((s) => {
      const isOpen = expanded.has(s.id);
      const tr = document.createElement('tr');
      tr.className = 'is-concept-row';
      tr.innerHTML = `
        <td class="mono">${s.id}</td>
        <td><span class="row-title">${s.title}</span><span class="row-sub">${s.sub}</span></td>
        <td><span class="row-tag">${s.lane === 'automation' ? 'SMB AUTOMATION' : 'CURIOSITY'}</span></td>
        <td class="mono">${s.runtime}</td>
        <td class="mono">${s.payload}</td>
        <td><span class="${s.egress === 'zero' ? 'egress-zero' : 'egress-opt'}">${s.egressLabel}</span></td>
        <td><button type="button" class="expand-btn" data-id="${s.id}" aria-expanded="${isOpen}">${isOpen ? 'Close −' : 'Inspect +'}</button></td>
      `;
      tbody.appendChild(tr);

      if (isOpen) {
        const dtr = document.createElement('tr');
        dtr.className = 'detail-row';
        dtr.innerHTML = `
          <td colspan="7">
            <div class="detail-grid">
              <div><h3>Concept Thesis</h3><p>${s.thesis}</p></div>
              <div><h3>Privacy &amp; Boundary</h3><p>${s.privacy}</p></div>
              <div><h3>Open Technical Question</h3><p>${s.question}</p></div>
            </div>
          </td>
        `;
        tbody.appendChild(dtr);
      }
    });

    tbody.querySelectorAll('.expand-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        if (!id) return;
        if (expanded.has(id)) expanded.delete(id);
        else expanded.add(id);
        renderLedger();
      });
    });
  }

  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFilter = btn.getAttribute('data-filter') || 'all';
      filterBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      renderLedger();
    });
  });

  renderLedger();
})();
