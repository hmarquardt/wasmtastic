/**
 * Pure telemetry helpers: snapshot summaries, time-series rows, event detection,
 * CSV export and comparison summaries. Shared by workers, app and tests.
 */
import { SNAPSHOT_STRIDE } from './model.js';

export const LINEAGE_PALETTE = [
  '#2fe0c2', '#a78bfa', '#f4b860', '#ff7a6b', '#7dd3fc',
  '#f0abfc', '#bef264', '#fda4af', '#5eead4', '#c4b5fd',
  '#fde68a', '#86efac',
];

export function lineageIndex(id) {
  const n = Number(id) || 0;
  return Math.abs(Math.imul((n >>> 0) || 1, 2654435761)) % LINEAGE_PALETTE.length;
}

export function lineageColor(id) {
  return LINEAGE_PALETTE[lineageIndex(id)];
}

export function lineageSwatchClass(id) {
  return `em-lin-${lineageIndex(id)}`;
}

export function summarizeOrgs(orgs, count) {
  if (!count) {
    return {
      meanSpeed: 0, meanSense: 0, meanMetabolism: 0, meanReproduction: 0, meanGeneration: 0,
      lineageCount: 0, lineages: [], maxGeneration: 0, meanEnergy: 0,
    };
  }
  let sSpeed = 0, sSense = 0, sMetab = 0, sRepro = 0, sGen = 0, sEnergy = 0, maxGen = 0;
  const lin = new Map();
  for (let i = 0; i < count; i += 1) {
    const o = i * SNAPSHOT_STRIDE;
    sSpeed += orgs[o + 3];
    sSense += orgs[o + 4];
    sMetab += orgs[o + 5];
    sRepro += orgs[o + 6];
    const id = orgs[o + 8];
    lin.set(id, (lin.get(id) || 0) + 1);
    const gen = orgs[o + 9];
    if (gen > maxGen) maxGen = gen;
    sGen += gen;
    sEnergy += orgs[o + 2];
  }
  const lineages = Array.from(lin.entries())
    .map(([id, c]) => ({ id, count: c, share: c / count, color: lineageColor(id) }))
    .sort((a, b) => b.count - a.count || a.id - b.id);
  return {
    meanSpeed: sSpeed / count,
    meanSense: sSense / count,
    meanMetabolism: sMetab / count,
    meanReproduction: sRepro / count,
    meanGeneration: sGen / count,
    meanEnergy: sEnergy / count,
    maxGeneration: maxGen,
    lineageCount: lineages.length,
    lineages,
  };
}

export function makeTelemetryRow(step, meta, summary, prevRow = null) {
  const foodFraction = meta.gridDim ? meta.foodTotal / (meta.gridDim * meta.gridDim) : 0;
  let birthRatePer100 = 0;
  let deathRatePer100 = 0;
  if (prevRow && step > prevRow.step) {
    const dSteps = step - prevRow.step;
    birthRatePer100 = Math.max(0, (meta.birthsTotal - prevRow.birthsTotal) / dSteps) * 100;
    deathRatePer100 = Math.max(0, (meta.deathsTotal - prevRow.deathsTotal) / dSteps) * 100;
  }
  return {
    step,
    population: meta.population,
    birthsTotal: meta.birthsTotal,
    deathsTotal: meta.deathsTotal,
    birthRatePer100,
    deathRatePer100,
    foodTotal: meta.foodTotal,
    foodFraction,
    meanSpeed: summary.meanSpeed,
    meanSense: summary.meanSense,
    meanMetabolism: summary.meanMetabolism,
    meanReproduction: summary.meanReproduction,
    meanGeneration: summary.meanGeneration,
    lineageCount: summary.lineageCount,
    meanEnergy: summary.meanEnergy,
  };
}

export function detectEvents(series, scenario) {
  const events = [];
  if (!series || !series.length || !scenario) return events;
  for (const ev of scenario.environment?.events || []) {
    const row = series.find((r) => r.step >= ev.atStep);
    if (!row) continue;
    events.push({
      step: row.step,
      type: 'shock',
      label: ev.label || `Resource shock ×${ev.resourceMultiplier}`,
      detail: `Standing food ×${ev.resourceMultiplier}, regeneration ×${ev.regenMultiplier}`,
    });
  }
  let peak = 0;
  let lastBottleneck = -1000000;
  let extinct = false;
  for (const row of series) {
    if (row.population === 0 && !extinct) {
      extinct = true;
      events.push({
        step: row.step,
        type: 'extinction',
        label: 'Extinction',
        detail: `No living organisms remain at step ${row.step}.`,
      });
    }
    if (row.population > peak) peak = row.population;
    if (peak >= 20 && row.population > 0 && row.population <= peak * 0.55 && row.step - lastBottleneck > 80) {
      const pct = Math.round((1 - row.population / peak) * 100);
      events.push({
        step: row.step,
        type: 'bottleneck',
        label: 'Population bottleneck',
        detail: `Fell from peak ${peak} to ${row.population} (${pct}% decline).`,
      });
      lastBottleneck = row.step;
      peak = row.population;
    }
  }
  return events.sort((a, b) => a.step - b.step);
}

export function downsampleSeries(series, maxPoints = 260) {
  if (!series || series.length <= maxPoints) return series || [];
  const out = [];
  const stride = (series.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i += 1) {
    const idx = Math.min(series.length - 1, Math.round(i * stride));
    if (!out.length || out[out.length - 1] !== series[idx]) out.push(series[idx]);
  }
  return out;
}

export const CSV_COLUMNS = [
  'step', 'population', 'births_total', 'deaths_total', 'birth_rate_per_100_steps', 'death_rate_per_100_steps',
  'food_total', 'food_fraction', 'mean_speed', 'mean_sense', 'mean_metabolism', 'mean_reproduction',
  'mean_generation', 'lineage_count', 'mean_energy',
];

export function formatTelemetryCsv(series) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of series || []) {
    lines.push([
      Math.round(r.step), Math.round(r.population), Math.round(r.birthsTotal), Math.round(r.deathsTotal),
      r.birthRatePer100.toFixed(3), r.deathRatePer100.toFixed(3),
      r.foodTotal.toFixed(3), r.foodFraction.toFixed(5),
      r.meanSpeed.toFixed(5), r.meanSense.toFixed(4), r.meanMetabolism.toFixed(5),
      r.meanReproduction.toFixed(5), r.meanGeneration.toFixed(4), Math.round(r.lineageCount), r.meanEnergy.toFixed(4),
    ].join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export function buildRunSummary(scenario, series, meta, summary) {
  const last = series && series.length ? series[series.length - 1] : null;
  return {
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    seed: scenario.seed,
    engineVersion: scenario.engineVersion,
    step: last ? last.step : meta?.step ?? 0,
    population: last ? last.population : meta?.population ?? 0,
    birthsTotal: last ? last.birthsTotal : meta?.birthsTotal ?? 0,
    deathsTotal: last ? last.deathsTotal : meta?.deathsTotal ?? 0,
    foodFraction: last ? last.foodFraction : 0,
    meanSpeed: last ? last.meanSpeed : 0,
    meanSense: last ? last.meanSense : 0,
    meanMetabolism: last ? last.meanMetabolism : 0,
    meanReproduction: last ? last.meanReproduction : 0,
    meanGeneration: last ? last.meanGeneration : 0,
    lineageCount: last ? last.lineageCount : 0,
    peakPopulation: series && series.length ? Math.max(...series.map((r) => r.population)) : 0,
    events: detectEvents(series || [], scenario),
    summary: summary || null,
  };
}
