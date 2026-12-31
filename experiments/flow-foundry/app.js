import '/assets/lib/shell-bar.js';
import { defineWtAiConfig, formatMicrosUsd } from '/assets/lib/ai-runtime/index.js';
import {
  createCandidateReview,
  downloadTextFile,
  exportJsonFile,
  parseJsonText,
  setupOnboarding,
  waitForCondition,
  readFileText,
} from '/assets/lib/workbench-kit/index.js';
import {
  CAPABILITIES,
  CAPABILITY_MAP,
  CATEGORY_META,
  PORT_TYPES,
  getCapability,
  listCapabilities,
  validateParams,
  defaultParams,
} from './src/contracts.js';
import {
  WORKFLOW_SCHEMA,
  WORKFLOW_TEMPLATES,
  SETTINGS_DEFAULTS,
  createApWorkflow,
  createScanWorkflow,
  createNode,
  cloneWorkflow,
  exportWorkflow,
  validateWorkflow,
  canConnect,
  getInputNodes,
  topologicalOrder,
} from './src/workflow.js';
import { executeWorkflowGraph, FlowRunError } from './src/engine.js';
import { FLOW_CAPABILITY_RUNNERS } from './src/runtime.js';
import {
  buildAiWorkflowSystemPrompt,
  buildAiWorkflowResponseSchema,
  validateAiWorkflowCandidate,
  slugifyWorkflowName,
} from './src/ai.js';

defineWtAiConfig();

const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
};
const fmtMs = (n) => (n == null || !Number.isFinite(n) ? '—' : n < 10 ? `${n.toFixed(2)} ms` : `${Math.round(n)} ms`);
const shortHash = (h) => (typeof h === 'string' ? h.replace(/^sha256-/, '').slice(0, 16) : '—');
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DEMO_BASE = '/experiments/flow-foundry/demo/';
const STAGE_W = 1380;
const STAGE_H = 700;
const NODE_W = 168;
const MAX_INPUT_FILES = 12;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXTS = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const FIXTURE_META = {
  'ap-2026-q2': { label: 'Synthetic AP packet — Spring/Q2 2026 (5 PDFs: 3 invoices + 2 POs)' },
  'scan-invoice': { label: 'Synthetic scanned invoice (PNG for Pixel Foundry → Paper Signal OCR)' },
  'fresh-2026-q3': { label: 'Synthetic fresh replay packet — Q3 2026 (2 PDFs: 1 invoice + 1 PO)' },
};
const CATEGORY_NAMES = { input: 'Input', extract: 'Extract', review: 'Review', normalize: 'Normalize', reconcile: 'Reconcile', analysis: 'Analysis', image: 'Image', export: 'Export', logic: 'Logic' };

const state = {
  templateId: 'ap-reconciliation',
  workflow: createApWorkflow(),
  selectedNodeId: null,
  selectedEdgeId: null,
  pendingConnect: null,
  connectDrag: null,
  connectMouse: null,
  drag: null,
  inputs: {}, // nodeId -> { fixtureId, label, files: [{id,name,mime,format,bytes}] }
  fixtures: {}, // fixtureId -> { groundTruth, files }
  groundTruth: null,
  spatialGroundTruth: null,
  groundTruthFixtureId: null,
  validation: null,
  invalidNodeIds: new Set(),
  run: {
    status: 'idle',
    nodeStates: {},
    receipt: null,
    result: null,
    abortController: null,
    pendingApproval: null,
    error: null,
  },
  activeBundle: null,
  lastGroundTruthCheck: null,
  aiMeta: null,
  aiReview: null,
};

function validateAiCandidateForReview(raw, model) {
  const res = validateAiWorkflowCandidate(raw, { model });
  return res.ok ? { ok: true, value: res.workflow, errors: [] } : { ok: false, errors: res.errors };
}
state.aiReview = createCandidateReview({ validate: (raw) => validateAiCandidateForReview(raw, state.aiMeta?.model || null) });

function setStatus(el, text, kind = '') {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', kind === 'error');
  el.classList.toggle('is-ok', kind === 'ok');
  el.classList.toggle('is-warn', kind === 'warn');
}
function setCanvasStatus(text, kind = '') {
  setStatus($('ff-canvas-status'), text, kind);
}
function setEngineStatus(text, kind = '') {
  setStatus($('ff-engine-status'), text, kind);
}

function inputNodeIds() {
  return getInputNodes(state.workflow).map((n) => n.id);
}

function findNode(id) {
  return state.workflow.nodes.find((n) => n.id === id) || null;
}

function currentBinding() {
  const select = $('ff-input-node');
  const id = select && select.value ? select.value : inputNodeIds()[0] || null;
  return id ? { nodeId: id, binding: state.inputs[id] || null } : { nodeId: null, binding: null };
}

function resetRunState() {
  if (state.run.abortController) {
    try { state.run.abortController.abort(); } catch { /* ignore */ }
  }
  if (state.run.pendingApproval) {
    try { state.run.pendingApproval.resolve({ approved: false }); } catch { /* ignore */ }
  }
  state.run = { status: 'idle', nodeStates: {}, receipt: null, result: null, abortController: null, pendingApproval: null, error: null };
  state.activeBundle = null;
  state.lastGroundTruthCheck = null;
  $('ff-approval-panel').hidden = true;
}

/* ---------------- Fixtures & input bindings ---------------- */

async function loadFixture(fixtureId) {
  if (state.fixtures[fixtureId]) return state.fixtures[fixtureId];
  const meta = FIXTURE_META[fixtureId];
  if (!meta) throw new Error(`Unknown synthetic fixture "${fixtureId}".`);
  const gtRes = await fetch(`${DEMO_BASE}${fixtureId}/ground_truth.json`, { credentials: 'same-origin' });
  if (!gtRes.ok) throw new Error(`Could not load synthetic ground truth ${fixtureId} (HTTP ${gtRes.status}).`);
  const groundTruth = await gtRes.json();
  const files = [];
  let index = 0;
  for (const doc of groundTruth.documents || []) {
    index += 1;
    const res = await fetch(`${DEMO_BASE}${fixtureId}/${encodeURIComponent(doc.name)}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`Could not load synthetic fixture file ${doc.name} (HTTP ${res.status}).`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    files.push({ id: `fix-${fixtureId}-${index}`, name: doc.name, mime: doc.mime, format: doc.format, bytes });
  }
  const loaded = { fixtureId, groundTruth, files };
  state.fixtures[fixtureId] = loaded;
  return loaded;
}

async function bindFixture(nodeId, fixtureId, { silent = false } = {}) {
  const targetNodeId = nodeId || inputNodeIds()[0];
  if (!targetNodeId) {
    if (!silent) setStatus($('ff-input-status'), 'Workflow has no documents-input node to bind.', 'error');
    return false;
  }
  if (!inputNodeIds().includes(targetNodeId)) {
    if (!silent) setStatus($('ff-input-status'), `Node "${targetNodeId}" is not a documents-input node.`, 'error');
    return false;
  }
  try {
    const fixture = await loadFixture(fixtureId);
    state.inputs[targetNodeId] = {
      fixtureId,
      label: FIXTURE_META[fixtureId].label,
      files: fixture.files.map((f) => ({ ...f, bytes: f.bytes })),
      loadedAt: new Date().toISOString(),
    };
    const gtNodeId = inputNodeIds()[0];
    if (targetNodeId === gtNodeId) {
      state.groundTruth = fixture.groundTruth;
      state.groundTruthFixtureId = fixtureId;
    }
    if (!silent) {
      setStatus($('ff-input-status'), `Bound ${FIXTURE_META[fixtureId].label} to ${targetNodeId} (${fixture.files.length} file(s), ${fmtBytes(fixture.files.reduce((a, f) => a + f.bytes.byteLength, 0))}). Synthetic fixture files are same-origin demo assets.`, 'ok');
    }
    renderInputPanel();
    renderWorkflowPreview();
    if (state.run.status === 'idle') renderGroundTruthCheck(null);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!silent) setStatus($('ff-input-status'), `Fixture load failed: ${msg}`, 'error');
    return false;
  }
}

async function handleFileUpload(event) {
  const input = event.target;
  const files = Array.from(input.files || []);
  input.value = '';
  const { nodeId } = currentBinding();
  if (!nodeId) {
    setStatus($('ff-input-status'), 'Add a Documents Input node before binding local files.', 'error');
    return;
  }
  if (!files.length) return;
  if (files.length > MAX_INPUT_FILES) {
    setStatus($('ff-input-status'), `Rejected: ${files.length} files selected; the input limit is ${MAX_INPUT_FILES}.`, 'error');
    return;
  }
  const docs = [];
  for (const file of files) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!ALLOWED_EXTS[ext]) {
      setStatus($('ff-input-status'), `Rejected ${file.name}: unsupported type. Use PDF, PNG, JPEG or WebP.`, 'error');
      return;
    }
    if (file.size === 0) {
      setStatus($('ff-input-status'), `Rejected ${file.name}: file is empty.`, 'error');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setStatus($('ff-input-status'), `Rejected ${file.name}: ${fmtBytes(file.size)} exceeds the 20 MiB per-file limit.`, 'error');
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    docs.push({ id: `usr-${Date.now().toString(36)}-${docs.length + 1}`, name: file.name.slice(0, 120), mime: ALLOWED_EXTS[ext], format: ext === 'jpeg' ? 'jpg' : ext, bytes });
  }
  state.inputs[nodeId] = { fixtureId: null, label: `${docs.length} local user file(s)`, files: docs, loadedAt: new Date().toISOString() };
  if (nodeId === inputNodeIds()[0]) {
    state.groundTruth = null;
    state.groundTruthFixtureId = null;
  }
  const total = docs.reduce((a, f) => a + f.bytes.byteLength, 0);
  setStatus($('ff-input-status'), `Bound ${docs.length} local file(s) (${fmtBytes(total)}) to ${nodeId}. Files stay in this browser tab; no filenames or bytes enter portable workflow exports.`, 'ok');
  renderInputPanel();
  renderWorkflowPreview();
  renderGroundTruthCheck(null);
}

function renderInputPanel() {
  const select = $('ff-input-node');
  const nodes = inputNodeIds();
  const previous = select.value;
  select.innerHTML = nodes.length
    ? nodes.map((id) => {
        const node = findNode(id);
        const binding = state.inputs[id];
        return `<option value="${esc(id)}">${esc(id)}${node?.label ? ` — ${esc(node.label)}` : ''}${binding ? ` (${binding.files.length} file${binding.files.length === 1 ? '' : 's'})` : ' (unbound)'}</option>`;
      }).join('')
    : '<option value="">No documents-input node</option>';
  if (nodes.includes(previous)) select.value = previous;
  select.disabled = nodes.length === 0;
  const { binding } = currentBinding();
  if (!binding || !binding.files.length) {
    if (state.workflow?.id === 'spatial-coverage-audit') {
      $('ff-input-summary').textContent = 'Spatial template: the Spatial Packet Input node loads the bundled synthetic service-territory fixture at run time (no local file binding needed).';
    } else {
      $('ff-input-summary').textContent = nodes.length ? 'This input node has no files bound. Load a synthetic fixture or choose local files before running.' : 'Add a Documents Input capability to bind documents.';
    }
    $('ff-input-files').innerHTML = '';
  } else {
    const total = binding.files.reduce((a, f) => a + f.bytes.byteLength, 0);
    $('ff-input-summary').textContent = `${binding.label} · ${binding.files.length} file(s) · ${fmtBytes(total)}${binding.fixtureId ? ' · synthetic fixture (same-origin demo asset)' : ' · local files (tab only)'}`;
    $('ff-input-files').innerHTML = binding.files.map((f) => `<span class="ff-file-chip">${esc(f.name)} <span>${fmtBytes(f.bytes.byteLength)}</span></span>`).join('');
  }
  const noNode = nodes.length === 0;
  for (const id of ['btn-load-ap', 'btn-load-fresh', 'btn-load-scan', 'ff-file-upload']) {
    const el = $(id);
    if (el) el.disabled = noNode;
  }
  renderRunPanel();
}

/* ---------------- Palette, graph, ports & edges ---------------- */

function renderPalette() {
  const wrap = $('ff-palette');
  wrap.innerHTML = listCapabilities()
    .map((cap) => {
      const cat = CATEGORY_META[cap.category]?.label || cap.category;
      return `<button type="button" class="ff-palette-btn ff-cat-${esc(cap.category)}" data-add-capability="${esc(cap.id)}" aria-label="Add ${esc(cap.title)} capability (${esc(cat)})">
        <strong>${esc(cap.shortTitle)}</strong>
        <span>${esc(cap.sourceLab)} · ${esc(cat)}</span>
      </button>`;
    })
    .join('');
}

function nextNodeId(capabilityId) {
  const cap = getCapability(capabilityId);
  const base = (cap?.shortTitle || 'node').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 18) || 'node';
  let id = /^[a-z]/.test(base) ? base : `n-${base}`;
  let n = 2;
  const used = new Set(state.workflow.nodes.map((x) => x.id));
  if (!used.has(id)) return id;
  while (used.has(`${id.slice(0, 28)}-${n}`)) n += 1;
  return `${id.slice(0, 28)}-${n}`;
}

function nextNodePosition() {
  const boxes = state.workflow.nodes.map((n) => ({ x1: n.position.x - 10, y1: n.position.y - 10, x2: n.position.x + NODE_W + 10, y2: n.position.y + 168 }));
  const overlaps = (x, y) => boxes.some((b) => x < b.x2 && x + NODE_W > b.x1 && y < b.y2 && y + 152 > b.y1);
  for (let y = 14; y <= STAGE_H - 160; y += 174) {
    for (let x = 14; x <= STAGE_W - NODE_W - 10; x += 184) {
      if (!overlaps(x, y)) return { x, y };
    }
  }
  return { x: STAGE_W - NODE_W - 14, y: STAGE_H - 160 };
}

function addNode(capabilityId, { position = null, silent = false } = {}) {
  const cap = getCapability(capabilityId);
  if (!cap) {
    setStatus($('ff-status'), `Unavailable capability "${capabilityId}".`, 'error');
    return null;
  }
  if (state.workflow.nodes.length >= 24) {
    setStatus($('ff-status'), 'Node limit reached (24). Delete a node before adding more.', 'error');
    return null;
  }
  const id = nextNodeId(capabilityId);
  const node = createNode(capabilityId, { id, position: position || nextNodePosition() });
  state.workflow.nodes.push(node);
  state.selectedNodeId = id;
  state.selectedEdgeId = null;
  state.pendingConnect = null;
  state.templateId = 'custom';
  syncTemplateSelect();
  renderGraph();
  renderInspector();
  refreshValidationOnly();
  if (!silent) setStatus($('ff-status'), `Added ${cap.title} (${cap.id} v${cap.version}) at ${node.position.x},${node.position.y}. Connect typed ports before running.`, '');
  return node;
}

function computeNodeStatesForGraph() {
  const out = {};
  for (const node of state.workflow.nodes) {
    out[node.id] = state.run.nodeStates[node.id] || { status: 'idle', error: null, durationMs: null };
  }
  return out;
}

function portRowHtml(node, cap, port, direction, connected) {
  const isOut = direction === 'output';
  const attrs = `data-node-id="${esc(node.id)}" data-port-id="${esc(port.id)}" data-port-direction="${direction}" data-port-type="${esc(port.type)}"`;
  const label = `<span class="ff-port-label">${esc(port.label)}<span class="ff-port-type">${esc(port.type)}</span></span>`;
  const dot = `<button type="button" class="ff-port small ff-port-${isOut ? 'out' : 'in'}${connected ? ' is-connected' : ''}" ${attrs} aria-label="${isOut ? 'Output' : 'Input'} port ${esc(port.label)}, type ${esc(port.type)}" title="${esc(port.label)} · ${esc(port.type)}${port.description ? ` — ${esc(port.description)}` : ''}"></button>`;
  return `<div class="ff-port-row">${isOut ? `${label}${dot}` : `${dot}${label}`}</div>`;
}

function nodeStateLabel(status) {
  return ({ idle: 'idle', running: 'running', 'awaiting-approval': 'awaiting approval', succeeded: 'succeeded', failed: 'failed', blocked: 'blocked', skipped: 'skipped', cancelled: 'cancelled' })[status] || status || 'idle';
}

function renderGraph() {
  const nodesLayer = $('ff-nodes');
  const edges = state.workflow.edges || [];
  const incoming = new Map();
  const outgoing = new Map();
  for (const e of edges) {
    if (!outgoing.has(e.from.node)) outgoing.set(e.from.node, new Set());
    outgoing.get(e.from.node).add(e.from.port);
    if (!incoming.has(e.to.node)) incoming.set(e.to.node, new Set());
    incoming.get(e.to.node).add(e.to.port);
  }
  const runningStates = state.run.nodeStates || {};
  nodesLayer.innerHTML = state.workflow.nodes
    .map((node) => {
      const cap = getCapability(node.capability);
      const cat = cap?.category || 'logic';
      const st = runningStates[node.id] || null;
      const status = st?.status || 'idle';
      const statusCls = status !== 'idle' ? ` is-${status}` : '';
      const selected = state.selectedNodeId === node.id ? ' is-selected' : '';
      const invalid = state.invalidNodeIds.has(node.id) ? ' is-validation-error' : '';
      const label = node.label || cap?.shortTitle || node.capability;
      const inPorts = (cap?.inputs || []).map((p) => portRowHtml(node, cap, p, 'input', incoming.get(node.id)?.has(p.id))).join('');
      const outPorts = (cap?.outputs || []).map((p) => portRowHtml(node, cap, p, 'output', outgoing.get(node.id)?.has(p.id))).join('');
      const errorHtml = st?.error ? `<div class="ff-node-error">${esc(st.error.code || 'ERROR')}: ${esc(st.error.message || '')}</div>` : '';
      return `<div class="ff-node ff-cat-${esc(cat)}${statusCls}${selected}${invalid}" data-node-id="${esc(node.id)}" tabindex="0" role="group" aria-label="Node ${esc(label)} (${esc(node.id)}), capability ${esc(cap?.title || node.capability)}, status ${esc(status)}">
        <div class="ff-node-head" data-drag-node="${esc(node.id)}" title="Drag to move · click to inspect">
          <span class="ff-node-title">${esc(label)}</span>
          <span class="ff-node-cap">${esc(cap?.shortTitle || node.capability)} · v${esc(cap?.version || '?')} · ${esc(node.id)}</span>
        </div>
        <div class="ff-port-grid">
          <div class="ff-ports ff-ports-in">${inPorts || '<span class="ff-port-empty mono">no input</span>'}</div>
          <div class="ff-ports ff-ports-out">${outPorts || '<span class="ff-port-empty mono">no output</span>'}</div>
        </div>
        <div class="ff-node-foot"><span class="ff-node-state">${esc(nodeStateLabel(status))}</span><span class="ff-node-time">${st?.durationMs != null ? esc(fmtMs(st.durationMs)) : ''}</span></div>
        ${errorHtml}
      </div>`;
    })
    .join('');
  for (const node of state.workflow.nodes) {
    const el = nodesLayer.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`);
    if (el) {
      el.style.left = `${node.position.x}px`;
      el.style.top = `${node.position.y}px`;
    }
  }
  $('stamp-nodes').textContent = `${state.workflow.nodes.length} nodes / ${edges.length} edges`;
  $('ff-workflow-meta').textContent = `${state.workflow.id} · v${state.workflow.version} · ${state.workflow.nodes.length} nodes · ${state.workflow.edges.length} edges · max ${state.workflow.settings.maxDurationMs} ms active`;
  requestAnimationFrame(() => drawEdges());
}

