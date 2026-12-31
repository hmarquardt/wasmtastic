/**
 * WT-007 Flow Foundry — portable workflow definition, templates and strict DAG
 * validation. Workflows contain capability references, parameters, typed
 * connections and required-input descriptors only; document bytes, OCR text
 * and user filenames never enter the portable definition by default.
 */
import {
  CAPABILITIES,
  CAPABILITY_MAP,
  MAX_EDGES,
  MAX_NODES,
  WORKFLOW_SCHEMA,
  defaultParams,
  getCapability,
  getPort,
  portsCompatible,
  validateParams,
  PORT_TYPES,
} from './contracts.js';

export { WORKFLOW_SCHEMA };
export const WORKFLOW_VERSION = '1.0.0';
export const INPUT_CAPABILITY = 'wt/flow.documents-input@1.0.0';
export const SETTINGS_DEFAULTS = Object.freeze({ maxDurationMs: 60000, failurePolicy: 'fail-fast' });

const clone = (v) => JSON.parse(JSON.stringify(v));
const isPlainObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const NODE_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const EDGE_ID_RE = /^[a-z][a-z0-9_-]{0,47}$/;
const WORKFLOW_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const ALLOWED_TOP_KEYS = new Set(['schema', 'id', 'name', 'description', 'version', 'createdWith', 'createdAt', 'capabilities', 'requiredInputs', 'nodes', 'edges', 'settings']);
const ALLOWED_NODE_KEYS = new Set(['id', 'capability', 'params', 'position', 'label']);
const ALLOWED_EDGE_KEYS = new Set(['id', 'from', 'to']);
const ALLOWED_SETTINGS_KEYS = new Set(['maxDurationMs', 'failurePolicy']);
const ALLOWED_REQUIRED_INPUT_KEYS = new Set(['nodeId', 'portId', 'type', 'multiple', 'accept', 'sampleFixtureId']);
const CREATED_MODES = new Set(['manual', 'example', 'ai-assisted', 'imported']);

export const ACCEPTED_INPUT_MIMES = Object.freeze(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
export const ACCEPTED_INPUT_EXTENSIONS = Object.freeze(['.pdf', '.png', '.jpg', '.jpeg', '.webp']);

export function createNode(capabilityId, { id, position = { x: 40, y: 260 }, params = null, label = '' } = {}) {
  const cap = getCapability(capabilityId);
  if (!cap) throw new Error(`Unknown capability "${capabilityId}".`);
  return {
    id: id || `${cap.shortTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Math.random().toString(36).slice(2, 6)}`,
    capability: capabilityId,
    params: params ? clone(params) : defaultParams(capabilityId),
    position: { x: Math.round(position.x), y: Math.round(position.y) },
    ...(label ? { label } : {}),
  };
}

function makeEdge(id, fromNode, fromPort, toNode, toPort) {
  return { id, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort } };
}

