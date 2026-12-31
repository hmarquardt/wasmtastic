/**
 * Warm-paper scientific charts for WT-005: ecology time-series and trait
 * histograms, drawn with Canvas 2D on the main thread from telemetry/snapshots.
 */
import { SNAPSHOT_STRIDE, TRAIT_BOUNDS } from './model.js';
import { downsampleSeries } from './telemetry.js';

const PAPER = '#fbf7ee';
const INK = '#1e2928';
const MUTED = '#63716d';
const RULE = '#cfc4ae';
const TEAL = '#0e9d8b';
const AMBER = '#c98616';
const CORAL = '#dc5b4b';
const VIOLET = '#7c63d8';
const SLATE = '#536b78';

function setupCanvas(canvas, cssHeight) {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(260, Math.round(rect.width || 600));
  const h = Math.max(180, Math.round(cssHeight || rect.height || 240));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function line(ctx, pts) {
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
}

export function drawEcologyChart(canvas, series, { events = [], compares = [], scenario = null } = {}) {
  const { ctx, w, h } = setupCanvas(canvas, 286);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  const padL = 46, padR = 44, padT = 28, padB = 26;
  const plotW = w - padL - padR;
  const bottomH = Math.max(54, Math.round((h - padT - padB) * 0.27));
  const gap = 20;
  const topH = h - padT - padB - bottomH - gap;
  const topY = padT;
  const botY = topY + topH + gap;
  ctx.font = '11px "Space Mono", monospace';
  ctx.fillStyle = MUTED;
  ctx.strokeStyle = RULE;
  ctx.lineWidth = 1;

  const maxStep = Math.max(10, series.length ? series[series.length - 1].step : 10);
  const maxPop = Math.max(10, scenario?.population?.max || 100, ...series.map((r) => r.population));
  const maxFood = 1;
  const xOf = (step) => padL + (step / maxStep) * plotW;

  // Background grid (both plots).
  for (let i = 0; i <= 4; i += 1) {
    const y1 = topY + (topH * i) / 4;
    ctx.beginPath(); ctx.moveTo(padL, y1); ctx.lineTo(padL + plotW, y1); ctx.stroke();
    const y2 = botY + (bottomH * (4 - i)) / 4;
    ctx.beginPath(); ctx.moveTo(padL, y2); ctx.lineTo(padL + plotW, y2); ctx.stroke();
  }
  // Axes labels.
  ctx.fillStyle = MUTED;
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i += 1) {
    const popVal = Math.round((maxPop * (4 - i)) / 4);
    ctx.fillText(String(popVal), padL - 7, topY + (topH * i) / 4 + 4);
    const foodVal = Math.round((maxFood * (4 - i)) / 4 * 100);
    ctx.fillText(`${foodVal}%`, padL + plotW + 6, topY + (topH * i) / 4 + 4);
  }
  ctx.textAlign = 'center';
  ctx.fillText('step →', padL + plotW / 2, h - 4);
  ctx.textAlign = 'left';
  ctx.fillStyle = TEAL;
  ctx.fillText('population', padL + 4, topY - 10);
  ctx.fillStyle = AMBER;
  ctx.fillText('food', padL + 98, topY - 10);
  ctx.fillStyle = CORAL;
  ctx.fillText('births/100 steps', padL + 150, topY - 10);
  ctx.fillStyle = VIOLET;
  ctx.fillText('deaths/100 steps', padL + 274, topY - 10);
  ctx.fillStyle = MUTED;
  ctx.textAlign = 'right';
  ctx.fillText(`peak pop ${maxPop}`, w - 10, topY - 10);

  // Event vertical markers.
  for (const ev of events) {
    const x = xOf(ev.step);
    if (x < padL || x > padL + plotW) continue;
    ctx.save();
    ctx.setLineDash(ev.type === 'shock' ? [4, 3] : [2, 3]);
    ctx.strokeStyle = ev.type === 'extinction' ? CORAL : ev.type === 'bottleneck' ? VIOLET : AMBER;
    ctx.beginPath(); ctx.moveTo(x, topY); ctx.lineTo(x, h - padB + 6); ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.translate(x + 4, topY + 12);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'left';
    ctx.fillStyle = ev.type === 'shock' ? AMBER : ev.type === 'extinction' ? CORAL : VIOLET;
    ctx.font = '9px "Space Mono", monospace';
    ctx.fillText(ev.type.toUpperCase(), 0, 0);
    ctx.restore();
  }

  // Compare overlays (population only, dashed).
  for (const cmp of compares) {
    if (!cmp.series || cmp.series.length < 2) continue;
    const maxS = Math.max(1, cmp.series[cmp.series.length - 1].step);
    const pts = cmp.series.map((r) => ({
      x: padL + (Math.min(r.step, cmp.maxStep || maxS) / maxStep) * plotW,
      y: topY + topH * (1 - Math.max(0, r.population) / Math.max(maxPop, cmp.peak || 0)),
    }));
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = cmp.color || VIOLET;
    ctx.lineWidth = 1.2;
    line(ctx, pts); ctx.stroke();
    ctx.restore();
  }

  if (series.length >= 2) {
    const popPts = series.map((r) => ({ x: xOf(r.step), y: topY + topH * (1 - r.population / maxPop) }));
    const foodPts = series.map((r) => ({ x: xOf(r.step), y: topY + topH * (1 - r.foodFraction) }));
    ctx.save();
    ctx.lineWidth = 1.9;
    ctx.strokeStyle = AMBER;
    line(ctx, foodPts); ctx.stroke();
    ctx.strokeStyle = TEAL;
    ctx.lineWidth = 2.2;
    line(ctx, popPts); ctx.stroke();
    // tiny area fill under population
    ctx.globalAlpha = 0.09;
    ctx.fillStyle = TEAL;
    ctx.beginPath();
    ctx.moveTo(popPts[0].x, topY + topH);
    popPts.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(popPts[popPts.length - 1].x, topY + topH);
    ctx.closePath(); ctx.fill();
    ctx.restore();

    const maxRate = Math.max(10, ...series.map((r) => Math.max(r.birthRatePer100, r.deathRatePer100))) * 1.1;
    const bPts = series.map((r) => ({ x: xOf(r.step), y: botY + bottomH * (1 - r.birthRatePer100 / maxRate) }));
    const dPts = series.map((r) => ({ x: xOf(r.step), y: botY + bottomH * (1 - r.deathRatePer100 / maxRate) }));
    ctx.save();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = CORAL;
    line(ctx, bPts); ctx.stroke();
    ctx.strokeStyle = VIOLET;
    line(ctx, dPts); ctx.stroke();
    ctx.restore();
    ctx.fillStyle = MUTED;
    ctx.textAlign = 'left';
    ctx.fillText(`rates /100 steps · max ${maxRate.toFixed(0)}`, padL + 2, botY + 11);
  } else {
    ctx.fillStyle = MUTED;
    ctx.textAlign = 'center';
    ctx.fillText('waiting for telemetry samples…', padL + plotW / 2, topY + topH / 2);
  }
  // x-axis ticks for step
  ctx.fillStyle = MUTED;
  ctx.textAlign = 'center';
  for (let i = 0; i <= 4; i += 1) {
    const step = Math.round((maxStep * i) / 4);
    ctx.fillText(String(step), padL + (plotW * i) / 4, h - 10);
  }
}