function svgEl(name, attrs = {}) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function portCenter(nodeId, portId, direction) {
  const stage = $('ff-stage');
  const port = $('ff-nodes').querySelector(
    `[data-node-id="${CSS.escape(nodeId)}"][data-port-id="${CSS.escape(portId)}"][data-port-direction="${direction}"]`,
  );
  if (!stage || !port) return null;
  const sr = stage.getBoundingClientRect();
  const pr = port.getBoundingClientRect();
  if (pr.width === 0 && pr.height === 0) return null;
  return { x: pr.left + pr.width / 2 - sr.left, y: pr.top + pr.height / 2 - sr.top };
}

function updatePortHighlights() {
  const nodes = $('ff-nodes');
  if (!nodes) return;
  nodes.querySelectorAll('.ff-port').forEach((p) => p.classList.remove('is-pending', 'is-compatible'));
  const from = state.connectDrag?.from || state.pendingConnect;
  if (from) {
    const out = nodes.querySelector(`.ff-port-out[data-node-id="${CSS.escape(from.node)}"][data-port-id="${CSS.escape(from.port)}"]`);
    if (out) out.classList.add('is-pending');
    const srcNode = findNode(from.node);
    const srcCap = srcNode ? getCapability(srcNode.capability) : null;
    const srcPort = srcCap?.outputs.find((p) => p.id === from.port);
    if (srcPort) {
      nodes.querySelectorAll(`.ff-port-in[data-port-type="${CSS.escape(srcPort.type)}"]`).forEach((p) => p.classList.add('is-compatible'));
    }
  }
}