export function createApWorkflow() {
  const nodes = [
    createNode('wt/flow.documents-input@1.0.0', { id: 'input-docs', position: { x: 14, y: 290 }, label: 'Import invoice & PO documents' }),
    createNode('wt/papersignal.extract-documents@1.0.0', { id: 'extract', position: { x: 184, y: 290 } }),
    createNode('wt/flow.human-approval@1.0.0', { id: 'approval', position: { x: 354, y: 290 } }),
    createNode('wt/agentforge.normalize-records@1.0.0', { id: 'normalize', position: { x: 524, y: 290 } }),
    createNode('wt/agentforge.reconcile@1.0.0', { id: 'reconcile', position: { x: 694, y: 290 } }),
    createNode('wt/agentforge.exception-report@1.0.0', { id: 'exceptions', position: { x: 864, y: 100 } }),
    createNode('wt/localaudit.sql-report@1.0.0', { id: 'sql', position: { x: 864, y: 470 } }),
    createNode('wt/flow.export-consolidated@1.0.0', { id: 'export', position: { x: 1204, y: 290 } }),
  ];
  const edges = [
    makeEdge('e-input-extract', 'input-docs', 'documents', 'extract', 'documents'),
    makeEdge('e-extract-approval', 'extract', 'documents', 'approval', 'documents'),
    makeEdge('e-approval-normalize', 'approval', 'records', 'normalize', 'records'),
    makeEdge('e-normalize-inv', 'normalize', 'invoices-csv', 'reconcile', 'invoices-csv'),
    makeEdge('e-normalize-po', 'normalize', 'purchase-orders-csv', 'reconcile', 'purchase-orders-csv'),
    makeEdge('e-reconcile-exceptions', 'reconcile', 'exceptions', 'exceptions', 'exceptions'),
    makeEdge('e-reconcile-sql', 'reconcile', 'report', 'sql', 'report'),
    makeEdge('e-exceptions-export', 'exceptions', 'report', 'export', 'exceptions'),
    makeEdge('e-sql-export', 'sql', 'table', 'export', 'analysis'),
    makeEdge('e-reconcile-export', 'reconcile', 'report', 'export', 'reconciliation'),
  ];
  return {
    schema: WORKFLOW_SCHEMA,
    id: 'ap-reconciliation',
    name: 'Accounts Payable — Invoice & PO Reconciliation',
    description: 'Import PDF invoice and purchase-order documents, extract fields locally with Paper Signal, pause for human verification, normalize approved records with AgentForge, reconcile against purchase orders, branch into exception reporting and DuckDB SQL analysis, then consolidate exports.',
    version: WORKFLOW_VERSION,
    createdWith: { mode: 'example', model: null },
    nodes,
    edges,
    settings: { ...SETTINGS_DEFAULTS },
  };
}

export function createScanWorkflow() {
  const nodes = [
    createNode('wt/flow.documents-input@1.0.0', { id: 'input-scan', position: { x: 80, y: 240 }, label: 'Import scanned image documents' }),
    createNode('wt/pixelfoundry.preprocess-images@1.0.0', { id: 'preprocess', position: { x: 330, y: 240 } }),
    createNode('wt/papersignal.extract-documents@1.0.0', { id: 'extract', position: { x: 580, y: 240 } }),
    createNode('wt/flow.human-approval@1.0.0', { id: 'approval', position: { x: 830, y: 240 } }),
    createNode('wt/flow.export-records@1.0.0', { id: 'export-records', position: { x: 1080, y: 240 } }),
  ];
  const edges = [
    makeEdge('e-input-pixel', 'input-scan', 'documents', 'preprocess', 'documents'),
    makeEdge('e-pixel-extract', 'preprocess', 'documents', 'extract', 'documents'),
    makeEdge('e-extract-approval', 'extract', 'documents', 'approval', 'documents'),
    makeEdge('e-approval-export', 'approval', 'records', 'export-records', 'records'),
  ];
  return {
    schema: WORKFLOW_SCHEMA,
    id: 'scan-prep-extract',
    name: 'Scan Prep — Pixel Foundry → Paper Signal OCR',
    description: 'Preprocess a scanned invoice image with Pixel Foundry (Photon WASM contrast/brightness), extract fields locally with Paper Signal OCR, review/approve, and export approved records.',
    version: WORKFLOW_VERSION,
    createdWith: { mode: 'example', model: null },
    nodes,
    edges,
    settings: { ...SETTINGS_DEFAULTS },
  };
}

