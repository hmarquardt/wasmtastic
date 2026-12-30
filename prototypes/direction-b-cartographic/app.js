(() => {
  'use strict';

  // 1. Generative Topographic Contour Atlas
  const canvas = document.getElementById('topo-canvas');
  const coordEl = document.getElementById('topo-coords');
  const driftBtn = document.getElementById('topo-drift');
  const layerBtns = Array.from(document.querySelectorAll('[data-layer]'));
  const layers = { contours: true, grid: true };
  let animating = false;
  let t = 0;
  let raf = 0;

  function elevation(nx, ny, tt) {
    const a = Math.sin(nx * 4.4 + tt * 0.4) * Math.cos(ny * 3.8 - tt * 0.25);
    const b = Math.exp(-((nx - 0.36) ** 2 + (ny - 0.42) ** 2) * 9.5) * 1.45;
    const c = Math.exp(-((nx - 0.72) ** 2 + (ny - 0.62) ** 2) * 11.0) * 1.15;
    const d = Math.sin((nx + ny) * 8.0 + tt * 0.2) * 0.14;
    return a * 0.45 + b + c + d;
  }

  function drawMap() {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#0e1c29';
    ctx.fillRect(0, 0, w, h);

    if (layers.grid) {
      ctx.strokeStyle = 'rgba(247,243,235,0.09)';
      ctx.lineWidth = 1;
      for (let x = 0; x <= w; x += 56) {
        ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, h); ctx.stroke();
      }
      for (let y = 0; y <= h; y += 55) {
        ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke();
      }
    }

    if (layers.contours) {
      const cols = 72, rows = 56;
      const cw = w / cols, ch = h / rows;
      const field = [];
      for (let r = 0; r <= rows; r++) {
        const row = [];
        for (let c = 0; c <= cols; c++) row.push(elevation(c / cols, r / rows, t));
        field.push(row);
      }

      const levels = [-0.25, 0.0, 0.22, 0.44, 0.66, 0.88, 1.1, 1.32];
      levels.forEach((lv, idx) => {
        ctx.beginPath();
        ctx.strokeStyle = idx >= 6 ? '#d9a128' : (idx % 2 === 0 ? 'rgba(247,243,235,0.62)' : 'rgba(130,178,225,0.42)');
        ctx.lineWidth = idx === 6 ? 1.8 : 1.05;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const v0 = field[r][c], v1 = field[r][c + 1], v2 = field[r + 1][c + 1], v3 = field[r + 1][c];
            const pts = [];
            const interp = (a, b) => (lv - a) / (b - a || 1e-6);
            if ((v0 < lv) !== (v1 < lv)) pts.push([(c + interp(v0, v1)) * cw, r * ch]);
            if ((v1 < lv) !== (v2 < lv)) pts.push([(c + 1) * cw, (r + interp(v1, v2)) * ch]);
            if ((v2 < lv) !== (v3 < lv)) pts.push([(c + interp(v3, v2)) * cw, (r + 1) * ch]);
            if ((v3 < lv) !== (v0 < lv)) pts.push([c * cw, (r + interp(v0, v3)) * ch]);
            if (pts.length >= 2) {
              ctx.moveTo(pts[0][0], pts[0][1]);
              ctx.lineTo(pts[1][0], pts[1][1]);
            }
          }
        }
        ctx.stroke();
      });
    }

    // Two survey beacons
    [[0.36, 0.42, 'PT-01'], [0.72, 0.62, 'PT-02']].forEach(([nx, ny, lbl]) => {
      const px = nx * w, py = ny * h;
      ctx.fillStyle = '#d9a128';
      ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill();
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.fillStyle = '#f7f3eb';
      ctx.fillText(lbl, px + 8, py + 4);
    });
  }

  function loop() {
    drawMap();
    if (animating) {
      t += 0.03;
      raf = requestAnimationFrame(loop);
    }
  }

  layerBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-layer');
      if (!key) return;
      layers[key] = !layers[key];
      btn.classList.toggle('is-on', layers[key]);
      btn.setAttribute('aria-pressed', String(layers[key]));
      drawMap();
    });
  });

  if (driftBtn) {
    driftBtn.addEventListener('click', () => {
      animating = !animating;
      driftBtn.setAttribute('aria-pressed', String(animating));
      driftBtn.textContent = animating ? 'Stop Drift' : 'Animate Drift';
      if (animating) raf = requestAnimationFrame(loop);
      else cancelAnimationFrame(raf);
    });
  }

  if (canvas && coordEl) {
    canvas.addEventListener('pointermove', (e) => {
      const rect = canvas.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const lat = (45 - ny * 10).toFixed(2);
      const lon = (92 - nx * 12).toFixed(2);
      const elev = Math.round((elevation(nx, ny, t) + 0.5) * 420);
      coordEl.textContent = `${lat}°N · ${lon}°W · ${elev}m`;
    });
  }

  drawMap();

  // 2. Interactive 2D Cartographic Territory Plot (Phase 0 concepts)
  const PLACES = [
    {
      id: 'agentforge', short: 'AF', name: 'AgentForge // Reconcile', x: 20, y: 20,
      summary: 'AI drafts a declarative .aflow.json reconciliation DAG once; vetted Web Worker WASM modules run future monthly invoice/PO batches at $0.00.',
      lane: 'Small-Business Automation', runtime: 'Core WASM + Web Worker', egress: '0 bytes during execution', status: 'Phase 0 MVP Candidate'
    },
    {
      id: 'duckdb', short: 'SQ', name: 'Local SQL Audit Desk', x: 30, y: 36,
      summary: 'DuckDB-Wasm analytical queries directly over dropped CSV/Parquet exports — audit margins and anomalies with zero cloud upload.',
      lane: 'Small-Business Automation', runtime: 'WASM + SIMD + OPFS (~5–10 MB)', egress: '0 bytes local', status: 'Tier 1 Backlog Concept'
    },
    {
      id: 'z3', short: 'Z3', name: 'Schedule & Rule Prover', x: 18, y: 56,
      summary: 'Formal constraint solving for shift rosters, pricing conflicts, and delivery routes via Z3 compiled to WebAssembly.',
      lane: 'Small-Business Automation', runtime: 'WASM + Threads (requires COI)', egress: '0 bytes local', status: 'Tier 2 Backlog Concept'
    },
    {
      id: 'onnx', short: 'ML', name: 'On-Device Doc Classifier', x: 34, y: 76,
      summary: 'Private receipt OCR and PII redaction using ONNX Runtime Web with WebGPU acceleration and WASM fallback.',
      lane: 'Small-Business Automation', runtime: 'WebGPU / WASM SIMD', egress: 'One-time model download', status: 'Tier 2 Backlog Concept'
    },
    {
      id: 'lattice', short: 'L9', name: 'Lattice 9 (CAD)', x: 66, y: 42,
      summary: 'Programmable 3D enclosures and brackets built with Replicad and OpenCascade.js exporting STEP/STL straight from a browser tab.',
      lane: 'Hybrid (Creative + Quoting)', runtime: 'Heavy WASM (~15–30 MB)', egress: '0 bytes after load', status: 'Tier 3 Backlog Concept'
    },
    {
      id: 'chorus', short: 'CF', name: 'Chorus Field', x: 80, y: 72,
      summary: 'Dawn-chorus bioacoustic listening notebook exploring local spectrogram analysis — zero artificial business justification required.',
      lane: 'Curiosity & Science', runtime: 'WebAudio + WASM/ONNX', egress: '0 bytes mic data', status: 'Tier 3 Backlog Concept'
    }
  ];

  const mapEl = document.getElementById('territory-map');
  const indexEl = document.getElementById('atlas-index');
  const dCoord = document.getElementById('dossier-coord');
  const dTitle = document.getElementById('dossier-title');
  const dSummary = document.getElementById('dossier-summary');
  const dFacts = document.getElementById('dossier-facts');
  let activeId = 'agentforge';

  function selectPlace(id) {
    activeId = id;
    const p = PLACES.find((item) => item.id === id) || PLACES[0];
    if (dCoord) dCoord.textContent = `COORD [${p.x}, ${p.y}] · ${p.status.toUpperCase()}`;
    if (dTitle) dTitle.textContent = p.name;
    if (dSummary) dSummary.textContent = p.summary;
    if (dFacts) {
      dFacts.innerHTML = `
        <div><dt>Lane</dt><dd>${p.lane}</dd></div>
        <div><dt>Target Runtime</dt><dd class="mono">${p.runtime}</dd></div>
        <div><dt>Network / Egress</dt><dd>${p.egress}</dd></div>
      `;
    }
    mapEl?.querySelectorAll('.map-pin').forEach((b) => {
      const on = b.getAttribute('data-id') === id;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    indexEl?.querySelectorAll('.index-chip').forEach((b) => {
      const on = b.getAttribute('data-id') === id;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  if (mapEl && indexEl) {
    PLACES.forEach((p, idx) => {
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'map-pin';
      pin.style.left = `${p.x}%`;
      pin.style.top = `${p.y}%`;
      pin.setAttribute('data-id', p.id);
      pin.setAttribute('aria-label', `${p.name} (${p.status})`);
      pin.textContent = p.short;
      pin.addEventListener('click', () => selectPlace(p.id));
      mapEl.appendChild(pin);

      const li = document.createElement('li');
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'index-chip';
      chip.setAttribute('data-id', p.id);
      chip.textContent = `0${idx + 1} · ${p.name}`;
      chip.addEventListener('click', () => selectPlace(p.id));
      li.appendChild(chip);
      indexEl.appendChild(li);
    });
  }

  selectPlace('agentforge');
})();