function drawEdges() {
  const svg = $('ff-edges-svg');
  if (!svg) return;
  svg.innerHTML = '';
  const defs = svgEl('defs');
  const marker = svgEl('marker', { id: 'ff-arrow', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
  marker.appendChild(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#c7d5df' }));
  defs.appendChild(marker);
  svg.appendChild(defs);

  const pathD = (a, b) => {
    const dx = Math.max(32, Math.abs(b.x - a.x) * 0.45);
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} C ${(a.x + dx).toFixed(1)} ${a.y.toFixed(1)}, ${(b.x - dx).toFixed(1)} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  };

  for (const edge of state.workflow.edges || []) {
    const a = portCenter(edge.from.node, edge.from.port, 'output');
    const b = portCenter(edge.to.node, edge.to.port, 'input');
    if (!a || !b) continue;
    const srcNode = findNode(edge.from.node);
    const srcCap = srcNode ? getCapability(srcNode.capability) : null;
    const cat = srcCap?.category || 'logic';
    const srcSt = state.run.nodeStates[edge.from.node]?.status || 'idle';
    const dstSt = state.run.nodeStates[edge.to.node]?.status || 'idle';
    const classes = ['ff-edge', `ff-edge-${cat}`];
    if (state.selectedEdgeId === edge.id) classes.push('ff-edge-selected');
    if (['blocked', 'skipped', 'failed', 'cancelled'].includes(dstSt) || ['failed', 'cancelled'].includes(srcSt)) classes.push('ff-edge-blocked');
    if (srcSt === 'succeeded' && ['running', 'awaiting-approval', 'succeeded'].includes(dstSt)) classes.push(dstSt === 'running' || dstSt === 'awaiting-approval' ? 'ff-edge-active' : 'ff-edge-done');
    const g = svgEl('g', { class: classes.join(' '), 'data-edge-id': edge.id });
    const d = pathD(a, b);
    const hit = svgEl('path', { class: 'ff-edge-hit', d, 'data-edge-id': edge.id });
    const line = svgEl('path', { class: 'ff-edge-line', d, 'marker-end': 'url(#ff-arrow)' });
    g.appendChild(hit);
    g.appendChild(line);
    svg.appendChild(g);
  }
  const pendingFrom = state.connectDrag?.from || state.pendingConnect;
  if (pendingFrom) {
    const a = portCenter(pendingFrom.node, pendingFrom.port, 'output');
    if (a && state.connectMouse) {
      const g = svgEl('g', { class: 'ff-edge ff-edge-pending' });
      g.appendChild(svgEl('path', { class: 'ff-edge-line', d: pathD(a, state.connectMouse), 'marker-end': 'url(#ff-arrow)' }));
      svg.appendChild(g);
    }
  }
  updatePortHighlights();
}

/* ---------------- Selection, connections, inspector ---------------- */

function selectNode(id) {
  if (!findNode(id)) return;
  state.selectedNodeId = id;
  state.selectedEdgeId = null;
  renderGraph();
  renderInspector();
  const node = findNode(id);
  const cap = getCapability(node.capability);
  setCanvasStatus(`Selected ${id} · ${cap?.title || node.capability} v${cap?.version || '?'}. Edit parameters in the inspector.`, '');
}

function selectEdge(id) {
  const edge = state.workflow.edges.find((e) => e.id === id);
  if (!edge) return;
  state.selectedEdgeId = id;
  state.selectedNodeId = null;
  renderGraph();
  renderInspector();
  setCanvasStatus(`Selected connection ${edge.from.node}.${edge.from.port} → ${edge.to.node}.${edge.to.port}. Use the connections list to remove it.`, '');
}

function attemptConnect(from, to) {
  state.pendingConnect = null;
  state.connectMouse = null;
  const check = canConnect(state.workflow, from, to, { capabilities: CAPABILITY_MAP });
  if (!check.ok) {
    const msg = `Connection rejected: ${check.errors.join(' ')}`;
    setCanvasStatus(msg, 'error');
    setStatus($('ff-status'), msg, 'error');
    state.lastConnectionError = msg;
    renderGraph();
    renderInspector();
    return false;
  }
  state.workflow.edges.push(check.edge);
  state.selectedEdgeId = check.edge.id;
  state.selectedNodeId = null;
  state.templateId = 'custom';
  syncTemplateSelect();
  const srcCap = getCapability(findNode(from.node).capability);
  const outPort = srcCap.outputs.find((p) => p.id === from.port);
  setCanvasStatus(`Connected ${from.node}.${from.port} → ${to.node}.${to.port} (${outPort?.type || 'typed'} artifact).`, 'ok');
  setStatus($('ff-status'), `Connection added: ${from.node}.${from.port} → ${to.node}.${to.port}.`, 'ok');
  renderGraph();
  renderInspector();
  refreshValidationOnly();
  return true;
}

function removeEdge(id) {
  const edge = state.workflow.edges.find((e) => e.id === id);
  if (!edge) return;
  state.workflow.edges = state.workflow.edges.filter((e) => e.id !== id);
  if (state.selectedEdgeId === id) state.selectedEdgeId = null;
  state.templateId = 'custom';
  syncTemplateSelect();
  setStatus($('ff-status'), `Removed connection ${edge.from.node}.${edge.from.port} → ${edge.to.node}.${edge.to.port}.`, '');
  renderGraph();
  renderInspector();
  refreshValidationOnly();
}

function deleteSelectedNode() {
  const id = state.selectedNodeId;
  if (!id) return;
  const node = findNode(id);
  if (!node) return;
  const removedEdges = state.workflow.edges.filter((e) => e.from.node === id || e.to.node === id).length;
  state.workflow.nodes = state.workflow.nodes.filter((n) => n.id !== id);
  state.workflow.edges = state.workflow.edges.filter((e) => e.from.node !== id && e.to.node !== id);
  delete state.inputs[id];
  state.selectedNodeId = null;
  state.selectedEdgeId = null;
  state.templateId = 'custom';
  syncTemplateSelect();
  setStatus($('ff-status'), `Deleted node "${id}" and ${removedEdges} connected edge(s).`, '');
  renderAll();
}

function paramFieldHtml(spec, value, node) {
  const id = `ff-param-${spec.key}`;
  const label = `${spec.label} <span class="mono">(${spec.key})</span>`;
  const help = spec.description ? `<span class="ff-param-help">${esc(spec.description)}</span>` : '';
  if (spec.type === 'boolean') {
    return `<label class="ff-param-check" for="${id}"><input type="checkbox" id="${id}" data-param-key="${esc(spec.key)}" ${value ? 'checked' : ''} /> ${esc(spec.label)} <span class="mono">(${esc(spec.key)})</span></label>`;
  }
  if (spec.type === 'enum') {
    const opts = spec.options.map((o) => `<option value="${esc(String(o))}" ${String(value) === String(o) ? 'selected' : ''}>${esc(String(o))}</option>`).join('');
    return `<label class="ff-param-field" for="${id}">${label}<select id="${id}" data-param-key="${esc(spec.key)}">${opts}</select>${help}</label>`;
  }
  if (spec.type === 'string' && (spec.multiline || spec.key === 'sql')) {
    return `<label class="ff-param-field ff-param-wide" for="${id}">${label}<textarea id="${id}" data-param-key="${esc(spec.key)}" rows="4" maxlength="${spec.maxLength || 2000}" spellcheck="false">${esc(value ?? '')}</textarea>${help}</label>`;
  }
  if (spec.type === 'json') {
    return `<label class="ff-param-field ff-param-wide" for="${id}">${label}<textarea id="${id}" data-param-key="${esc(spec.key)}" rows="3" spellcheck="false">${esc(JSON.stringify(value ?? {}, null, 2))}</textarea>${help}</label>`;
  }
  if (spec.type === 'number' || spec.type === 'integer') {
    return `<label class="ff-param-field" for="${id}">${label}<input type="number" id="${id}" data-param-key="${esc(spec.key)}" value="${esc(value)}" ${spec.min !== undefined ? `min="${spec.min}"` : ''} ${spec.max !== undefined ? `max="${spec.max}"` : ''} step="${spec.type === 'integer' ? '1' : esc(spec.step ?? 1)}" />${help}</label>`;
  }
  return `<label class="ff-param-field${spec.maxLength > 80 ? ' ff-param-wide' : ''}" for="${id}">${label}<input type="text" id="${id}" data-param-key="${esc(spec.key)}" value="${esc(value ?? '')}" maxlength="${spec.maxLength || 240}" autocomplete="off" />${help}</label>`;
}

function renderInspector() {
  const wrap = $('ff-inspector');
  const badge = $('ff-inspector-badge');
  const node = state.selectedNodeId ? findNode(state.selectedNodeId) : null;
  const edges = state.workflow.edges || [];
  if (!node) {
    badge.textContent = 'no selection';
    badge.className = 'ff-badge mono';
    wrap.innerHTML = '<div class="ff-inspector-empty">Select a node to edit capability parameters and inspect runtime bounds. Connections are listed below.</div>';
  } else {
    const cap = getCapability(node.capability);
    badge.textContent = `${cap.category} · v${cap.version}`;
    badge.className = `ff-badge mono ff-badge-${esc(cap.category)}`;
    if (!cap) {
      wrap.innerHTML = `<div class="ff-inspector-head"><h4>${esc(node.id)}</h4><p class="ff-param-errors">Capability unavailable: ${esc(node.capability)}</p></div>`;
    } else {
      const inputs = cap.inputs.map((p) => `${p.id}: ${p.type}${p.required ? '' : ' (optional)'}`).join(' · ') || 'none';
      const outputs = cap.outputs.map((p) => `${p.id}: ${p.type}`).join(' · ');
      const paramsHtml = cap.params.length
        ? `<div class="ff-param-grid">${cap.params.map((sp) => paramFieldHtml(sp, node.params[sp.key], node)).join('')}</div>`
        : '<p class="ff-card-note">This capability has no configurable parameters.</p>';
      wrap.innerHTML = `<div class="ff-inspector-head">
          <h4>${esc(node.label || cap.title)}</h4>
          <div class="ff-inspector-meta mono">
            <span class="ff-badge mono ff-cat-${esc(cap.category)}">${esc(cap.category)}</span>
            <span>${esc(cap.id)}</span><span>node ${esc(node.id)}</span><span>${esc(cap.sourceLab)}</span>
            ${cap.runtime.requiresHuman ? '<span class="ff-badge ff-badge-review">human checkpoint</span>' : ''}
          </div>
        </div>
        <p class="ff-inspector-desc">${esc(cap.description)}</p>
        <p class="ff-limits-line mono">Runtime ${esc(cap.runtime.kind)} · deterministic ${cap.runtime.deterministic ? 'yes' : 'no'} · max ${cap.limits.maxDurationMs} ms · max input ${fmtBytes(cap.limits.maxInputBytes)} · max output ${fmtBytes(cap.limits.maxOutputBytes)}<br />Inputs: ${esc(inputs)}<br />Outputs: ${esc(outputs)}<br />Integrity sha256-${esc(cap.integrity.digest.replace(/^sha256-/, '').slice(0, 32))}… · ${cap.integrity.artifactCount} artifacts · workflow data egress false</p>
        ${paramsHtml}
        <p class="ff-param-errors" id="ff-param-errors" aria-live="polite"></p>
        <div class="ff-toolbar-actions"><button type="button" class="ff-btn ff-btn-danger ff-btn-small" id="btn-delete-node" data-delete-node="${esc(node.id)}">Delete node</button></div>`;
    }
  }
  $('ff-connections-count').textContent = `(${edges.length})`;
  const connEl = $('ff-connections');
  if (!edges.length) {
    connEl.innerHTML = '<p class="ff-card-note">No connections yet. Start at an output port and click/drag to a compatible input port.</p>';
  } else {
    connEl.innerHTML = edges
      .map((e) => {
        const srcNode = findNode(e.from.node);
        const srcCap = srcNode ? getCapability(srcNode.capability) : null;
        const outPort = srcCap?.outputs.find((p) => p.id === e.from.port);
        const dstNode = findNode(e.to.node);
        const dstCap = dstNode ? getCapability(dstNode.capability) : null;
        const inPort = dstCap?.inputs.find((p) => p.id === e.to.port);
        return `<div class="ff-connection${state.selectedEdgeId === e.id ? ' is-selected' : ''}" data-connection-id="${esc(e.id)}">
          <span><code>${esc(e.from.node)}.${esc(e.from.port)}</code> → <code>${esc(e.to.node)}.${esc(e.to.port)}</code> · ${esc(outPort?.type || inPort?.type || '?')} · <span class="mono">${esc(e.id)}</span></span>
          <button type="button" class="ff-btn ff-btn-small ff-btn-quiet" data-remove-edge="${esc(e.id)}">Remove connection</button>
        </div>`;
      })
      .join('');
  }
  const pe = node && getCapability(node.capability) ? validateParams(getCapability(node.capability), node.params) : null;
  const peEl = $('ff-param-errors');
  if (peEl && pe && !pe.ok) peEl.textContent = pe.errors.join(' ');
}

function handleParamChange(el) {
  const node = state.selectedNodeId ? findNode(state.selectedNodeId) : null;
  if (!node) return;
  const cap = getCapability(node.capability);
  const key = el.dataset.paramKey;
  const spec = cap?.params.find((p) => p.key === key);
  if (!cap || !spec) return;
  let value;
  try {
    if (spec.type === 'boolean') value = Boolean(el.checked);
    else if (spec.type === 'number' || spec.type === 'integer') {
      if (el.value === '' || el.value === null) value = null;
      else value = Number(el.value);
      if (!Number.isFinite(value)) value = null;
    } else if (spec.type === 'enum') {
      const match = spec.options.find((o) => String(o) === el.value);
      value = match !== undefined ? match : el.value;
    } else if (spec.type === 'json') {
      try {
        value = JSON.parse(el.value);
      } catch {
        value = el.value;
      }
    } else value = el.value;
  } catch {
    value = el.value;
  }
  node.params[key] = value;
  state.templateId = 'custom';
  syncTemplateSelect();
  const pv = validateParams(cap, node.params);
  const errEl = $('ff-param-errors');
  if (errEl) errEl.textContent = pv.ok ? '' : pv.errors.join(' ');
  refreshValidationOnly();
}

/* ---------------- Validation & workflow preview ---------------- */

function syncTemplateSelect() {
  const select = $('ff-template');
  if (state.templateId === 'custom') {
    if (!select.querySelector('option[value="custom"]')) {
      const opt = document.createElement('option');
      opt.value = 'custom';
      opt.textContent = 'Custom workflow (edited / imported / AI-assisted)';
      select.appendChild(opt);
    }
    select.value = 'custom';
  } else if (WORKFLOW_TEMPLATES.some((t) => t.id === state.templateId)) {
    select.value = state.templateId;
  }
}

function sampleFixturesForExport() {
  const out = {};
  for (const node of getInputNodes(state.workflow)) {
    const b = state.inputs[node.id];
    if (b?.fixtureId && FIXTURE_META[b.fixtureId]) out[node.id] = b.fixtureId;
  }
  return Object.keys(out).length ? out : null;
}

function renderWorkflowPreview() {
  const pre = $('ff-workflow-json');
  if (!pre) return;
  try {
    const ex = exportWorkflow(state.workflow, { sampleFixtures: sampleFixturesForExport() });
    pre.textContent = JSON.stringify(ex, null, 2);
    $('ff-portable-meta').textContent = `${WORKFLOW_SCHEMA} · ${ex.capabilities.length} capability refs · ${ex.requiredInputs.length} required input(s)`;
  } catch (err) {
    pre.textContent = `Preview unavailable: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function computeValidation() {
  const res = validateWorkflow(state.workflow, { capabilities: CAPABILITY_MAP, mode: 'full' });
  state.validation = res;
  const invalid = new Set();
  for (const err of res.errors) {
    for (const node of state.workflow.nodes) {
      if (err.includes(node.id) || err.includes(`"${node.id}"`)) invalid.add(node.id);
    }
  }
  state.invalidNodeIds = invalid;
  return res;
}

function updateValidationDom() {
  const res = state.validation || computeValidation();
  const badge = $('ff-validation-badge');
  if (res.ok) {
    badge.textContent = `valid · ${state.workflow.nodes.length} nodes · ${state.workflow.edges.length} edges`;
    badge.className = 'ff-badge mono is-ok';
  } else {
    badge.textContent = `${res.errors.length} validation issue${res.errors.length === 1 ? '' : 's'}`;
    badge.className = 'ff-badge mono is-error';
  }
  const list = $('ff-validation-list');
  list.innerHTML = res.ok
    ? '<div class="ff-ok-line">Graph valid: capabilities available, parameters valid, ports type-compatible, acyclic, required inputs connected, node/edge limits respected.</div>'
    : `${res.errors.slice(0, 10).map((e) => `<div>• ${esc(e)}</div>`).join('')}${res.errors.length > 10 ? `<div>… and ${res.errors.length - 10} more</div>` : ''}`;
  document.querySelectorAll('#ff-nodes .ff-node').forEach((el) => el.classList.toggle('is-validation-error', state.invalidNodeIds.has(el.dataset.nodeId)));
  if (state.selectedNodeId) {
    const node = findNode(state.selectedNodeId);
    const cap = node ? getCapability(node.capability) : null;
    const pe = node && cap ? validateParams(cap, node.params) : null;
    const peEl = $('ff-param-errors');
    if (peEl && pe && !pe.ok) peEl.textContent = pe.errors.join(' ');
  }
  renderWorkflowPreview();
  renderRunPanel();
}

function refreshValidationOnly() {
  computeValidation();
  updateValidationDom();
}

function validateAndAnnounce() {
  const res = computeValidation();
  updateValidationDom();
  if (res.ok) {
    setStatus($('ff-status'), `Workflow valid: ${state.workflow.nodes.length} nodes, ${state.workflow.edges.length} edges, ${new Set(state.workflow.nodes.map((n) => n.capability)).size} capability contract(s), acyclic, parameters valid.`, 'ok');
  } else {
    setStatus($('ff-status'), `Workflow validation failed (${res.errors.length} issue(s)): ${res.errors.slice(0, 4).join(' ')}${res.errors.length > 4 ? ' …' : ''}`, 'error');
  }
  return res.ok;
}

/* ---------------- Templates, import & export ---------------- */

async function loadTemplate(id) {
  const template = WORKFLOW_TEMPLATES.find((t) => t.id === id) || WORKFLOW_TEMPLATES[0];
  resetRunState();
  state.workflow = template.create();
  state.templateId = template.id;
  state.selectedNodeId = null;
  state.selectedEdgeId = null;
  state.pendingConnect = null;
  state.inputs = {};
  state.groundTruth = null;
  state.spatialGroundTruth = null;
  state.groundTruthFixtureId = null;
  syncTemplateSelect();
  $('ff-workflow-name').value = state.workflow.name;
  const inputNode = inputNodeIds()[0];
  const isSpatialTemplate = template.id === 'spatial-coverage-audit';
  if (isSpatialTemplate) {
    try {
      const gtRes = await fetch('/experiments/terrascope/demo/service-territory/ground_truth.json', { credentials: 'same-origin' });
      if (gtRes.ok) state.spatialGroundTruth = await gtRes.json();
    } catch { state.spatialGroundTruth = null; }
  } else if (inputNode && template.fixtureId) {
    await bindFixture(inputNode, template.fixtureId, { silent: true });
  }
  renderAll();
  if (isSpatialTemplate) {
    setStatus($('ff-status'), `Loaded template “${template.title}”. Spatial input node “spatial-input” loads ${template.fixtureLabel} at run time (same-origin synthetic fixture).`, 'ok');
    setStatus($('ff-input-status'), `No local document binding needed: ${template.fixtureLabel} loads as a typed spatial dataset when Run workflow executes. TerraScope classification + Local Audit SQL run locally.`, 'ok');
  } else {
    setStatus($('ff-status'), `Loaded template “${template.title}”. Input node ${inputNode || '—'} bound to ${template.fixtureLabel}.`, 'ok');
    setInputStatusOK(template);
  }
}
function setInputStatusOK(template) {
  setStatus($('ff-input-status'), `Bound ${template.fixtureLabel} (synthetic same-origin fixture). Replace with local files for a fresh-input replay; no AI inference is needed.`, 'ok');
}

function doExportWorkflow() {
  const res = computeValidation();
  updateValidationDom();
  if (!res.ok) {
    setStatus($('ff-status'), `Cannot export invalid workflow: ${res.errors.slice(0, 4).join(' ')}`, 'error');
    return;
  }
  const ex = exportWorkflow(state.workflow, { sampleFixtures: sampleFixturesForExport() });
  exportJsonFile(ex, `${state.workflow.id}.flow.json`);
  setStatus($('ff-status'), `Exported portable workflow “${state.workflow.name}” (${ex.capabilities.length} capability refs, ${ex.requiredInputs.length} required input descriptor(s); no documents, filenames or extracted values embedded).`, 'ok');
  setStatus($('ff-portable-status'), 'Portable workflow JSON exported. Capability versions/integrity digests, parameters, connections and required inputs are included; document content is excluded by default.', 'ok');
}

async function handleImportWorkflow(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  try {
    const text = await readFileText(file);
    const raw = parseJsonText(text);
    const validated = validateWorkflow(raw, { capabilities: CAPABILITY_MAP, mode: 'full' });
    if (!validated.ok) {
      setStatus($('ff-portable-status'), `Import rejected: ${validated.errors.slice(0, 6).join(' ')}${validated.errors.length > 6 ? ' …' : ''}`, 'error');
      setStatus($('ff-status'), 'Workflow import rejected; current graph is unchanged.', 'error');
      return;
    }
    resetRunState();
    state.workflow = validated.workflow;
    // Runtime bindings come from requiredInputs metadata, not from the editable graph definition.
    const reqs = Array.isArray(raw.requiredInputs) ? raw.requiredInputs : [];
    delete state.workflow.requiredInputs;
    delete state.workflow.capabilities;
    state.templateId = 'custom';
    state.selectedNodeId = null;
    state.selectedEdgeId = null;
    state.pendingConnect = null;
    state.inputs = {};
    state.groundTruth = null;
    state.groundTruthFixtureId = null;
    syncTemplateSelect();
    $('ff-workflow-name').value = state.workflow.name;
    const bound = [];
    for (const node of getInputNodes(state.workflow)) {
      const req = reqs.find((r) => r.nodeId === node.id);
      if (req?.sampleFixtureId && FIXTURE_META[req.sampleFixtureId]) {
        const ok = await bindFixture(node.id, req.sampleFixtureId, { silent: true });
        if (ok) bound.push(`${node.id} → ${req.sampleFixtureId}`);
      }
    }
    renderAll();
    const note = bound.length
      ? `Synthetic sample fixture bound for ${bound.join(', ')} (replace with fresh files for replay).`
      : 'Input nodes are unbound; choose local files or a synthetic fixture before running.';
    setStatus($('ff-status'), `Imported workflow “${state.workflow.name}” (${state.workflow.nodes.length} nodes). ${note}`, 'ok');
    setStatus($('ff-portable-status'), `Imported portable workflow with ${validated.order.length} stages and verified capability integrity. ${note}`, 'ok');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus($('ff-portable-status'), `Import failed: ${msg}`, 'error');
    setStatus($('ff-status'), 'Workflow import failed; current graph is unchanged.', 'error');
  }
}

/* ---------------- Run panel, approval & execution ---------------- */

const RUN_ACTIVE = new Set(['running', 'awaiting-approval']);

function updateRunBadge() {
  const status = state.run.status;
  const badge = $('ff-run-badge');
  badge.textContent = nodeStateLabel(status);
  badge.className = `ff-badge mono ${status === 'succeeded' ? 'is-ok' : status === 'awaiting-approval' ? 'is-warn' : status === 'failed' || status === 'cancelled' || status === 'partial-failure' ? 'is-error' : ''}`;
  $('stamp-run').textContent = status.toUpperCase();
}

function renderRunPanel() {
  updateRunBadge();
  const active = RUN_ACTIVE.has(state.run.status);
  $('btn-run').disabled = active;
  $('btn-cancel').disabled = !active;
  $('btn-reset-run').disabled = active;
  if (state.validation) {
    const settings = state.workflow.settings || SETTINGS_DEFAULTS;
    $('ff-run-limits').textContent = `limits: max ${settings.maxDurationMs} ms active · policy ${settings.failurePolicy} · max 24 nodes / 64 edges · documents ≤12 files/20 MiB each · zero external workflow egress`;
    if (active) $('ff-run-limits').textContent = `RUN ACTIVE · ${settings.failurePolicy} · ${settings.maxDurationMs} ms active budget · input files stay local · workflow data egress 0 B`;
  }
  if (state.run.status === 'idle' && !state.run.receipt) {
    setStatus($('ff-run-status'), 'Idle. No inference calls are made to execute a workflow.', '');
  }
}

function setRunStatusText(text, kind = '') {
  setStatus($('ff-run-status'), text, kind);
}

function updateNodeDom(nodeId, status, error = null) {
  const el = $('ff-nodes').querySelector(`.ff-node[data-node-id="${CSS.escape(nodeId)}"]`);
  if (!el) return;
  for (const cls of ['is-running', 'is-awaiting-approval', 'is-succeeded', 'is-failed', 'is-blocked', 'is-skipped', 'is-cancelled']) el.classList.remove(cls);
  if (status && status !== 'idle') el.classList.add(`is-${status}`);
  const stEl = el.querySelector('.ff-node-state');
  if (stEl) stEl.textContent = nodeStateLabel(status);
  let errEl = el.querySelector('.ff-node-error');
  if (error) {
    if (!errEl) {
      errEl = document.createElement('div');
      errEl.className = 'ff-node-error';
      el.appendChild(errEl);
    }
    errEl.textContent = `${error.code || 'ERROR'}: ${error.message || ''}`;
  } else if (errEl) errEl.remove();
  drawEdges();
}

function showApprovalPanel(request, pending) {
  state.run.status = 'awaiting-approval';
  state.run.pendingApproval = pending;
  updateRunBadge();
  renderRunPanel();
  const panel = $('ff-approval-panel');
  panel.hidden = false;
  $('ff-approval-note').textContent = `${request.note || 'Review extracted values.'} · stage ${request.nodeId} · ${request.documents.length} document(s).`;
  setStatus($('ff-approval-status'), 'Workflow execution is paused. No downstream capability will run until you confirm or reject.', 'warn');
  $('ff-approval-body').innerHTML = request.documents
    .map((doc) => {
      const classification = doc.classification || {};
      const fields = doc.fields || {};
      const impliedCategory = ['invoice', 'purchase_order'].includes(classification.category) ? classification.category : 'invoice';
      const fieldRows = Object.entries(fields)
        .map(([key, f]) => {
          const val = f?.inputValue !== undefined ? f.inputValue : f?.value ?? '';
          const candidates = f?.candidates?.length > 1 ? ` · candidates: ${f.candidates.map((c) => c.value).join(' / ')}` : '';
          return `<label class="ff-approval-field" for="ff-ap-${esc(doc.id)}-${esc(key)}">${esc(f?.label || key)} <span>(${esc(key)})</span>
            <input type="text" id="ff-ap-${esc(doc.id)}-${esc(key)}" data-approval-doc="${esc(doc.id)}" data-approval-field="${esc(key)}" value="${esc(val)}" autocomplete="off" spellcheck="false" title="${esc(`${f?.status || ''}${candidates}`)}" />
          </label>`;
        })
        .join('');
      const warnings = [];
      for (const c of doc.validation?.conflicts || []) warnings.push(c.message);
      for (const w of doc.validation?.warnings || []) if (!(doc.validation?.missingFields || []).includes(w.field)) warnings.push(w.message);
      if (classification.uncertain) warnings.push(`Classifier reported uncertainty (${classification.source || 'unknown'}, ${((classification.confidence || 0) * 100).toFixed(1)}%).`);
      if (classification.note) warnings.push(classification.note);
      return `<div class="ff-approval-doc" data-approval-doc-wrap="${esc(doc.id)}">
        <div class="ff-approval-doc-head">
          <strong>${esc(doc.id)} · ${esc(doc.name || 'document')}</strong>
          <span class="ff-badge mono">${esc(doc.kind || 'document')}</span>
          <span class="ff-badge mono">${esc(doc.textSource || 'text')}</span>
          <span class="ff-badge mono">${esc(classification.category || 'unknown')} · ${esc(classification.source || 'rules')}</span>
          <label class="ff-inline-field" for="ff-ap-${esc(doc.id)}-category">Category
            <select id="ff-ap-${esc(doc.id)}-category" data-approval-doc="${esc(doc.id)}" data-approval-category="1">
              <option value="invoice" ${impliedCategory === 'invoice' ? 'selected' : ''}>invoice</option>
              <option value="purchase_order" ${impliedCategory === 'purchase_order' ? 'selected' : ''}>purchase_order</option>
            </select>
          </label>
        </div>
        <div class="ff-approval-fields">${fieldRows}</div>
        ${warnings.length ? `<p class="ff-approval-warn">Review notes: ${esc(warnings.slice(0, 4).join(' · '))}</p>` : ''}
      </div>`;
    })
    .join('');
  const confirm = $('ff-approval-confirm');
  confirm.checked = false;
  $('btn-approve-resume').disabled = Boolean(request.requireConfirmation);
  $('btn-approve-resume').textContent = 'Approve & resume';
  $('btn-approval-reject').disabled = false;
  setRunStatusText(`Paused at human verification gate ${request.nodeId}: review ${request.documents.length} document(s), then approve or reject.`, 'warn');
  panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function hideApprovalPanel() {
  $('ff-approval-panel').hidden = true;
  $('ff-approval-confirm').checked = false;
  $('btn-approve-resume').disabled = true;
  $('btn-approval-reject').disabled = false;
  $('ff-approval-body').innerHTML = '';
}

function collectApprovalRecords(request) {
  const records = [];
  let editedRecords = 0;
  for (const doc of request.documents) {
    const categoryEl = document.querySelector(`[data-approval-doc="${CSS.escape(doc.id)}"][data-approval-category="1"]`);
    const category = categoryEl ? categoryEl.value : (doc.classification?.category === 'purchase_order' ? 'purchase_order' : 'invoice');
    const fields = {};
    let edited = false;
    for (const [key, f] of Object.entries(doc.fields || {})) {
      const input = document.querySelector(`[data-approval-doc="${CSS.escape(doc.id)}"][data-approval-field="${CSS.escape(key)}"]`);
      const value = input ? input.value.trim() : '';
      fields[key] = value === '' ? null : value;
      const original = f?.inputValue !== undefined ? String(f.inputValue ?? '') : String(f?.value ?? '');
      if (value !== original.trim()) edited = true;
    }
    if (['invoice', 'purchase_order'].includes(doc.classification?.category) && doc.classification.category !== category) edited = true;
    if (edited) editedRecords += 1;
    records.push({ id: doc.id, category, fields, edited });
  }
  return { records, editedRecords };
}

function approvePending() {
  const pending = state.run.pendingApproval;
  if (!pending) return;
  const request = pending.request;
  if (request.requireConfirmation && !$('ff-approval-confirm').checked) {
    setStatus($('ff-approval-status'), 'Check the confirmation box to approve the extracted values.', 'error');
    return;
  }
  const { records, editedRecords } = collectApprovalRecords(request);
  hideApprovalPanel();
  state.run.pendingApproval = null;
  state.run.status = 'running';
  updateRunBadge();
  renderRunPanel();
  setRunStatusText(`Human approval recorded for ${request.nodeId} (${records.length} document(s), ${editedRecords} with reviewer edits). Resuming deterministic pipeline…`, 'ok');
  pending.resolve({ approved: true, records, approvedAt: new Date().toISOString() });
}

function rejectPending() {
  const pending = state.run.pendingApproval;
  if (!pending) return;
  hideApprovalPanel();
  state.run.pendingApproval = null;
  state.run.status = 'running';
  updateRunBadge();
  renderRunPanel();
  setRunStatusText('Human verification rejected. Propagation will block downstream nodes.', 'warn');
  pending.resolve({ approved: false });
}

function cancelRun() {
  if (!RUN_ACTIVE.has(state.run.status)) return;
  const pending = state.run.pendingApproval;
  if (pending) {
    hideApprovalPanel();
    state.run.pendingApproval = null;
    try { pending.reject(new Error('Run cancelled.')); } catch { /* ignore */ }
  }
  if (state.run.abortController) state.run.abortController.abort(new Error('User cancelled run.'));
  setRunStatusText('Cancellation requested — stopping workers/engine and marking remaining stages skipped…', 'warn');
  setStatus($('ff-status'), 'Cancellation requested; waiting for local workers to settle.', 'warn');
}

async function runWorkflow() {
  if (RUN_ACTIVE.has(state.run.status)) return;
  const res = computeValidation();
  updateValidationDom();
  if (!res.ok) {
    const msg = `Cannot run invalid workflow: ${res.errors.slice(0, 5).join(' ')}${res.errors.length > 5 ? ' …' : ''}`;
    setStatus($('ff-status'), msg, 'error');
    setRunStatusText(msg, 'error');
    return;
  }
  for (const node of getInputNodes(state.workflow)) {
    const binding = state.inputs[node.id];
    if (!binding || !binding.files?.length) {
      const msg = `Input node "${node.id}" has no documents bound. Load a synthetic fixture or choose local files before running.`;
      setStatus($('ff-status'), msg, 'error');
      setRunStatusText(msg, 'error');
      updateNodeDom(node.id, 'failed', { code: 'INPUT_MISSING', message: 'No documents bound to input node.' });
      return;
    }
  }
  const wfSnapshot = cloneWorkflow(state.workflow);
  state.run = {
    status: 'running',
    nodeStates: Object.fromEntries(wfSnapshot.nodes.map((n) => [n.id, { status: 'idle', error: null, durationMs: null }])),
    receipt: null,
    result: null,
    abortController: new AbortController(),
    pendingApproval: null,
    error: null,
  };
  state.activeBundle = null;
  state.lastGroundTruthCheck = null;
  renderReceipt(null);
  renderGroundTruthCheck(null);
  renderGraph();
  renderRunPanel();
  setStatus($('ff-run-status'), `Running deterministic graph (${wfSnapshot.nodes.length} nodes, ${wfSnapshot.edges.length} edges) locally…`, '');
  setStatus($('ff-status'), 'Workflow run started. Execution is local, deterministic and bounded; workflow data egress is 0 B.', '');
  try {
    const result = await executeWorkflowGraph({
      workflow: wfSnapshot,
      capabilities: CAPABILITY_MAP,
      runners: FLOW_CAPABILITY_RUNNERS,
      inputBindings: state.inputs,
      signal: state.run.abortController.signal,
      approve: (request) =>
        new Promise((resolve, reject) => {
          const pending = { nodeId: request.nodeId, request, resolve, reject };
          showApprovalPanel(request, pending);
        }),
      onEvent: (ev) => {
        if (ev.type === 'node-status') {
          const prev = state.run.nodeStates[ev.nodeId] || { status: 'idle' };
          state.run.nodeStates[ev.nodeId] = { ...prev, status: ev.status, error: ev.error || null };
          updateNodeDom(ev.nodeId, ev.status, ev.error || null);
          if (ev.status === 'running') setRunStatusText(`Running ${ev.nodeId}…`, '');
          else if (ev.status === 'succeeded') setRunStatusText(`Stage ${ev.nodeId} succeeded${ev.durationMs != null ? ` in ${fmtMs(ev.durationMs)}` : ''}.`, 'ok');
          else if (ev.status === 'blocked') setRunStatusText(`Stage ${ev.nodeId} blocked: ${ev.error?.message || 'dependency failed'}.`, 'warn');
          else if (ev.status === 'failed') setRunStatusText(`Stage ${ev.nodeId} failed: ${ev.error?.message || 'error'}.`, 'error');
          renderRunPanel();
        }
      },
    });
    state.run.receipt = result.receipt;
    state.run.result = result;
    state.run.status = result.receipt.status;
    state.run.error = result.receipt.error || null;
    state.run.nodeStates = Object.fromEntries(
      Array.from(result.nodeStates.entries()).map(([id, st]) => [id, { status: st.status, error: st.error, durationMs: st.durationMs }]),
    );
    state.run.pendingApproval = null;
    hideApprovalPanel();
    renderGraph();
    renderRunPanel();
    renderReceipt(result);
    renderGroundTruthCheck(result);
    const statusWord = result.receipt.status;
    const kind = statusWord === 'succeeded' ? 'ok' : statusWord === 'partial-failure' ? 'warn' : 'error';
    const summary = statusWord === 'succeeded'
      ? `Workflow succeeded in ${fmtMs(result.receipt.durationMs)} (active ${fmtMs(result.receipt.activeDurationMs)}; approval wait ${fmtMs(result.receipt.approvalWaitMs)}). Receipt signature sha256-${shortHash(result.receipt.provenance.replaySignature)}.`
      : statusWord === 'cancelled'
        ? `Workflow cancelled after ${fmtMs(result.receipt.durationMs)}; remaining stages skipped.`
        : `Workflow ${statusWord}${result.receipt.error ? ` at ${result.receipt.error.nodeId || 'engine'}: ${result.receipt.error.message}` : ''}.`;
    setStatus($('ff-run-status'), summary, kind);
    setStatus($('ff-status'), summary, kind);
    setEngineStatus(`Flow Foundry ready. Last run: ${statusWord} · ${result.receipt.nodes.length} stages evaluated · workflow data egress 0 B · inference cost 0 µUSD.`, kind === 'ok' ? 'ok' : '');
  } catch (err) {
    state.run.status = 'failed';
    state.run.error = { message: err instanceof Error ? err.message : String(err), code: err instanceof FlowRunError ? err.code : 'RUN_ERROR' };
    state.run.pendingApproval = null;
    hideApprovalPanel();
    renderRunPanel();
    setStatus($('ff-run-status'), `Run could not start: ${state.run.error.message}`, 'error');
    setStatus($('ff-status'), `Run failed: ${state.run.error.message}`, 'error');
  } finally {
    state.run.abortController = null;
    renderRunPanel();
  }
}

/* ---------------- Receipt & transparency rendering ---------------- */

function outputSummaryHtml(ports) {
  if (!ports || !Object.keys(ports).length) return '—';
  return Object.entries(ports)
    .map(([port, meta]) => `<div><span class="mono">${esc(port)}</span> · ${esc(meta.type)} · ${fmtBytes(meta.bytes)}${meta.itemCount != null ? ` · ${meta.itemCount} item(s)` : ''} · <span class="mono">${esc(shortHash(meta.sha256))}</span></div>`)
    .join('');
}

function renderReceipt(result) {
  const summary = $('ff-receipt-summary');
  const stageTable = $('ff-stage-table');
  const transfers = $('ff-transfers');
  const approvalsEl = $('ff-approvals');
  const artifacts = $('ff-artifacts');
  const gtBadge = $('ff-groundtruth-badge');
  if (!result || !result.receipt) {
    summary.innerHTML = '';
    stageTable.innerHTML = '<tr><td colspan="6">No execution yet.</td></tr>';
    transfers.textContent = 'No artifact transfers yet.';
    approvalsEl.textContent = 'No approval checkpoint executed yet.';
    artifacts.textContent = 'Run to generate export files.';
    $('ff-provenance').textContent = 'No run yet.';
    $('ff-assets-list').innerHTML = '';
    $('ff-inference').textContent = '';
    $('btn-download-receipt').disabled = true;
    $('ff-stage-count').textContent = '0 stages';
    $('ff-receipt-meta').textContent = 'no run yet';
    $('ff-receipt-status').textContent = 'Run the workflow to populate per-stage telemetry, artifact transfers, approvals and provenance.';
    gtBadge.textContent = '—';
    gtBadge.className = 'ff-badge mono';
    return;
  }
  const receipt = result.receipt;
  const succeeded = receipt.nodes.filter((n) => n.status === 'succeeded').length;
  const failed = receipt.nodes.filter((n) => n.status === 'failed').length;
  const blocked = receipt.nodes.filter((n) => n.status === 'blocked').length;
  const skipped = receipt.nodes.filter((n) => n.status === 'skipped').length;
  const assetBytes = receipt.network.initializationAssetDownloads.reduce((a, x) => a + (x.bytes || 0), 0);
  $('ff-receipt-meta').textContent = `${receipt.workflow.id} · ${receipt.status} · ${fmtMs(receipt.durationMs)} · ${receipt.runId}`;
  $('ff-receipt-status').textContent = `Run ${receipt.status}. Active compute ${fmtMs(receipt.activeDurationMs)} · approval wait ${fmtMs(receipt.approvalWaitMs)} · workflow data egress 0 B · initialization same-origin assets ${fmtBytes(assetBytes)} · inference cost 0 µUSD.`;
  $('btn-download-receipt').disabled = false;
  $('ff-stage-count').textContent = `${receipt.nodes.length} stages`;
  summary.innerHTML = `<div><span class="ff-metric-val">${esc(receipt.status)}</span><span class="ff-metric-label">run status</span></div>
    <div><span class="ff-metric-val">${esc(fmtMs(receipt.durationMs))}</span><span class="ff-metric-label">wall duration</span></div>
    <div><span class="ff-metric-val">${esc(fmtMs(receipt.activeDurationMs))}</span><span class="ff-metric-label">active compute</span></div>
    <div><span class="ff-metric-val">${esc(fmtMs(receipt.approvalWaitMs))}</span><span class="ff-metric-label">approval wait</span></div>
    <div><span class="ff-metric-val">${succeeded} / ${receipt.nodes.length}</span><span class="ff-metric-label">stages succeeded</span></div>
    <div><span class="ff-metric-val">${failed} / ${blocked} / ${skipped}</span><span class="ff-metric-label">failed / blocked / skipped</span></div>
    <div><span class="ff-metric-val">0 B</span><span class="ff-metric-label">workflow data egress</span></div>
    <div><span class="ff-metric-val">${esc(fmtBytes(assetBytes))}</span><span class="ff-metric-label">same-origin init assets</span></div>
    <div><span class="ff-metric-val">0 µUSD</span><span class="ff-metric-label">inference cost (0 calls)</span></div>`;
  stageTable.innerHTML = receipt.nodes
    .map((n) => {
      const cap = getCapability(n.capability);
      const tele = n.telemetry && Object.keys(n.telemetry).length ? JSON.stringify(n.telemetry, null, 2) : '{}';
      return `<tr class="is-${esc(n.status)}">
        <th scope="row">${esc(n.label || n.nodeId)}<br /><span class="mono">${esc(n.nodeId)}</span></th>
        <td><span class="mono">${esc(n.capability)}</span><br />v${esc(n.capabilityVersion)} · ${esc(cap?.sourceLab || '')}<br /><span class="ff-contract-digest">${esc(cap?.integrity?.digest || n.integrity || '')}</span></td>
        <td><span class="ff-badge mono ${n.status === 'succeeded' ? 'is-ok' : n.status === 'failed' || n.status === 'cancelled' ? 'is-error' : n.status === 'blocked' || n.status === 'skipped' ? 'is-warn' : ''}">${esc(n.status)}</span>${n.error ? `<br /><span class="ff-param-errors">${esc(n.error.code)}: ${esc(n.error.message)}</span>` : ''}</td>
        <td class="mono">${esc(fmtMs(n.durationMs))} wall<br />${esc(fmtMs(n.computeMs))} compute${n.waitMs ? `<br />${esc(fmtMs(n.waitMs))} approval wait` : ''}</td>
        <td>${outputSummaryHtml(n.outputs)}</td>
        <td><details><summary>telemetry</summary><pre class="ff-telemetry-pre">${esc(tele)}</pre></details></td>
      </tr>`;
    })
    .join('');
  transfers.innerHTML = receipt.transfers.length
    ? receipt.transfers
        .map(
          (t) =>
            `<div class="ff-transfer"><strong class="mono">${esc(t.from.node)}.${esc(t.from.port)} → ${esc(t.to.node)}.${esc(t.to.port)}</strong><span class="mono">${esc(t.type)}</span><span class="mono">${fmtBytes(t.artifact?.bytes)}${t.artifact?.itemCount != null ? ` · ${t.artifact.itemCount} item(s)` : ''}</span><span class="mono">sha256 ${esc(shortHash(t.artifact?.sha256))}</span></div>`,
        )
        .join('')
    : '<p class="ff-card-note">No artifact transfers recorded.</p>';
  approvalsEl.innerHTML = receipt.approvals.length
    ? receipt.approvals
        .map(
          (a) =>
            `<div class="ff-approval-record">stage ${esc(a.nodeId)} · approved ${esc(a.documentsApproved)} document(s) · ${esc(a.editedFields)} reviewer-edited record(s) · operator ${esc(a.operator || 'local-reviewer')} · ${esc(a.approvedAt || '')}<br />documents: ${esc((a.documentIds || []).join(', ') || '—')}${a.note ? `<br />note: ${esc(a.note)}` : ''}</div>`,
        )
        .join('')
    : '<p class="ff-card-note">No approval checkpoints executed in this run.</p>';
  const prov = $('ff-provenance');
  prov.innerHTML = `<div><strong>Workflow definition</strong>${esc(receipt.workflow.id)} v${esc(receipt.workflow.version)} · sha256 <span class="mono">${esc(shortHash(receipt.workflow.sha256))}…</span></div>
    <div><strong>Replay signature</strong><span class="mono">${esc(receipt.provenance.replaySignature || '—')}</span></div>
    <div><strong>Capability integrity</strong>${receipt.provenance.capabilityIntegrity.map((c) => `<div>${esc(c.id)} v${esc(c.version)} · ${esc(shortHash(c.integrity))}…</div>`).join('')}</div>
    <div><strong>Output provenance</strong>${Object.entries(receipt.outputs).map(([nodeId, info]) => `<div>${esc(nodeId)} · ${esc(info.capability)} · ${esc(Object.keys(info.ports).join(', '))}</div>`).join('') || 'none'}</div>`;
  const assetsEl = $('ff-assets-list');
  assetsEl.innerHTML = receipt.network.initializationAssetDownloads.length
    ? `<h4>Initialization asset downloads (same-origin, separate from workflow data egress)</h4>${receipt.network.initializationAssetDownloads
        .map((a) => `<div class="ff-asset-item">${esc(a.capability)} · ${esc(a.kind)} · ${esc(a.path || '')} · ${fmtBytes(a.bytes)}${a.verified ? ' · verified' : ''} · source ${esc(a.source)}${a.note ? ` · ${esc(a.note)}` : ''}</div>`)
        .join('')}`
    : '<h4>Initialization asset downloads</h4><div class="ff-asset-item">No initialization assets were fetched during this run.</div>';
  $('ff-inference').textContent = `Inference calls: ${receipt.inference.calls} · cost: ${receipt.inference.costMicros} µUSD (${receipt.inference.providerReported ? 'provider-reported' : 'deterministic local — no AI call'}) · workflow data egress: ${receipt.network.workflowDataEgressBytes} B · external requests: ${receipt.network.externalRequests.length}`;
  renderArtifacts(result);
}

function renderArtifacts(result) {
  const el = $('ff-artifacts');
  state.activeBundle = null;
  if (!result) {
    el.textContent = 'Run to generate export files.';
    return;
  }
  let bundle = null;
  let bundleNodeId = null;
  for (const node of state.workflow.nodes) {
    const store = result.artifacts.get(node.id);
    if (store && store.bundle) {
      bundle = store.bundle;
      bundleNodeId = node.id;
    }
  }
  if (!bundle) {
    el.innerHTML = '<p class="ff-card-note">This workflow has no terminal export bundle. Per-stage output hashes are captured in the receipt; add an export capability to download consolidated outputs.</p>';
    return;
  }
  state.activeBundle = bundle;
  const files = Array.isArray(bundle.files) ? bundle.files : [];
  const buttons = [
    `<button type="button" class="ff-btn ff-btn-small ff-btn-primary" data-download-bundle="1">Download bundle JSON</button>`,
    ...files.map((f, i) => `<button type="button" class="ff-btn ff-btn-small" data-bundle-file="${i}">Download ${esc(f.name)} (${fmtBytes(f.text.length)})</button>`),
  ];
  let detail = '';
  if (bundle.schema === 'wasmtastic.flow-consolidated/v0.1') {
    const rec = bundle.reconciliation || {};
    const exc = bundle.exceptions || {};
    const analysis = bundle.analysis || {};
    detail = `<p class="ff-card-note">Consolidated exports from stage <span class="mono">${esc(bundleNodeId)}</span>: reconciliation ${esc(rec.summary?.processed ?? '—')} rows · ${esc(exc.count ?? '—')} exception(s) · SQL ${esc(analysis.rowCount ?? '—')} row(s). Files: ${files.map((f) => esc(f.name)).join(', ')}</p>
      <details class="ff-details"><summary>Reconciliation summary &amp; invariants</summary><pre>${esc(JSON.stringify({ summary: rec.summary, invariants: rec.invariants, checksumSha256: rec.checksumSha256, exceptionsCsv: rec.exceptionsCsv }, null, 2))}</pre></details>
      <details class="ff-details"><summary>SQL analysis result</summary><pre>${esc(JSON.stringify({ sql: analysis.sql, columns: analysis.columns, rows: analysis.rows, engine: analysis.engine }, null, 2))}</pre></details>`;
  } else if (bundle.schema === 'wasmtastic.flow-export-records/v0.1') {
    detail = `<p class="ff-card-note">Approved records export from stage <span class="mono">${esc(bundleNodeId)}</span>: ${esc(bundle.recordCount)} record(s), ${files.length} file(s).</p><details class="ff-details"><summary>Approved records export JSON</summary><pre>${esc(JSON.stringify(bundle, null, 2))}</pre></details>`;
  } else if (bundle.schema === 'wasmtastic.flow-export-analysis/v0.1') {
    detail = `<p class="ff-card-note">Analysis export from stage <span class="mono">${esc(bundleNodeId)}</span>: ${esc(bundle.rowCount)} row(s) from ${esc(bundle.sourceRowCount ?? '—')} source row(s), ${files.length} file(s). Files: ${files.map((f) => esc(f.name)).join(', ')}</p>
      <details class="ff-details" open><summary>Local Audit SQL result</summary><pre>${esc(JSON.stringify({ sql: bundle.sql, columns: bundle.columns, rows: bundle.rows, engine: bundle.engine }, null, 2))}</pre></details>
      <details class="ff-details"><summary>Upstream TerraScope classification summary</summary><pre>${esc(JSON.stringify(bundle.source?.summary || {}, null, 2))}</pre></details>`;
  }
  el.innerHTML = `<div class="ff-artifact-buttons">${buttons.join('')}</div>${detail}`;
}

function compareFieldValue(field, expected, actual) {
  const exp = expected === null || expected === undefined ? '' : String(expected).trim();
  let act = actual === null || actual === undefined ? '' : String(actual).trim();
  if (!exp && !act) return true;
  if (!exp || !act) return false;
  if (['subtotal', 'tax', 'total'].includes(field)) {
    const a = Number(exp.replace(/,/g, ''));
    const b = Number(act.replace(/,/g, ''));
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.005;
  }
  return exp.toLowerCase() === act.toLowerCase();
}

function renderSpatialGroundTruthCheck(result) {
  const badge = $('ff-groundtruth-badge');
  const el = $('ff-groundtruth');
  const gt = state.spatialGroundTruth;
  if (!gt) {
    badge.textContent = 'no fixture';
    badge.className = 'ff-badge mono';
    el.textContent = 'Spatial synthetic ground truth could not be loaded. Receipt and provenance remain available.';
    state.lastGroundTruthCheck = null;
    return;
  }
  if (!result || !result.receipt) {
    badge.textContent = 'awaiting run';
    badge.className = 'ff-badge mono';
    el.textContent = `${gt.label}: independent ground truth for ${Object.keys(gt.expectedAssignments).length} point assignments and ${Object.keys(gt.expectedZoneTotals).length} zone totals. Run workflow to compare TerraScope classification and Local Audit Desk SQL summary.`;
    state.lastGroundTruthCheck = null;
    return;
  }
  const checks = [];
  let classTable = null;
  let sqlTable = null;
  for (const node of state.workflow.nodes) {
    const store = result.artifacts.get(node.id);
    if (node.capability.startsWith('wt/terrascope.classify-points') && store?.table) classTable = store.table;
    if (node.capability.startsWith('wt/localaudit.sql-query') && store?.table) sqlTable = store.table;
  }
  if (!classTable) {
    checks.push({ label: 'Spatial classification', value: 'no table', ok: false, detail: 'TerraScope classify stage did not produce a table.' });
  } else {
    const actual = Object.fromEntries((classTable.rows || []).map((r) => [r.feature_id, r.zone_id || null]));
    const expected = gt.expectedAssignments || {};
    let matched = 0;
    const diffs = [];
    for (const [id, zone] of Object.entries(expected)) {
      if ((actual[id] ?? null) === zone) matched += 1;
      else diffs.push(`${id}: expected ${zone || 'unmatched'}, got ${actual[id] || 'unmatched'}`);
    }
    checks.push({ label: 'Point assignments (TerraScope ST_Intersects)', value: `${matched}/${Object.keys(expected).length}${diffs.length ? ` · ${diffs.length} diff` : ' ✓'}`, ok: matched === Object.keys(expected).length && diffs.length === 0, detail: diffs.slice(0, 3).join('; ') });
    const unmatchedIds = (classTable.rows || []).filter((r) => r.match_status === 'unmatched').map((r) => r.feature_id).sort();
    const expUn = [...(gt.expectedUnmatched || [])].sort();
    const unOk = JSON.stringify(unmatchedIds) === JSON.stringify(expUn);
    checks.push({ label: 'Unmatched features', value: `${unmatchedIds.length}/${expUn.length}${unOk ? ' ✓' : ' diff'}`, ok: unOk, detail: unOk ? '' : `expected ${expUn.join(', ') || 'none'}, got ${unmatchedIds.join(', ') || 'none'}` });
    const zoneTotals = classTable.summary?.zoneTotals || [];
    const totalDiffs = [];
    for (const [zid, exp] of Object.entries(gt.expectedZoneTotals || {})) {
      const got = zoneTotals.find((z) => z.zone_id === zid);
      if (!got || got.point_count !== exp.count || got.total_value !== exp.total_value) {
        totalDiffs.push(`${zid}: expected ${exp.count}/${exp.total_value}, got ${got ? `${got.point_count}/${got.total_value}` : 'missing'}`);
      }
    }
    checks.push({ label: 'Zone counts & value totals', value: totalDiffs.length ? 'diff' : `${Object.keys(gt.expectedZoneTotals || {}).length} zone(s) exact ✓`, ok: totalDiffs.length === 0, detail: totalDiffs.slice(0, 2).join('; ') });
  }
  if (!sqlTable) {
    checks.push({ label: 'Local Audit SQL reporting', value: 'no SQL output', ok: false, detail: 'Local Audit SQL stage did not produce a table.' });
  } else {
    const rows = sqlTable.rows || [];
    const byName = new Map(rows.map((r) => [String(r.zone_name), r]));
    const diffs = [];
    for (const [zid, exp] of Object.entries(gt.expectedZoneTotals || {})) {
      const got = byName.get(String(exp.zone_name));
      if (!got || Number(got.point_count) !== exp.count || Number(got.total_value) !== exp.total_value) {
        diffs.push(`${zid}: expected ${exp.zone_name} ${exp.count}/${exp.total_value}, got ${got ? `${got.point_count}/${got.total_value}` : 'missing'}`);
      }
    }
    const expectedRows = Object.keys(gt.expectedZoneTotals || {}).length + ((gt.expectedUnmatched || []).length ? 1 : 0);
    const unmatchedRow = byName.get('Unmatched');
    const unmatchedOk = !(gt.expectedUnmatched || []).length || (unmatchedRow && Number(unmatchedRow.point_count) === gt.expectedUnmatched.length);
    checks.push({ label: 'Local Audit SQL zone report', value: `${rows.length}/${expectedRows} rows${diffs.length || !unmatchedOk ? ' · diff' : ' ✓'}`, ok: rows.length === expectedRows && diffs.length === 0 && Boolean(unmatchedOk), detail: diffs.slice(0, 3).join('; ') || (!unmatchedOk ? 'Unmatched row count differs from ground truth.' : '') });
  }
  const allOk = checks.length > 0 && checks.every((c) => c.ok);
  state.lastGroundTruthCheck = { fixtureId: 'spatial-service-territory', overallOk: allOk, checks };
  badge.textContent = allOk ? `PASS · ${checks.length} check(s)` : 'DIFF';
  badge.className = `ff-badge mono ${allOk ? 'is-ok' : 'is-error'}`;
  el.innerHTML = `<p class="ff-card-note">Independent synthetic ground truth for <strong>${esc(gt.label)}</strong> (never embedded in portable workflow exports).</p>${checks
    .map((c) => `<div class="ff-gt-check ${c.ok ? 'is-ok' : 'is-fail'}"><span>${esc(c.label)}${c.detail ? `<br /><small>${esc(c.detail)}</small>` : ''}</span><span>${esc(c.value)}</span></div>`)
    .join('')}`;
}

function renderGroundTruthCheck(result) {
  const badge = $('ff-groundtruth-badge');
  const el = $('ff-groundtruth');
  if (state.workflow?.id === 'spatial-coverage-audit') return renderSpatialGroundTruthCheck(result);
  const gt = state.groundTruth;
  if (!gt) {
    badge.textContent = 'no fixture';
    badge.className = 'ff-badge mono';
    el.textContent = 'No bundled synthetic ground truth is bound (custom local files). Runtime receipt and provenance remain available.';
    state.lastGroundTruthCheck = null;
    return;
  }
  if (!result || !result.receipt) {
    badge.textContent = 'awaiting run';
    badge.className = 'ff-badge mono';
    el.textContent = `${gt.label}: ${gt.documents.length} synthetic document(s) with independent ground truth. Run and approve the human checkpoint to compare extraction${gt.reconciliation ? ', reconciliation, exceptions' : ''}${gt.sql ? ' and SQL analysis' : ''} against ground truth.`;
    state.lastGroundTruthCheck = null;
    return;
  }
  const checks = [];
  let extractDocs = null;
  for (const node of state.workflow.nodes) {
    if (node.capability.startsWith('wt/papersignal.extract-documents')) {
      const store = result.artifacts.get(node.id);
      if (store?.documents) extractDocs = store.documents;
    }
  }
  if (extractDocs) {
    let fieldMatches = 0;
    let fieldTotal = 0;
    const diffs = [];
    gt.documents.forEach((gtd, i) => {
      const got = extractDocs[i];
      if (!got) { diffs.push(`${gtd.name}: not extracted`); return; }
      for (const [key, expected] of Object.entries(gtd.fields || {})) {
        fieldTotal += 1;
        const f = got.fields?.[key];
        const actual = f ? (f.inputValue !== undefined && f.inputValue !== '' ? f.inputValue : f.value ?? '') : '';
        if (compareFieldValue(key, expected, actual)) fieldMatches += 1;
        else diffs.push(`${gtd.name}.${key}: expected ${expected ?? '∅'}, got ${actual || '∅'}`);
      }
    });
    checks.push({ label: `Extraction fields (${gt.documents.length} docs)`, value: `${fieldMatches}/${fieldTotal}${diffs.length ? ` · ${diffs.length} diff` : ' ✓'}`, ok: fieldMatches === fieldTotal && diffs.length === 0, detail: diffs.slice(0, 4).join('; ') });
  }
  const hasReconcileNode = state.workflow.nodes.some((n) => n.capability.startsWith('wt/agentforge.reconcile'));
  if (gt.reconciliation && hasReconcileNode) {
    let report = null;
    for (const node of state.workflow.nodes) {
      if (node.capability.startsWith('wt/agentforge.reconcile')) {
        const store = result.artifacts.get(node.id);
        if (store?.report) report = store.report;
      }
    }
    if (!report) {
      checks.push({ label: 'Reconciliation rows', value: 'no reconcile output', ok: false, detail: 'Workflow did not reach reconciliation.' });
    } else {
      const rows = report.rows || [];
      const expectedRows = gt.reconciliation.expectedRows || [];
      let rowMatches = 0;
      const diffs = [];
      for (const exp of expectedRows) {
        const got = rows.find((r) => r.invoice_number === exp.invoice_number);
        if (got && got.status_code === exp.status_code && got.amount_cents === exp.amount_cents && (got.po_number === exp.po_number || (got.po_number === '—' && exp.po_number === ''))) rowMatches += 1;
        else diffs.push(`${exp.invoice_number}: expected ${exp.status} ${exp.amount_cents}, got ${got ? `${got.status} ${got.amount_cents}` : 'missing'}`);
      }
      checks.push({ label: 'Reconciliation statuses', value: `${rowMatches}/${expectedRows.length}${diffs.length ? ` · ${diffs.length} diff` : ' ✓'}`, ok: rowMatches === expectedRows.length && rows.length === expectedRows.length, detail: diffs.slice(0, 3).join('; ') });
      const expCounts = gt.reconciliation.expectedCounts || {};
      const sc = report.summary || {};
      const countsOk = Object.entries(expCounts).every(([k, v]) => sc[k] === v);
      checks.push({ label: 'Reconciliation counts & totals', value: countsOk ? `exact · $${(sc.totalInvoiceCents / 100).toFixed(2)} ✓` : 'diff', ok: countsOk, detail: countsOk ? '' : `expected ${JSON.stringify(expCounts)}, got ${JSON.stringify(sc)}` });
      const excCount = report.exceptions?.length || 0;
      const expExc = gt.reconciliation.expectedExceptions;
      checks.push({ label: 'Exceptions', value: `${excCount}/${expExc}${excCount === expExc ? ' ✓' : ' diff'}`, ok: excCount === expExc, detail: excCount === expExc ? '' : `expected ${expExc}, got ${excCount}` });
    }
  }
  const hasSqlNode = state.workflow.nodes.some((n) => n.capability.startsWith('wt/localaudit.sql-report'));
  if (gt.sql && hasSqlNode) {
    let table = null;
    for (const node of state.workflow.nodes) {
      if (node.capability.startsWith('wt/localaudit.sql-report')) {
        const store = result.artifacts.get(node.id);
        if (store?.table) table = store.table;
      }
    }
    if (!table) checks.push({ label: 'SQL analysis', value: 'no SQL output', ok: false });
    else {
      const rows = table.rows || [];
      const total = rows.reduce((a, r) => a + Number(r.total_cents || 0), 0);
      const okRows = rows.length === gt.sql.expectedRowCount && total === gt.sql.expectedTotalInvoiceCents;
      checks.push({ label: 'SQL analysis rows & total', value: `${rows.length}/${gt.sql.expectedRowCount} rows · ${(total / 100).toFixed(2)}${okRows ? ' ✓' : ' diff'}`, ok: okRows, detail: okRows ? '' : `expected ${gt.sql.expectedRowCount} rows totaling ${(gt.sql.expectedTotalInvoiceCents / 100).toFixed(2)}` });
    }
  }
  const allOk = checks.length > 0 && checks.every((c) => c.ok);
  state.lastGroundTruthCheck = { fixtureId: state.groundTruthFixtureId, overallOk: allOk, checks };
  badge.textContent = allOk ? `PASS · ${checks.length} check(s)` : 'DIFF';
  badge.className = `ff-badge mono ${allOk ? 'is-ok' : 'is-error'}`;
  el.innerHTML = `<p class="ff-card-note">Independent synthetic ground truth for <strong>${esc(gt.label)}</strong> (never embedded in portable workflow exports).</p>${checks
    .map((c) => `<div class="ff-gt-check ${c.ok ? 'is-ok' : 'is-fail'}"><span>${esc(c.label)}${c.detail ? `<br /><small>${esc(c.detail)}</small>` : ''}</span><span>${esc(c.value)}</span></div>`)
    .join('')}`;
}

/* ---------------- Contracts table ---------------- */

function renderContracts() {
  $('ff-contracts-meta').textContent = `${CAPABILITIES.length} versioned contracts · deterministic · 0 B workflow data egress`;
  $('ff-contracts-table').innerHTML = CAPABILITIES.map((cap) => {
    const io = `${cap.inputs.map((p) => `${p.id}:${p.type}`).join(', ') || '—'} → ${cap.outputs.map((p) => `${p.id}:${p.type}`).join(', ')}`;
    const limits = `≤ ${cap.limits.maxDurationMs} ms · in ${fmtBytes(cap.limits.maxInputBytes)} · out ${fmtBytes(cap.limits.maxOutputBytes)}${cap.limits.maxItems ? ` · ≤ ${cap.limits.maxItems} items` : ''}`;
    const net = cap.network.initializationAssets.length ? `${cap.network.initializationAssets.length} same-origin init asset(s) · data egress 0` : 'no network · data egress 0';
    return `<tr>
      <th scope="row"><strong>${esc(cap.id)}</strong>${esc(cap.title)}<br /><span class="ff-contract-digest">${esc(cap.runtime.kind)}${cap.runtime.requiresHuman ? ' · human gate' : ''}</span></th>
      <td>${esc(cap.sourceLab)}<br /><span class="ff-contract-digest">${esc(cap.category)}</span></td>
      <td class="mono">${esc(io)}</td>
      <td class="mono">${esc(limits)}</td>
      <td>${esc(net)}</td>
      <td><span class="ff-contract-digest">${esc(cap.integrity.digest)}</span><br /><span class="ff-contract-digest">${cap.integrity.artifactCount} artifact(s) sha256</span></td>
    </tr>`;
  }).join('');
}

/* ---------------- AI-assisted authoring ---------------- */

function workflowTopologyForPrompt() {
  return {
    schema: WORKFLOW_SCHEMA,
    id: state.workflow.id,
    name: state.workflow.name,
    version: state.workflow.version,
    nodes: state.workflow.nodes.map((n) => ({ id: n.id, capability: n.capability, params: n.params })),
    edges: state.workflow.edges,
    settings: state.workflow.settings,
  };
}

function makeAiCandidateTemplate() {
  const nodes = [
    createNode('wt/flow.documents-input@1.0.0', { id: 'input-docs-ai', position: { x: 60, y: 220 }, label: 'Import documents' }),
    createNode('wt/papersignal.extract-documents@1.0.0', { id: 'extract-ai', position: { x: 300, y: 220 } }),
    createNode('wt/flow.human-approval@1.0.0', { id: 'approval-ai', position: { x: 540, y: 220 } }),
    createNode('wt/flow.export-records@1.0.0', { id: 'export-ai', position: { x: 780, y: 220 } }),
  ];
  const edges = [
    { id: 'e-ai-1', from: { node: 'input-docs-ai', port: 'documents' }, to: { node: 'extract-ai', port: 'documents' } },
    { id: 'e-ai-2', from: { node: 'extract-ai', port: 'documents' }, to: { node: 'approval-ai', port: 'documents' } },
    { id: 'e-ai-3', from: { node: 'approval-ai', port: 'records' }, to: { node: 'export-ai', port: 'records' } },
  ];
  return {
    schema: WORKFLOW_SCHEMA,
    id: 'ai-mentioned-workflow',
    name: 'AI mentioned workflow',
    description: 'AI candidate template for validation tests.',
    version: '1.0.0',
    nodes,
    edges,
    settings: { ...SETTINGS_DEFAULTS },
  };
}

async function generateAiDraft() {
  const controller = $('ff-ai-config')?.controller;
  const request = ($('ai-request')?.value || '').trim();
  if (!request) {
    setStatus($('ai-status'), 'Describe the workflow you want drafted first.', 'error');
    return;
  }
  if (!controller?.credentialStore.getKey()) {
    setStatus($('ai-status'), 'No session OpenRouter key configured. Manual graphs, portable import/export and all deterministic capabilities work without AI; expand configuration to add a BYOK key.', 'error');
    return;
  }
  const model = controller.activeModel?.();
  if (!model) {
    setStatus($('ai-status'), 'Choose a model in OpenRouter configuration first.', 'error');
    return;
  }
  const includeTopology = Boolean($('ai-include-workflow')?.checked);
  const topologyContext = includeTopology ? `\n\nCurrent graph topology (no inputs, fixtures, documents or extracted values):\n${JSON.stringify(workflowTopologyForPrompt())}` : '';
  state.aiMeta = { model, usage: null };
  state.aiReview = createCandidateReview({ validate: (raw) => validateAiCandidateForReview(raw, model) });
  $('btn-ai-generate').disabled = true;
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'Requesting declarative workflow candidate via experimental BYOK OpenRouter (no document contents, filenames, fixture ids or extracted values sent)…');
  try {
    const res = await controller.provider.complete({
      model,
      temperature: 0,
      maxOutputTokens: 3200,
      reasoningDisabled: true,
      messages: [
        { role: 'system', content: buildAiWorkflowSystemPrompt() },
        { role: 'user', content: `Workflow request: ${request}${topologyContext}` },
      ],
      responseSchema: buildAiWorkflowResponseSchema(),
    });
    if (!res.ok) {
      setStatus($('ai-status'), `AI draft unavailable: ${res.error || res.errorCode}`, 'error');
      return;
    }
    state.aiMeta = { model, usage: res.usage || null };
    const proposal = state.aiReview.propose(res.parsed || {}, { model, usage: res.usage || null });
    const output = $('ai-output');
    output.hidden = false;
    const cost = res.usage
      ? `Cost: ${formatMicrosUsd(res.usage.costMicros)} (${res.usage.costReported ? 'provider-reported' : 'estimated'} · pricing ${res.usage.pricingKind || 'unknown'}).`
      : 'Cost unavailable.';
    if (!proposal.ok) {
      output.innerHTML = `<h4>Draft rejected by strict local validation</h4><ul>${proposal.errors.slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join('')}</ul><p class="ff-card-note">${esc(cost)} Nothing was applied. Current graph and inputs are unchanged.</p>`;
      setStatus($('ai-status'), 'AI candidate failed local workflow validation; draft rejected. No graph was changed.', 'error');
      return;
    }
    const cand = state.aiReview.pending.value;
    const capSet = Array.from(new Set(cand.nodes.map((n) => n.capability)));
    const summaryChips = [`${cand.nodes.length} nodes`, `${cand.edges.length} connections`, `${capSet.length} capability refs`, `${cand.settings.maxDurationMs} ms active limit`, `${cand.settings.failurePolicy}`];
    output.innerHTML = `<h4>${esc(proposal.raw?.name || cand.name)}</h4><p class="ff-card-note">Workflow “${esc(cand.name)}” · ${esc(cand.description)}</p>
      <div class="ff-ai-summary mono">${summaryChips.map((c) => `<span>${esc(c)}</span>`).join('')}</div>
      <div class="ff-ai-summary mono">${capSet.map((id) => `<span>${esc(id)}</span>`).join('')}</div>
      <details class="ff-details"><summary>Review validated candidate workflow JSON before applying</summary><pre>${esc(JSON.stringify(cand, null, 2))}</pre></details>
      <p class="ff-card-note">${esc(cost)} Candidate passed strict DAG/capability/parameter validation but is NOT applied. Press “Apply validated workflow” to load it; then bind inputs and run manually. AI is never invoked during execution.</p>`;
    $('btn-ai-apply').disabled = false;
    $('btn-ai-reject').disabled = false;
    setStatus($('ai-status'), 'Validated AI-authored workflow ready for explicit review. Nothing applied yet.', 'ok');
  } catch (err) {
    setStatus($('ai-status'), `AI draft error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    $('btn-ai-generate').disabled = false;
  }
}

function applyAiDraft() {
  const cand = state.aiReview.apply();
  if (!cand) return;
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  resetRunState();
  state.workflow = cloneWorkflow(cand);
  state.templateId = 'custom';
  state.selectedNodeId = null;
  state.selectedEdgeId = null;
  state.inputs = {};
  state.groundTruth = null;
  state.groundTruthFixtureId = null;
  syncTemplateSelect();
  $('ff-workflow-name').value = state.workflow.name;
  renderAll();
  setStatus($('ai-status'), `AI-authored workflow “${state.workflow.name}” applied after explicit review and local validation (${state.workflow.nodes.length} nodes, ${state.workflow.edges.length} connections). Bind input files and press Run manually; zero AI calls occur during execution.`, 'ok');
  setStatus($('ff-status'), `Applied AI-assisted workflow after validation. Bind input files, then run.`, 'ok');
}

function rejectAiDraft() {
  state.aiReview.reject();
  $('btn-ai-apply').disabled = true;
  $('btn-ai-reject').disabled = true;
  setStatus($('ai-status'), 'AI draft rejected. Current graph and inputs are unchanged.', '');
}

/* ---------------- Events ---------------- */

function wireEvents() {
  $('ff-palette').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-add-capability]');
    if (!btn) return;
    const node = addNode(btn.dataset.addCapability);
    if (node) {
      renderInputPanel();
    }
  });

  $('ff-template').addEventListener('change', (e) => {
    if (e.target.value === 'custom') return;
    loadTemplate(e.target.value).catch((err) => setStatus($('ff-status'), `Template load failed: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  });
  $('btn-reset-wf').addEventListener('click', () => {
    if (RUN_ACTIVE.has(state.run.status)) return;
    const target = state.templateId !== 'custom' ? state.templateId : 'ap-reconciliation';
    loadTemplate(target).catch((err) => setStatus($('ff-status'), `Template reset failed: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  });
  $('ff-workflow-name').addEventListener('change', (e) => {
    const value = e.target.value.trim();
    if (value) {
      state.workflow.name = value.slice(0, 120);
      state.templateId = 'custom';
      syncTemplateSelect();
      renderWorkflowPreview();
      $('ff-workflow-meta').textContent = `${state.workflow.id} · v${state.workflow.version} · ${state.workflow.nodes.length} nodes · ${state.workflow.edges.length} edges · max ${state.workflow.settings.maxDurationMs} ms active`;
    } else {
      e.target.value = state.workflow.name;
    }
  });
  $('btn-validate-wf').addEventListener('click', validateAndAnnounce);
  $('btn-export-wf').addEventListener('click', doExportWorkflow);
  $('btn-export-wf-2').addEventListener('click', doExportWorkflow);
  $('ff-import-wf').addEventListener('change', (e) => {
    handleImportWorkflow(e).catch((err) => setStatus($('ff-portable-status'), `Import failed: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  });

  // Node/port pointer interactions
  const stage = $('ff-stage');
  const pointInStage = (e) => {
    const r = stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  let windowMoveHandler = null;
  let windowUpHandler = null;
  const detachWindowHandlers = () => {
    if (windowMoveHandler) window.removeEventListener('pointermove', windowMoveHandler);
    if (windowUpHandler) window.removeEventListener('pointerup', windowUpHandler);
    windowMoveHandler = null;
    windowUpHandler = null;
  };

  $('ff-nodes').addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const outPort = e.target.closest('.ff-port-out');
    if (outPort) {
      e.preventDefault();
      e.stopPropagation();
      state.connectDrag = {
        from: { node: outPort.dataset.nodeId, port: outPort.dataset.portId },
        startClientX: e.clientX,
        startClientY: e.clientY,
        moved: false,
      };
      state.pendingConnect = null;
      state.connectMouse = pointInStage(e);
      updatePortHighlights();
      drawEdges();
      detachWindowHandlers();
      windowMoveHandler = (ev) => {
        if (!state.connectDrag) return;
        if (Math.hypot(ev.clientX - state.connectDrag.startClientX, ev.clientY - state.connectDrag.startClientY) > 4) state.connectDrag.moved = true;
        state.connectMouse = pointInStage(ev);
        drawEdges();
      };
      windowUpHandler = (ev) => {
        const drag = state.connectDrag;
        window.removeEventListener('pointermove', windowMoveHandler);
        window.removeEventListener('pointerup', windowUpHandler);
        windowMoveHandler = null;
        windowUpHandler = null;
        if (!drag) return;
        state.connectDrag = null;
        if (drag.moved) {
          const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.ff-port-in');
          if (target) {
            const ok = attemptConnect(drag.from, { node: target.dataset.nodeId, port: target.dataset.portId });
            if (!ok) return;
          } else {
            setCanvasStatus('Connection cancelled: drop on a compatible input port.', '');
            state.connectMouse = null;
            drawEdges();
          }
        } else {
          state.pendingConnect = drag.from;
          state.connectMouse = pointInStage(ev);
          setCanvasStatus(`Pending connection from ${drag.from.node}.${drag.from.port}: click a highlighted compatible input port, or press Escape to cancel.`, '');
          drawEdges();
        }
      };
      window.addEventListener('pointermove', windowMoveHandler);
      window.addEventListener('pointerup', windowUpHandler, { once: true });
      return;
    }
    if (e.target.closest('.ff-port-in')) return;
    const handle = e.target.closest('[data-drag-node]');
    if (handle) {
      e.preventDefault();
      const nodeId = handle.dataset.dragNode;
      if (state.selectedNodeId !== nodeId) {
        state.selectedNodeId = nodeId;
        state.selectedEdgeId = null;
        document.querySelectorAll('#ff-nodes .ff-node').forEach((n) => n.classList.toggle('is-selected', n.dataset.nodeId === nodeId));
        renderInspector();
      }
      const node = findNode(nodeId);
      if (!node) return;
      state.drag = { nodeId, startClientX: e.clientX, startClientY: e.clientY, origX: node.position.x, origY: node.position.y };
      const nodeEl = $('ff-nodes').querySelector(`.ff-node[data-node-id="${CSS.escape(nodeId)}"]`);
      if (nodeEl) nodeEl.classList.add('is-dragging');
      detachWindowHandlers();
      windowMoveHandler = (ev) => {
        if (!state.drag) return;
        const n = findNode(state.drag.nodeId);
        if (!n) return;
        const dx = ev.clientX - state.drag.startClientX;
        const dy = ev.clientY - state.drag.startClientY;
        n.position.x = Math.max(4, Math.min(STAGE_W - NODE_W - 6, Math.round(state.drag.origX + dx)));
        n.position.y = Math.max(4, Math.min(STAGE_H - 70, Math.round(state.drag.origY + dy)));
        const el = $('ff-nodes').querySelector(`.ff-node[data-node-id="${CSS.escape(n.id)}"]`);
        if (el) { el.style.left = `${n.position.x}px`; el.style.top = `${n.position.y}px`; }
        drawEdges();
      };
      windowUpHandler = () => {
        window.removeEventListener('pointermove', windowMoveHandler);
        window.removeEventListener('pointerup', windowUpHandler);
        windowMoveHandler = null;
        windowUpHandler = null;
        if (state.drag) {
          const el = $('ff-nodes').querySelector(`.ff-node[data-node-id="${CSS.escape(state.drag.nodeId)}"]`);
          if (el) el.classList.remove('is-dragging');
          state.templateId = 'custom';
          syncTemplateSelect();
          state.drag = null;
          refreshValidationOnly();
          renderInspector();
        }
      };
      window.addEventListener('pointermove', windowMoveHandler);
      window.addEventListener('pointerup', windowUpHandler, { once: true });
      return;
    }
    const nodeEl = e.target.closest('.ff-node');
    if (nodeEl) selectNode(nodeEl.dataset.nodeId);
  });

  $('ff-nodes').addEventListener('click', (e) => {
    const inPort = e.target.closest('.ff-port-in');
    if (inPort) {
      if (state.pendingConnect) {
        attemptConnect(state.pendingConnect, { node: inPort.dataset.nodeId, port: inPort.dataset.portId });
      } else {
        const nodeEl = inPort.closest('.ff-node');
        if (nodeEl) selectNode(nodeEl.dataset.nodeId);
      }
      return;
    }
    if (e.target.closest('.ff-port-out')) return;
    const nodeEl = e.target.closest('.ff-node');
    if (nodeEl) selectNode(nodeEl.dataset.nodeId);
  });

  $('ff-nodes').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      state.pendingConnect = null;
      state.connectDrag = null;
      updatePortHighlights();
      drawEdges();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      const outPort = e.target.closest('.ff-port-out');
      const inPort = e.target.closest('.ff-port-in');
      if (outPort) {
        e.preventDefault();
        state.pendingConnect = { node: outPort.dataset.nodeId, port: outPort.dataset.portId };
        setCanvasStatus(`Pending connection from ${state.pendingConnect.node}.${state.pendingConnect.port}: activate a compatible input port.`, '');
        drawEdges();
      } else if (inPort) {
        e.preventDefault();
        if (state.pendingConnect) attemptConnect(state.pendingConnect, { node: inPort.dataset.nodeId, port: inPort.dataset.portId });
      } else if (e.target.closest('.ff-node')) {
        e.preventDefault();
        selectNode(e.target.closest('.ff-node').dataset.nodeId);
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (state.pendingConnect || state.connectDrag)) {
      state.pendingConnect = null;
      state.connectDrag = null;
      state.connectMouse = null;
      updatePortHighlights();
      drawEdges();
    }
  });

  stage.addEventListener('pointermove', (e) => {
    if (!state.connectDrag && !state.pendingConnect) return;
    state.connectMouse = pointInStage(e);
    drawEdges();
  });

  $('ff-edges-svg').addEventListener('click', (e) => {
    const hit = e.target.closest('[data-edge-id]');
    if (hit) {
      e.stopPropagation();
      selectEdge(hit.dataset.edgeId);
    }
  });

  window.addEventListener('resize', () => requestAnimationFrame(() => drawEdges()));

  // Input binding
  $('ff-input-node').addEventListener('change', renderInputPanel);
  $('btn-load-ap').addEventListener('click', async () => {
    const { nodeId } = currentBinding();
    await bindFixture(nodeId, 'ap-2026-q2');
    resetRunState();
    renderAll();
  });
  $('btn-load-fresh').addEventListener('click', async () => {
    const { nodeId } = currentBinding();
    await bindFixture(nodeId, 'fresh-2026-q3');
    resetRunState();
    renderAll();
  });
  $('btn-load-scan').addEventListener('click', async () => {
    const { nodeId } = currentBinding();
    await bindFixture(nodeId, 'scan-invoice');
    resetRunState();
    renderAll();
  });
  $('ff-file-upload').addEventListener('change', (e) => {
    handleFileUpload(e).catch((err) => setStatus($('ff-input-status'), `Upload failed: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  });

  // Run and approval controls
  $('btn-run').addEventListener('click', () => { runWorkflow(); });
  $('btn-cancel').addEventListener('click', cancelRun);
  $('btn-reset-run').addEventListener('click', () => {
    if (RUN_ACTIVE.has(state.run.status)) return;
    resetRunState();
    renderAll();
    renderReceipt(null);
    renderGroundTruthCheck(null);
    setStatus($('ff-run-status'), 'Run status reset to idle. Workflow and inputs are unchanged.', '');
  });
  $('ff-approval-confirm').addEventListener('change', (e) => {
    const req = state.run.pendingApproval?.request;
    $('btn-approve-resume').disabled = !e.target.checked && Boolean(req?.requireConfirmation !== false);
  });
  $('btn-approve-resume').addEventListener('click', approvePending);
  $('btn-approval-reject').addEventListener('click', rejectPending);

  // Inspector events
  $('ff-inspector').addEventListener('change', (e) => {
    const paramEl = e.target.closest('[data-param-key]');
    if (paramEl) handleParamChange(paramEl);
  });
  $('ff-inspector').addEventListener('click', (e) => {
    const del = e.target.closest('[data-delete-node]');
    if (del) { deleteSelectedNode(); return; }
    const rem = e.target.closest('[data-remove-edge]');
    if (rem) { removeEdge(rem.dataset.removeEdge); return; }
    const conn = e.target.closest('[data-connection-id]');
    if (conn && !e.target.closest('button')) {
      state.selectedEdgeId = conn.dataset.connectionId;
      state.selectedNodeId = null;
      renderGraph();
      renderInspector();
    }
  });

  // Artifacts downloads
  $('ff-artifacts').addEventListener('click', (e) => {
    const bundle = state.activeBundle;
    if (!bundle) return;
    const fileBtn = e.target.closest('[data-bundle-file]');
    if (fileBtn) {
      const file = bundle.files?.[Number(fileBtn.dataset.bundleFile)];
      if (file) {
        downloadTextFile(file.text, file.name, `${file.mime};charset=utf-8`);
        setStatus($('ff-receipt-status'), `Downloaded local export ${file.name}.`, 'ok');
      }
      return;
    }
    if (e.target.closest('[data-download-bundle]')) {
      exportJsonFile(bundle, `${state.workflow.id}-bundle.json`);
      setStatus($('ff-receipt-status'), 'Downloaded consolidated bundle JSON. Consolidated outputs are generated only in this browser tab.', 'ok');
    }
  });
  $('btn-download-receipt').addEventListener('click', () => {
    if (!state.run.receipt) return;
    exportJsonFile(state.run.receipt, `${state.workflow.id}-flow-receipt.json`);
    setStatus($('ff-receipt-status'), 'Downloaded execution receipt JSON (per-stage telemetry, transfers, approvals, network boundary and provenance; no document bytes).', 'ok');
  });

  // AI drafting
  $('btn-ai-generate').addEventListener('click', () => { generateAiDraft(); });
  $('btn-ai-apply').addEventListener('click', applyAiDraft);
  $('btn-ai-reject').addEventListener('click', rejectAiDraft);
}

/* ---------------- Render all & init ---------------- */

function renderAll() {
  syncTemplateSelect();
  $('ff-workflow-name').value = state.workflow.name;
  renderPalette();
  renderGraph();
  renderInspector();
  renderInputPanel();
  renderRunPanel();
  computeValidation();
  updateValidationDom();
  renderReceipt(state.run.result);
  renderGroundTruthCheck(state.run.result);
  renderContracts();
}

window.addEventListener('error', (e) => {
  if (e.message) setEngineStatus(`Unexpected error: ${e.message}`, 'error');
});
window.addEventListener('unhandledrejection', (e) => {
  const msg = e.reason instanceof Error ? e.reason.message : String(e.reason);
  setEngineStatus(`Unexpected async error: ${msg}`, 'error');
});

window.__flowFoundry = {
  state,
  getWorkflow: () => state.workflow,
  getReceipt: () => state.run.receipt,
  getResult: () => state.run.result,
  getGroundTruthCheck: () => state.lastGroundTruthCheck,
  validate: () => validateWorkflow(state.workflow, { capabilities: CAPABILITY_MAP, mode: 'full' }),
  addNode,
  removeNode: deleteSelectedNode,
  connectPorts: (from, to) => attemptConnect(from, to),
  removeEdge,
  selectNode,
  resetRun: resetRunState,
  loadTemplate,
  bindFixture,
  loadFreshFixture: async () => {
    const { nodeId } = currentBinding();
    const ok = await bindFixture(nodeId, 'fresh-2026-q3', { silent: true });
    resetRunState();
    renderAll();
    return ok;
  },
  run: runWorkflow,
  cancel: cancelRun,
  approve: approvePending,
  reject: rejectPending,
  exportWorkflowObject: () => exportWorkflow(state.workflow, { sampleFixtures: sampleFixturesForExport() }),
  makeAiCandidateTemplate,
  capabilityCatalog: () => listCapabilities().map((c) => ({ id: c.id, version: c.version, integrity: c.integrity.digest })),
};

async function init() {
  wireEvents();
  renderPalette();
  renderContracts();
  try {
    $('ff-workflow-name').value = state.workflow.name;
    await bindFixture('input-docs', 'ap-2026-q2', { silent: true });
    renderAll();
    setStatus($('ff-input-status'), 'Bound Synthetic AP packet — Spring/Q2 2026 (5 PDFs) to input-docs. Synthetic same-origin fixture; replace with local files for fresh replay.', 'ok');
    setStatus($('ff-status'), 'Flagship AP template loaded with synthetic fixture and independent ground truth. Validate or edit the graph, then press Run workflow. Human approval will pause execution.', 'ok');
    setEngineStatus(`Flow Foundry ready. Typed DAG patchbay loaded with ${CAPABILITIES.length} versioned capability contracts; workflow data egress 0 B; no AI inference during execution.`, 'ok');
  } catch (err) {
    renderAll();
    const msg = err instanceof Error ? err.message : String(err);
    setEngineStatus(`Flow Foundry initialized with error: ${msg}`, 'error');
    setStatus($('ff-input-status'), `Fixture load failed: ${msg}. You can bind local files or reload.`, 'error');
  }
}

init();


/* ---------------- First-run guided onboarding ---------------- */
function flowWaitForStatus(target, timeoutMs = 45000) {
  return waitForCondition(() => window.__flowFoundry?.state?.run?.status === target, { timeoutMs });
}
setupOnboarding({
  key: 'flow-foundry',
  onStart: async (ob) => {
    let ff = window.__flowFoundry;
    if (!ff) throw new Error('Flow Foundry is still starting.');
    const binding = ff.state.inputs?.['input-docs'];
    if (ff.state.workflow.id !== 'ap-reconciliation' || !binding || binding.files.length !== 5) {
      await ff.loadTemplate('ap-reconciliation');
      ff = window.__flowFoundry;
    }
    ob.setStatus('Running the workflow locally. It will pause at the human verification checkpoint…');
    document.getElementById('btn-run')?.click();
    await flowWaitForStatus('awaiting-approval', 30000);
    ob.setStatus('Paused at human verification. The guided demo will approve the synthetic packet so the remaining stages can run.', 'warn');
    await new Promise((resolve) => setTimeout(resolve, 450));
    const confirm = document.getElementById('ff-approval-confirm');
    if (confirm && !confirm.checked) {
      confirm.click();
      confirm.dispatchEvent(new Event('change', { bubbles: true }));
    }
    document.getElementById('btn-approve-resume')?.click();
    await flowWaitForStatus('succeeded', 45000);
    const result = ff.getResult();
    const receipt = result.receipt;
    const recon = result.artifacts.get('reconcile')?.report;
    const compare = result.artifacts.get('exceptions')?.report;
    const sql = result.artifacts.get('sql')?.table;
    const bundle = result.artifacts.get('export')?.bundle;
    const gt = ff.state.lastGroundTruthCheck;
    const counts = recon?.summary || {};
    ob.setStatus('Workflow succeeded locally with human approval recorded.', 'ok');
    ob.setResult(`<p><strong>What happened:</strong> the workflow ran ${receipt.nodes.length} typed stages across ${receipt.transfers.length} connections and finished with status <strong>${receipt.status}</strong>. Five synthetic documents entered the graph; Paper Signal extracted invoice/PO fields; execution paused at the amber <strong>Human approval</strong> node; once approved, AgentForge reconciled exact cents and split the results into exception-report and Local Audit Desk SQL branches; the export stage merged them into a consolidated bundle.</p><p><strong>What the outputs show:</strong> reconciliation processed <strong>${counts.processed ?? '—'}</strong> invoices with <strong>${counts.cntExact ?? '—'}</strong> exact matches, <strong>${counts.cntVarFlag ?? '—'}</strong> variance flags and <strong>${counts.cntUnmatched ?? '—'}</strong> unmatched; the exception branch found <strong>${compare?.count ?? 0}</strong> exception(s); the SQL branch returned <strong>${sql?.rowCount ?? 0}</strong> vendor row(s); export bundle files: <strong>${(bundle?.files || []).map((f) => f.name).join(', ')}</strong>. Independent synthetic ground truth: <strong>${gt?.overallOk ? 'PASS (' + (gt.checks?.length || 0) + ' checks)' : 'not passed'}</strong>.</p><p><strong>What the receipt proves:</strong> workflow data egress is <strong>${receipt.network.workflowDataEgressBytes} B</strong>, inference calls <strong>${receipt.inference.calls}</strong> (cost ${receipt.inference.costMicros} µUSD), and same-origin initialization assets are listed separately (${receipt.network.initializationAssetDownloads.length} item(s)). Passing ground truth means the pipeline followed its rules on fictional documents — not that a real invoice should be paid.</p>`);
  },
  onVariant: async (ob) => {
    const ff = window.__flowFoundry;
    ob.setStatus('Loading and running the TerraScope → Local Audit SQL template locally…');
    await ff.loadTemplate('spatial-coverage-audit');
    document.getElementById('btn-run')?.click();
    await flowWaitForStatus('succeeded', 45000);
    const result = ff.getResult();
    const cls = result.artifacts.get('classify')?.table;
    const sql = result.artifacts.get('audit-sql')?.table;
    const gt = ff.state.lastGroundTruthCheck;
    const rows = (sql?.rows || []).map((r) => `<code>${r.zone_name}: ${r.point_count} points / value ${r.total_value}</code>`).join(' · ');
    ob.setVariantStatus('Spatial workflow succeeded with matching TerraScope and SQL ground truth.', 'ok');
    ob.setVariantResult(`<p><strong>What changed:</strong> the same execution engine ran a completely different graph — 4 nodes with typed transfers <code>${result.receipt.transfers.map((t) => t.type).join(' → ')}</code>. TerraScope classified ${cls?.rows?.length ?? 0} points into four zones (${cls?.summary?.matchedCount ?? '—'} matched, ${cls?.summary?.unmatchedCount ?? '—'} unmatched), then Local Audit Desk SQL summarised the table into <strong>${sql?.rows?.length ?? 0}</strong> rows: ${rows}. Ground truth: <strong>${gt?.overallOk ? 'PASS' : 'not passed'}</strong>, data egress ${result.receipt.network.workflowDataEgressBytes} B. This is the ecosystem in miniature: separate labs, shared typed contracts.</p>`);
  },
});