export function createSpatialAnalysisWorkflow() {
  const nodes = [
    createNode('wt/flow.spatial-input@1.0.0', { id: 'spatial-input', position: { x: 40, y: 260 }, label: 'Load synthetic spatial packet' }),
    createNode('wt/terrascope.classify-points@1.0.0', { id: 'classify', position: { x: 280, y: 260 } }),
    createNode('wt/localaudit.sql-query@1.0.0', { id: 'audit-sql', position: { x: 520, y: 260 } }),
    createNode('wt/flow.export-analysis@1.0.0', { id: 'export', position: { x: 760, y: 260 }, params: { bundleLabel: 'service-territory-audit', includeCsv: true } }),
  ];
  const edges = [
    makeEdge('e-input-classify', 'spatial-input', 'dataset', 'classify', 'dataset'),
    makeEdge('e-classify-sql', 'classify', 'table', 'audit-sql', 'table'),
    makeEdge('e-sql-export', 'audit-sql', 'table', 'export', 'table'),
  ];
  return {
    schema: WORKFLOW_SCHEMA,
    id: 'spatial-coverage-audit',
    name: 'Spatial Coverage — TerraScope → Local Audit SQL',
    description: 'Load a synthetic TerraScope spatial packet, classify customer points into service territories with DuckDB Spatial, summarize zone counts and totals through Local Audit Desk read-only SQL, and export a deterministic JSON/CSV analysis bundle.',
    version: WORKFLOW_VERSION,
    createdWith: { mode: 'example', model: null },
    nodes,
    edges,
    settings: { ...SETTINGS_DEFAULTS },
  };
}

export const WORKFLOW_TEMPLATES = Object.freeze([
  {
    id: 'ap-reconciliation',
    title: 'Accounts Payable — Invoice & PO Reconciliation',
    short: 'Flagship AP packet',
    fixtureId: 'ap-2026-q2',
    fixtureLabel: 'Synthetic AP packet (5 PDFs: 3 invoices + 2 POs)',
    create: createApWorkflow,
  },
  {
    id: 'scan-prep-extract',
    title: 'Scan Prep — Pixel Foundry → Paper Signal OCR',
    short: 'Scan prep + OCR',
    fixtureId: 'scan-invoice',
    fixtureLabel: 'Synthetic scanned invoice (PNG + ONNX OCR)',
    create: createScanWorkflow,
  },
  {
    id: 'spatial-coverage-audit',
    title: 'Spatial Coverage — TerraScope → Local Audit SQL',
    short: 'Spatial coverage + SQL',
    fixtureId: 'spatial-service-territory',
    fixtureLabel: 'Synthetic service territory packet (4 territories + 26 customers)',
    create: createSpatialAnalysisWorkflow,
  },
]);

export function cloneWorkflow(workflow) {
  return JSON.parse(JSON.stringify(workflow));
}

export function getInputNodes(workflow) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  return nodes.filter((n) => n.capability === INPUT_CAPABILITY);
}

export function derivedRequiredInputs(workflow, { sampleFixtures = null } = {}) {
  const out = [];
  for (const node of getInputNodes(workflow)) {
    const cap = getCapability(node.capability);
    if (!cap) continue;
    const port = getPort(cap, 'output', 'documents');
    const entry = {
      nodeId: node.id,
      portId: 'documents',
      type: port?.type || 'document-batch',
      multiple: true,
      accept: [...ACCEPTED_INPUT_EXTENSIONS],
    };
    const fixtureId = sampleFixtures && typeof sampleFixtures === 'object' ? sampleFixtures[node.id] : null;
    if (typeof fixtureId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(fixtureId)) entry.sampleFixtureId = fixtureId;
    out.push(entry);
  }
  return out;
}

/**
 * Export a portable workflow definition. Never embeds document bytes, user
 * filenames, OCR text, extracted values or outputs. `sampleFixtures` may map
 * input node ids to bundled synthetic fixture ids (metadata only).
 */
export function exportWorkflow(workflow, { sampleFixtures = null } = {}) {
  const wf = cloneWorkflow(workflow);
  const ids = new Set();
  const capabilities = [];
  for (const node of wf.nodes || []) {
    if (!ids.has(node.capability)) {
      ids.add(node.capability);
      const cap = getCapability(node.capability);
      if (cap) capabilities.push({ id: cap.id, version: cap.version, integrity: cap.integrity.digest, sourceLab: cap.sourceLab });
    }
  }
  return {
    schema: WORKFLOW_SCHEMA,
    id: wf.id,
    name: wf.name,
    description: wf.description || '',
    version: wf.version || WORKFLOW_VERSION,
    createdWith: wf.createdWith || { mode: 'manual', model: null },
    ...(wf.createdAt ? { createdAt: wf.createdAt } : {}),
    capabilities,
    requiredInputs: derivedRequiredInputs(wf, { sampleFixtures }),
    nodes: wf.nodes,
    edges: wf.edges,
    settings: { ...SETTINGS_DEFAULTS, ...(wf.settings || {}) },
  };
}

