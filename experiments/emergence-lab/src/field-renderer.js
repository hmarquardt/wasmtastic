/**
 * Canvas 2D fluorescence-microscopy field renderer for WT-005.
 * Pure rendering: consumes simulation snapshots from the worker; never simulates.
 */
import { SNAPSHOT_STRIDE, TRAIT_BOUNDS } from './model.js';
import { LINEAGE_PALETTE, lineageColor } from './telemetry.js';

const FOOD_OFFSCREEN_MAX = 128;
const TRAIT_STOPS = [
  [0.0, [86, 107, 255]],
  [0.35, [167, 139, 250]],
  [0.65, [47, 224, 194]],
  [0.85, [244, 184, 96]],
  [1.0, [255, 122, 107]],
];

function lerpColor(stops, t) {
  const x = Math.max(0, Math.min(1, t));
  for (let i = 0; i < stops.length - 1; i += 1) {
    const [a, ca] = stops[i];
    const [b, cb] = stops[i + 1];
    if (x <= b) {
      const k = (x - a) / (b - a || 1);
      return `rgb(${Math.round(ca[0] + (cb[0] - ca[0]) * k)},${Math.round(ca[1] + (cb[1] - ca[1]) * k)},${Math.round(ca[2] + (cb[2] - ca[2]) * k)})`;
    }
  }
  return `rgb(${stops[stops.length - 1][1].join(',')})`;
}

export function traitGradientColor(t) {
  return lerpColor(TRAIT_STOPS, t);
}