function histogram(values, min, max, bins) {
  const counts = new Array(bins).fill(0);
  const span = max - min || 1;
  for (const v of values) {
    const idx = Math.max(0, Math.min(bins - 1, Math.floor(((v - min) / span) * bins)));
    counts[idx] += 1;
  }
  return counts;
}

export function drawTraitHistograms(canvas, snapshot, bounds = TRAIT_BOUNDS) {
  const { ctx, w, h } = setupCanvas(canvas, 240);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  const count = snapshot?.meta?.population || 0;
  if (!count) {
    ctx.fillStyle = MUTED;
    ctx.font = '12px "Space Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('no living organisms — trait distribution unavailable', w / 2, h / 2);
    return;
  }
  const orgs = snapshot.orgs;
  const defs = [
    { key: 'speed', idx: 3, label: 'Speed', unit: 'units/tick', color: TEAL },
    { key: 'sense', idx: 4, label: 'Sensing range', unit: 'units', color: VIOLET },
    { key: 'metabolism', idx: 5, label: 'Metabolism', unit: '×', color: AMBER },
    { key: 'reproduction', idx: 6, label: 'Reproductive investment', unit: '0–1', color: CORAL },
  ];
  const cols = 2, rows = 2;
  const cellW = w / cols, cellH = h / rows;
  const padL = 10, padR = 10, padT = 24, padB = 20;
  defs.forEach((def, di) => {
    const x0 = (di % cols) * cellW + padL;
    const y0 = Math.floor(di / cols) * cellH + padT;
    const pw = cellW - padL - padR;
    const ph = cellH - padT - padB;
    const b = bounds[def.key];
    const values = [];
    let sum = 0;
    for (let i = 0; i < count; i += 1) { const v = orgs[i * SNAPSHOT_STRIDE + def.idx]; values.push(v); sum += v; }
    const mean = sum / count;
    const bins = 14;
    const counts = histogram(values, b.min, b.max, bins);
    const maxCount = Math.max(1, ...counts);
    ctx.fillStyle = INK;
    ctx.font = '600 12px "IBM Plex Sans", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(def.label, x0, y0 - 8);
    ctx.fillStyle = MUTED;
    ctx.font = '10px "Space Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`mean ${mean.toFixed(2)} ${def.unit}`, x0 + pw, y0 - 8);
    ctx.strokeStyle = RULE;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0, y0 + ph); ctx.lineTo(x0 + pw, y0 + ph); ctx.stroke();
    const bw = pw / bins;
    for (let i = 0; i < bins; i += 1) {
      const bh = (counts[i] / maxCount) * ph;
      ctx.fillStyle = def.color;
      ctx.globalAlpha = 0.76;
      ctx.fillRect(x0 + i * bw + 1, y0 + ph - bh, Math.max(1, bw - 2), bh);
    }
    ctx.globalAlpha = 1;
    const mx = x0 + ((mean - b.min) / (b.max - b.min || 1)) * pw;
    ctx.strokeStyle = INK;
    ctx.setLineDash([3, 2]);
    ctx.beginPath(); ctx.moveTo(mx, y0); ctx.lineTo(mx, y0 + ph); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = MUTED;
    ctx.font = '9px "Space Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(String(b.min), x0, y0 + ph + 13);
    ctx.textAlign = 'right';
    ctx.fillText(String(b.max), x0 + pw, y0 + ph + 13);
    ctx.textAlign = 'center';
    ctx.fillText(`n=${count}`, x0 + pw / 2, y0 + ph + 13);
  });
}

export { downsampleSeries };