export function topologicalOrder(nodes, edges, capabilities = CAPABILITY_MAP) {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (!indeg.has(e.to.node) || !indeg.has(e.from.node)) continue;
    adj.get(e.from.node).push(e.to.node);
    indeg.set(e.to.node, (indeg.get(e.to.node) || 0) + 1);
  }
  const ready = nodes.filter((n) => (indeg.get(n.id) || 0) === 0).map((n) => n.id);
  ready.sort((a, b) => (index.get(a) ?? 0) - (index.get(b) ?? 0));
  const order = [];
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    for (const target of adj.get(id) || []) {
      indeg.set(target, indeg.get(target) - 1);
      if (indeg.get(target) === 0) {
        // Insert preserving original node array order for deterministic scheduling.
        let pos = ready.findIndex((r) => (index.get(r) ?? 0) > (index.get(target) ?? 0));
        if (pos < 0) pos = ready.length;
        ready.splice(pos, 0, target);
      }
    }
  }
  return {
    order,
    cycleNodes: order.length === nodes.length ? [] : nodes.map((n) => n.id).filter((id) => !order.includes(id)),
  };
}

function validateEdgeShape(e, index, errors, label = 'edge') {
  const el = `${label}[${index}]`;
  if (!isPlainObj(e)) { errors.push(`${el} must be an object.`); return false; }
  for (const key of Object.keys(e)) if (!ALLOWED_EDGE_KEYS.has(key)) errors.push(`${el}: unknown field "${key}".`);
  let ok = true;
  if (typeof e.id !== 'string' || !EDGE_ID_RE.test(e.id)) { errors.push(`${el}.id must be lowercase identifier (max 48).`); ok = false; }
  for (const end of ['from', 'to']) {
    if (!isPlainObj(e[end]) || Object.keys(e[end]).some((k) => !['node', 'port'].includes(k))) {
      errors.push(`${el}.${end} must be an object with node and port.`);
      ok = false;
    } else {
      if (typeof e[end].node !== 'string' || !e[end].node) { errors.push(`${el}.${end}.node is required.`); ok = false; }
      if (typeof e[end].port !== 'string' || !e[end].port) { errors.push(`${el}.${end}.port is required.`); ok = false; }
    }
  }
  return ok;
}