export function createFieldRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const foodCanvas = document.createElement('canvas');
  const foodCtx = foodCanvas.getContext('2d');
  let foodImage = null;
  let lastFoodGrid = 0;
  let lastFoodSnapshot = null;
  let dpr = 1;
  let cssW = 0;
  let cssH = 0;

  function ensureSize() {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w !== cssW || h !== cssH || nextDpr !== dpr || canvas.width !== Math.round(w * nextDpr) || canvas.height !== Math.round(h * nextDpr)) {
      cssW = w; cssH = h; dpr = nextDpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    return { w: cssW, h: cssH };
  }

  function makeTransform(view, worldSize, w, h) {
    const baseScale = (Math.min(w, h) * 0.92) / worldSize;
    const scale = baseScale * (view.zoom || 1);
    return {
      scale,
      toScreen: (wx, wy) => ({
        x: w / 2 + (wx - view.cx) * scale,
        y: h / 2 + (wy - view.cy) * scale,
      }),
      toWorld: (sx, sy) => ({
        x: view.cx + (sx - w / 2) / scale,
        y: view.cy + (sy - h / 2) / scale,
      }),
    };
  }

  function drawFood(snapshot, gridDim, worldSize, tr, view, w, h, dpr) {
    const food = snapshot.food;
    if (!food) return;
    const g = gridDim;
    if (!foodImage || lastFoodGrid !== g || !lastFoodSnapshot || lastFoodSnapshot.food !== food) {
      foodCanvas.width = Math.min(g, FOOD_OFFSCREEN_MAX);
      foodCanvas.height = Math.min(g, FOOD_OFFSCREEN_MAX);
      foodImage = foodCtx.createImageData(foodCanvas.width, foodCanvas.height);
      lastFoodGrid = g;
    }
    const fw = foodCanvas.width;
    const fh = foodCanvas.height;
    const data = foodImage.data;
    for (let y = 0; y < fh; y += 1) {
      const gy = Math.min(g - 1, Math.floor((y / fh) * g));
      for (let x = 0; x < fw; x += 1) {
        const gx = Math.min(g - 1, Math.floor((x / fw) * g));
        const v = Math.max(0, Math.min(1, food[gy * g + gx]));
        const p = (y * fw + x) * 4;
        const glow = Math.pow(v, 0.9);
        data[p] = Math.round(12 + 142 * glow);
        data[p + 1] = Math.round(20 + 96 * Math.pow(v, 1.2));
        data[p + 2] = Math.round(22 + 24 * Math.pow(v, 1.8));
        data[p + 3] = Math.round(Math.min(235, 168 * Math.pow(v, 0.98)));
      }
    }
    foodCtx.putImageData(foodImage, 0, 0);
    lastFoodSnapshot = snapshot;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.translate(w / 2, h / 2);
    ctx.scale(tr.scale, tr.scale);
    ctx.translate(-view.cx, -view.cy);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.84;
    ctx.drawImage(foodCanvas, 0, 0, worldSize, worldSize);
    ctx.restore();
  }

  function organismColor(i, orgs, mode, bounds) {
    const o = i * SNAPSHOT_STRIDE;
    if (mode === 'lineage') return lineageColor(orgs[o + 8]);
    if (mode === 'energy') return lerpColor(TRAIT_STOPS, Math.max(0, Math.min(1, orgs[o + 2] / 160)));
    let value = 0;
    let b = null;
    if (mode === 'speed') { value = orgs[o + 3]; b = bounds.speed; }
    else if (mode === 'sense') { value = orgs[o + 4]; b = bounds.sense; }
    else if (mode === 'metabolism') { value = orgs[o + 5]; b = bounds.metabolism; }
    else if (mode === 'reproduction') { value = orgs[o + 6]; b = bounds.reproduction; }
    if (!b) return '#2fe0c2';
    const t = (value - b.min) / (b.max - b.min || 1);
    return lerpColor(TRAIT_STOPS, Math.max(0, Math.min(1, t)));
  }

  function draw(snapshot, view, options = {}) {
    if (!snapshot) return 0;
    const t0 = performance.now();
    const { w, h } = ensureSize();
    const worldSize = snapshot.meta.worldSize || 512;
    const gridDim = snapshot.meta.gridDim || 64;
    const tr = makeTransform(view, worldSize, w, h);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    // Deep charcoal background with a subtle microscope vignette.
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.48, Math.min(w, h) * 0.12, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    bg.addColorStop(0, '#111b1c');
    bg.addColorStop(0.62, '#0c1314');
    bg.addColorStop(1, '#070b0c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const baseScale = tr.scale;
    const worldTransform = baseScale;
    // World plate frame and faint graticule.
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(baseScale, baseScale);
    ctx.translate(-view.cx, -view.cy);
    ctx.strokeStyle = 'rgba(244,232,214,0.11)';
    ctx.lineWidth = 1 / baseScale;
    const gridStep = worldSize / 8;
    ctx.beginPath();
    for (let i = 1; i < 8; i += 1) {
      const p = i * gridStep;
      ctx.moveTo(p, 0); ctx.lineTo(p, worldSize);
      ctx.moveTo(0, p); ctx.lineTo(worldSize, p);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(244,232,214,0.28)';
    ctx.lineWidth = 1.4 / baseScale;
    ctx.strokeRect(0, 0, worldSize, worldSize);
    ctx.restore();

    drawFood(snapshot, gridDim, worldSize, tr, view, w, h, dpr);

    // Sensing radii (optional for all, always for selected).
    const orgs = snapshot.orgs;
    const count = snapshot.meta.population;
    const selectedId = options.selectedId;
    if (options.showSenseRings) {
      ctx.save();
      ctx.lineWidth = 1;
      for (let i = 0; i < count; i += 1) {
        const o = i * SNAPSHOT_STRIDE;
        const sense = orgs[o + 4];
        if (sense <= 0) continue;
        const p = tr.toScreen(orgs[o], orgs[o + 1]);
        ctx.beginPath();
        ctx.arc(p.x, p.y, sense * baseScale, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(244,184,96,0.12)';
        ctx.stroke();
      }
      ctx.restore();
    }
    let selectedOrg = null;
    if (selectedId != null) {
      for (let i = 0; i < count; i += 1) {
        if (orgs[i * SNAPSHOT_STRIDE + 7] === selectedId) { selectedOrg = i; break; }
      }
      if (selectedOrg !== null) {
        const o = selectedOrg * SNAPSHOT_STRIDE;
        const p = tr.toScreen(orgs[o], orgs[o + 1]);
        const sense = orgs[o + 4];
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(8, sense * baseScale), 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(244,232,214,0.78)';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Organisms: bioluminescent halos + crisp bodies.
    const mode = options.colorMode || 'lineage';
    const bounds = options.bounds || TRAIT_BOUNDS;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    let lastColor = '';
    for (let i = 0; i < count; i += 1) {
      const o = i * SNAPSHOT_STRIDE;
      const energy = orgs[o + 2];
      const p = tr.toScreen(orgs[o], orgs[o + 1]);
      if (p.x < -30 || p.y < -30 || p.x > w + 30 || p.y > h + 30) continue;
      const color = organismColor(i, orgs, mode, bounds);
      if (color !== lastColor) { ctx.fillStyle = color; lastColor = color; }
      const r = Math.max(1.5, 2.4 + (energy / 160) * 2.6) * Math.min(1.7, Math.max(0.82, baseScale * 0.95));
      ctx.globalAlpha = 0.14;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.86;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = '#f6fff8';
      ctx.beginPath();
      ctx.arc(p.x - r * 0.22, p.y - r * 0.22, Math.max(0.6, r * 0.28), 0, Math.PI * 2);
      ctx.fill();
      lastColor = color;
    }
    ctx.restore();

    if (selectedOrg !== null) {
      const o = selectedOrg * SNAPSHOT_STRIDE;
      const p = tr.toScreen(orgs[o], orgs[o + 1]);
      ctx.save();
      ctx.strokeStyle = '#fff7e6';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(9, 7 + (orgs[o + 2] / 160) * 6), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (count === 0) {
      ctx.save();
      ctx.fillStyle = 'rgba(255,122,107,0.92)';
      ctx.font = '600 22px "Cormorant Garamond", Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText('EXTINCTION — no living organisms remain', w / 2, h / 2 - 4);
      ctx.fillStyle = 'rgba(244,232,214,0.6)';
      ctx.font = '12px "Space Mono", monospace';
      ctx.fillText('restart or edit the protocol to seed a new run', w / 2, h / 2 + 20);
      ctx.restore();
    }
    return performance.now() - t0;
  }

  function hitTest(snapshot, view, cssX, cssY, radiusPx = 16) {
    if (!snapshot) return null;
    const { w, h } = ensureSize();
    const tr = makeTransform(view, snapshot.meta.worldSize || 512, w, h);
    const orgs = snapshot.orgs;
    const count = snapshot.meta.population;
    let best = null;
    let bestD = radiusPx * radiusPx;
    for (let i = 0; i < count; i += 1) {
      const o = i * SNAPSHOT_STRIDE;
      const p = tr.toScreen(orgs[o], orgs[o + 1]);
      const dx = p.x - cssX;
      const dy = p.y - cssY;
      const d = dx * dx + dy * dy;
      if (d <= bestD) { bestD = d; best = orgs[o + 7]; }
    }
    return best;
  }

  function screenToWorld(view, worldSize, cssX, cssY) {
    const { w, h } = ensureSize();
    const tr = makeTransform(view, worldSize, w, h);
    return tr.toWorld(cssX, cssY);
  }

  function cssSize() {
    const rect = canvas.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }

  return { draw, hitTest, screenToWorld, cssSize, ensureSize };
}

export { LINEAGE_PALETTE };