export function validateWorkflow(raw, { capabilities = CAPABILITY_MAP, mode = 'full' } = {}) {
  const errors = [];
  const warnings = [];
  if (!isPlainObj(raw)) return { ok: false, errors: ['Workflow must be a JSON object.'], warnings, workflow: null, order: [] };
  for (const key of Object.keys(raw)) if (!ALLOWED_TOP_KEYS.has(key)) errors.push(`Workflow has unknown field "${key}".`);
  if (raw.schema !== WORKFLOW_SCHEMA) errors.push(`Unsupported workflow schema ${JSON.stringify(raw.schema)} (expected ${WORKFLOW_SCHEMA}).`);
  if (typeof raw.id !== 'string' || !WORKFLOW_ID_RE.test(raw.id)) errors.push('Workflow id must be lowercase letters/numbers/hyphens (max 64).');
  if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 120) errors.push('Workflow name must be 1..120 characters.');
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 800)) errors.push('Workflow description must be a string (max 800 chars).');
  if (raw.version !== undefined && (typeof raw.version !== 'string' || !SEMVER_RE.test(raw.version))) errors.push('Workflow version must be semver x.y.z.');
  if (raw.createdWith !== undefined) {
    if (!isPlainObj(raw.createdWith)) errors.push('createdWith must be an object.');
    else {
      for (const key of Object.keys(raw.createdWith)) if (!['mode', 'model'].includes(key)) errors.push(`createdWith: unknown field "${key}".`);
      if (!CREATED_MODES.has(raw.createdWith.mode)) errors.push('createdWith.mode is invalid.');
      if (raw.createdWith.model !== null && raw.createdWith.model !== undefined && typeof raw.createdWith.model !== 'string') errors.push('createdWith.model must be a string or null.');
    }
  }
  if (raw.createdAt !== undefined && (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt)))) errors.push('createdAt must be an ISO timestamp.');

  const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  if (!Array.isArray(raw.nodes) || nodes.length === 0) errors.push('Workflow must contain at least one node.');
  if (nodes.length > MAX_NODES) errors.push(`Workflow has ${nodes.length} nodes; maximum is ${MAX_NODES}.`);
  const nodeMap = new Map();
  const nodeIndex = new Map();
  nodes.forEach((node, i) => {
    const nl = `nodes[${i}]`;
    if (!isPlainObj(node)) { errors.push(`${nl} must be an object.`); return; }
    for (const key of Object.keys(node)) if (!ALLOWED_NODE_KEYS.has(key)) errors.push(`${nl}: unknown field "${key}".`);
    if (typeof node.id !== 'string' || !NODE_ID_RE.test(node.id)) errors.push(`${nl}.id must be lowercase letters/numbers/_/- (max 32).`);
    else if (nodeMap.has(node.id)) errors.push(`${nl}.id "${node.id}" is duplicated.`);
    if (typeof node.label !== 'undefined' && (typeof node.label !== 'string' || node.label.length > 80)) errors.push(`${nl}.label must be ≤ 80 chars.`);
    const cap = typeof node.capability === 'string' ? capabilities[node.capability] : null;
    if (typeof node.capability !== 'string') errors.push(`${nl}.capability must be a capability identifier.`);
    else if (!cap) errors.push(`Unavailable capability "${node.capability}" on node "${node.id || '?'}".`);
    if (cap) {
      const pv = validateParams(cap, node.params);
      if (!pv.ok) errors.push(...pv.errors.map((e) => `${nl} (${node.id || cap.id}): ${e}`));
    }
    if (!isPlainObj(node.position) || !Number.isFinite(node.position.x) || !Number.isFinite(node.position.y) || node.position.x < 0 || node.position.y < 0 || node.position.x > 4000 || node.position.y > 4000) {
      errors.push(`${nl}.position must be {x,y} within 0..4000.`);
    }
    if (typeof node.id === 'string' && !nodeMap.has(node.id)) {
      nodeMap.set(node.id, { node, cap });
      nodeIndex.set(node.id, i);
    }
  });

  if (raw.capabilities !== undefined) {
    if (!Array.isArray(raw.capabilities)) errors.push('capabilities must be an array when present.');
    else {
      const declared = new Map();
      raw.capabilities.forEach((dep, i) => {
        if (!isPlainObj(dep)) { errors.push(`capabilities[${i}] must be an object.`); return; }
        for (const key of Object.keys(dep)) if (!['id', 'version', 'integrity', 'sourceLab'].includes(key)) errors.push(`capabilities[${i}]: unknown field "${key}".`);
        if (typeof dep.id !== 'string' || !capabilities[dep.id]) { errors.push(`capabilities[${i}]: unavailable capability ${JSON.stringify(dep.id)}.`); return; }
        const cap = capabilities[dep.id];
        if (dep.version !== cap.version) errors.push(`capabilities[${i}]: version ${JSON.stringify(dep.version)} does not match available ${cap.version}.`);
        if (dep.integrity !== cap.integrity.digest) errors.push(`capabilities[${i}]: artifact integrity mismatch for ${dep.id} (expected current digest).`);
        if (declared.has(dep.id)) errors.push(`capabilities[${i}]: duplicate dependency ${dep.id}.`);
        declared.set(dep.id, dep);
      });
      for (const { node } of nodeMap.values()) {
        if (typeof node.capability === 'string' && capabilities[node.capability] && !declared.has(node.capability)) {
          errors.push(`capabilities is missing dependency entry for node "${node.id}" (${node.capability}).`);
        }
      }
    }
  }

  const edges = Array.isArray(raw.edges) ? raw.edges : [];
  if (!Array.isArray(raw.edges)) errors.push('Workflow.edges must be an array.');
  if (edges.length > MAX_EDGES) errors.push(`Workflow has ${edges.length} edges; maximum is ${MAX_EDGES}.`);
  const edgeIds = new Set();
  const incoming = new Map();
  const seenConnections = new Set();
  edges.forEach((e, i) => {
    if (!validateEdgeShape(e, i, errors)) return;
    if (edgeIds.has(e.id)) errors.push(`edges[${i}].id "${e.id}" is duplicated.`);
    edgeIds.add(e.id);
    const src = nodeMap.get(e.from.node);
    const dst = nodeMap.get(e.to.node);
    if (!src) errors.push(`edges[${i}] references missing source node "${e.from.node}".`);
    if (!dst) errors.push(`edges[${i}] references missing target node "${e.to.node}".`);
    if (!src || !dst || !src.cap || !dst.cap) return;
    const fromPort = getPort(src.cap, 'output', e.from.port);
    const toPort = getPort(dst.cap, 'input', e.to.port);
    if (!fromPort) { errors.push(`edges[${i}]: node "${e.from.node}" has no output port "${e.from.port}".`); return; }
    if (!toPort) { errors.push(`edges[${i}]: node "${e.to.node}" has no input port "${e.to.port}".`); return; }
    if (!portsCompatible(fromPort.type, toPort.type)) {
      errors.push(`Incompatible connection on ${e.from.node}.${e.from.port} (${fromPort.type}) → ${e.to.node}.${e.to.port} (${toPort.type}).`);
      return;
    }
    if (e.from.node === e.to.node) errors.push(`Connection on node "${e.from.node}" creates a cycle.`);
    const connKey = `${e.from.node}.${e.from.port}->${e.to.node}.${e.to.port}`;
    if (seenConnections.has(connKey)) errors.push(`Duplicate connection ${connKey}.`);
    seenConnections.add(connKey);
    if (incoming.has(`${e.to.node}.${e.to.port}`)) errors.push(`Input port "${e.to.node}.${e.to.port}" already has an incoming connection.`);
    else incoming.set(`${e.to.node}.${e.to.port}`, e);
  });

  // Full runnable validation requires every required input to be connected.
  if (mode === 'full') {
    for (const { node, cap } of nodeMap.values()) {
      if (!cap) continue;
      for (const input of cap.inputs) {
        if (input.required && !incoming.has(`${node.id}.${input.id}`)) {
          errors.push(`Required input "${node.id}.${input.id}" (${input.type}) is not connected.`);
        }
      }
    }
  } else {
    for (const { node, cap } of nodeMap.values()) {
      if (!cap) continue;
      for (const input of cap.inputs) {
        if (input.required && !incoming.has(`${node.id}.${input.id}`)) warnings.push(`Input "${node.id}.${input.id}" is not connected yet.`);
      }
    }
  }

  let settings = { ...SETTINGS_DEFAULTS };
  if (raw.settings !== undefined) {
    if (!isPlainObj(raw.settings)) errors.push('settings must be an object.');
    else {
      for (const key of Object.keys(raw.settings)) if (!ALLOWED_SETTINGS_KEYS.has(key)) errors.push(`settings: unknown field "${key}".`);
      if (raw.settings.maxDurationMs !== undefined) {
        if (!Number.isInteger(raw.settings.maxDurationMs) || raw.settings.maxDurationMs < 1000 || raw.settings.maxDurationMs > 300000) {
          errors.push('settings.maxDurationMs must be an integer 1000..300000.');
        } else settings.maxDurationMs = raw.settings.maxDurationMs;
      }
      if (raw.settings.failurePolicy !== undefined) {
        if (!['fail-fast', 'continue-independent'].includes(raw.settings.failurePolicy)) errors.push('settings.failurePolicy must be fail-fast or continue-independent.');
        else settings.failurePolicy = raw.settings.failurePolicy;
      }
    }
  }

  if (raw.requiredInputs !== undefined) {
    if (!Array.isArray(raw.requiredInputs)) errors.push('requiredInputs must be an array when present.');
    else {
      const expected = new Set(getInputNodes(raw).map((n) => n.id));
      const seenNodes = new Set();
      raw.requiredInputs.forEach((req, i) => {
        const rl = `requiredInputs[${i}]`;
        if (!isPlainObj(req)) { errors.push(`${rl} must be an object.`); return; }
        for (const key of Object.keys(req)) if (!ALLOWED_REQUIRED_INPUT_KEYS.has(key)) errors.push(`${rl}: unknown field "${key}".`);
        if (typeof req.nodeId !== 'string' || !nodeMap.has(req.nodeId)) { errors.push(`${rl}: nodeId must reference an input node.`); return; }
        if (!expected.has(req.nodeId)) errors.push(`${rl}: node "${req.nodeId}" is not a documents-input node.`);
        if (req.portId !== 'documents') errors.push(`${rl}.portId must be "documents".`);
        if (req.type !== 'document-batch') errors.push(`${rl}.type must be "document-batch".`);
        if (typeof req.multiple !== 'boolean') errors.push(`${rl}.multiple must be boolean.`);
        if (!Array.isArray(req.accept) || req.accept.some((x) => typeof x !== 'string' || x.length > 10 || !x.startsWith('.'))) errors.push(`${rl}.accept must be an array of extensions.`);
        if (req.sampleFixtureId !== undefined && (typeof req.sampleFixtureId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(req.sampleFixtureId))) errors.push(`${rl}.sampleFixtureId is invalid.`);
        if (seenNodes.has(req.nodeId)) errors.push(`${rl}: duplicate entry for node "${req.nodeId}".`);
        seenNodes.add(req.nodeId);
      });
      for (const id of expected) if (!seenNodes.has(id)) errors.push(`requiredInputs is missing input node "${id}".`);
    }
  }

  const topo = topologicalOrder(nodes.filter((n) => n && typeof n.id === 'string'), edges.filter((e) => e && e.from?.node && e.to?.node), capabilities);
  if (topo.cycleNodes.length && errors.length === 0) errors.push(`Workflow graph contains a cycle involving: ${topo.cycleNodes.join(', ')}.`);
  if (topo.cycleNodes.length && !errors.some((e) => e.toLowerCase().includes('cycle'))) {
    errors.push(`Workflow graph contains a cycle involving: ${topo.cycleNodes.join(', ')}.`);
  }

  if (errors.length) return { ok: false, errors, warnings, workflow: null, order: [] };
  const normalized = {
    schema: WORKFLOW_SCHEMA,
    id: raw.id,
    name: raw.name.trim(),
    description: (raw.description || '').trim(),
    version: raw.version || WORKFLOW_VERSION,
    createdWith: raw.createdWith ? { mode: raw.createdWith.mode, model: raw.createdWith.model ?? null } : { mode: 'manual', model: null },
    ...(raw.createdAt ? { createdAt: raw.createdAt } : {}),
    nodes: nodes.map((n) => ({
      id: n.id,
      capability: n.capability,
      params: clone(n.params),
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
      ...(n.label ? { label: n.label.trim() } : {}),
    })),
    edges: edges.map((e) => ({ id: e.id, from: { ...e.from }, to: { ...e.to } })),
    settings,
  };
  if (raw.capabilities) normalized.capabilities = clone(raw.capabilities);
  if (raw.requiredInputs) normalized.requiredInputs = clone(raw.requiredInputs);
  return { ok: true, errors: [], warnings, workflow: normalized, order: topo.order };
}

export function parseWorkflow(raw, opts = {}) {
  return validateWorkflow(raw, opts);
}

function reachable(startId, targetId, edges) {
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from.node)) adj.set(e.from.node, []);
    adj.get(e.from.node).push(e.to.node);
  }
  const stack = [startId];
  const seen = new Set([startId]);
  while (stack.length) {
    const cur = stack.pop();
    if (cur === targetId) return true;
    for (const nxt of adj.get(cur) || []) if (!seen.has(nxt)) { seen.add(nxt); stack.push(nxt); }
  }
  return false;
}

export function canConnect(workflow, from, to, { capabilities = CAPABILITY_MAP } = {}) {
  const errors = [];
  if (!isPlainObj(from) || !isPlainObj(to)) return { ok: false, errors: ['Connection endpoints must be objects.'] };
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  const edges = Array.isArray(workflow?.edges) ? workflow.edges : [];
  const srcNode = nodes.find((n) => n.id === from.node);
  const dstNode = nodes.find((n) => n.id === to.node);
  if (!srcNode) errors.push(`Source node "${from.node}" does not exist.`);
  if (!dstNode) errors.push(`Target node "${to.node}" does not exist.`);
  if (!srcNode || !dstNode) return { ok: false, errors };
  const srcCap = capabilities[srcNode.capability];
  const dstCap = capabilities[dstNode.capability];
  if (!srcCap) errors.push(`Source capability unavailable: ${srcNode.capability}.`);
  if (!dstCap) errors.push(`Target capability unavailable: ${dstNode.capability}.`);
  if (!srcCap || !dstCap) return { ok: false, errors };
  const outPort = getPort(srcCap, 'output', from.port);
  const inPort = getPort(dstCap, 'input', to.port);
  if (!outPort) errors.push(`Source port "${from.node}.${from.port}" does not exist.`);
  if (!inPort) errors.push(`Target port "${to.node}.${to.port}" does not exist.`);
  if (!outPort || !inPort) return { ok: false, errors };
  if (!portsCompatible(outPort.type, inPort.type)) {
    errors.push(`Incompatible port types: ${outPort.label} (${outPort.type}) cannot connect to ${inPort.label} (${inPort.type}).`);
  }
  if (from.node === to.node) errors.push('A node cannot connect to itself (cycle).');
  if (edges.some((e) => e.from.node === from.node && e.from.port === from.port && e.to.node === to.node && e.to.port === to.port)) errors.push('That connection already exists.');
  if (edges.some((e) => e.to.node === to.node && e.to.port === to.port)) errors.push(`Input port "${to.node}.${to.port}" is already connected.`);
  if (edges.length >= MAX_EDGES) errors.push(`Edge limit reached (${MAX_EDGES}).`);
  if (reachable(to.node, from.node, edges)) errors.push('This connection would create a cycle.');
  if (errors.length) return { ok: false, errors };
  const usedIds = new Set(edges.map((e) => e.id));
  let n = 1;
  let id = `e-${from.node}-${to.node}-${n}`;
  while (usedIds.has(id)) { n += 1; id = `e-${from.node}-${to.node}-${n}`; }
  return {
    ok: true,
    errors: [],
    edge: { id, from: { node: from.node, port: from.port }, to: { node: to.node, port: to.port } },
  };
}

export function describeNode(node) {
  const cap = getCapability(node.capability);
  return {
    title: node.label || cap?.title || node.capability,
    capability: cap,
    missing: !cap,
  };
}

export function workflowStats(workflow) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  const edges = Array.isArray(workflow?.edges) ? workflow.edges : [];
  const caps = new Set(nodes.map((n) => n.capability));
  return {
    nodeCount: nodes.length,
    edgeCount: edges.length,
    capabilityCount: caps.size,
    inputNodes: getInputNodes(workflow).length,
    categories: new Set(nodes.map((n) => getCapability(n.capability)?.category).filter(Boolean)).size,
  };
}

export function fixtureForWorkflow(workflow) {
  const id = workflow?.id || '';
  if (id === 'ap-reconciliation') return 'ap-2026-q2';
  if (id === 'scan-prep-extract') return 'scan-invoice';
  if (id === 'spatial-coverage-audit') return 'spatial-service-territory';
  return null;
}

export function capabilityListForUi() {
  return CAPABILITIES.map((c) => ({
    id: c.id,
    title: c.title,
    shortTitle: c.shortTitle,
    category: c.category,
    sourceLab: c.sourceLab,
    description: c.description,
    inputs: c.inputs,
    outputs: c.outputs,
    params: c.params,
    limits: c.limits,
    runtime: c.runtime,
    network: c.network,
    integrity: c.integrity,
  }));
}

export const PORT_TYPE_META = PORT_TYPES;
