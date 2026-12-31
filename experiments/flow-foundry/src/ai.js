/**
 * WT-007 Flow Foundry — optional AI workflow authoring helpers.
 * Pure prompt/schema builders and strict local candidate validation. AI
 * candidates are declarative capability graphs only; no code, no document
 * contents, no auto-apply.
 */
import { CAPABILITIES, CAPABILITY_MAP, WORKFLOW_SCHEMA, listCapabilities, validateParams } from './contracts.js';
import { SETTINGS_DEFAULTS, WORKFLOW_VERSION, canConnect, getInputNodes, validateWorkflow } from './workflow.js';

const clone = (v) => JSON.parse(JSON.stringify(v));

export function slugifyWorkflowName(name) {
  const slug = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'ai-workflow';
}

function compactParams(contract) {
  return contract.params.map((p) => {
    const out = { key: p.key, type: p.type, default: p.default };
    if (p.options) out.options = p.options;
    if (p.min !== undefined) out.min = p.min;
    if (p.max !== undefined) out.max = p.max;
    if (p.maxLength !== undefined) out.maxLength = p.maxLength;
    return out;
  });
}

export function buildAiWorkflowSystemPrompt() {
  const caps = listCapabilities().map((c) => ({
    id: c.id,
    title: c.title,
    category: c.category,
    inputs: c.inputs.map((i) => ({ id: i.id, type: i.type, required: i.required !== false })),
    outputs: c.outputs.map((o) => ({ id: o.id, type: o.type })),
    params: compactParams(c),
    limits: c.limits,
  }));
  return [
    'You design deterministic Flow Foundry (WT-007) workflows as declarative DAG JSON. Return only JSON matching the schema; never output JavaScript, code, formulas-as-code, markdown or document contents.',
    `Workflow envelope: schema="${WORKFLOW_SCHEMA}", id (lowercase letters/numbers/hyphens max 64), name, description, version="${WORKFLOW_VERSION}", nodes: [{id (lowercase letters/numbers/_/- max 32), capability, params, position {x 0..4000,y 0..4000}, optional label}], edges: [{id, from:{node,port}, to:{node,port}}], settings optional {maxDurationMs 1000..300000, failurePolicy "fail-fast"|"continue-independent"}.`,
    'Graph rules: directed acyclic graph only; no cycles/self-connections; each input port accepts at most one incoming edge; an output port may fan out to multiple inputs (branching); every required input port must be connected; edge port types must match exactly; parameters must match the capability contract; maximum 24 nodes and 64 edges. Use only these capability identifiers and ports:',
    JSON.stringify(caps),
    'Every workflow that processes documents must start with the documents-input node (wt/flow.documents-input@1.0.0) and use its documents output. Do not invent capability ids, ports, parameters or sample file values. Do not include document bytes, OCR text, extracted field values, user filenames or credentials. Use practical deterministic pipelines: extraction -> human approval -> normalize -> reconcile -> branch/report/analysis -> export. Human approval is required before approved-records-dependent steps. Ask for no code execution; all capabilities are fixed, bounded and local.',
  ].join('\n');
}

export function buildAiWorkflowResponseSchema() {
  return {
    name: 'flow_foundry_workflow_candidate',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'description', 'workflow'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 120 },
        description: { type: 'string', minLength: 5, maxLength: 600 },
        workflow: { type: 'object', additionalProperties: true },
      },
    },
  };
}

export function validateAiWorkflowCandidate(raw, { capabilities = CAPABILITY_MAP, model = null } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['AI candidate must be a JSON object.'], workflow: null, order: [] };
  if (!raw.workflow || typeof raw.workflow !== 'object' || Array.isArray(raw.workflow)) {
    return { ok: false, errors: ['AI candidate must contain a workflow object.'], workflow: null, order: [] };
  }
  const wf = clone(raw.workflow);
  const errors = [];
  if (!wf.id) wf.id = slugifyWorkflowName(raw.name || wf.name);
  if (!wf.name) wf.name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'AI workflow';
  if (!wf.description) wf.description = typeof raw.description === 'string' ? raw.description.slice(0, 800) : 'AI-authored Flow Foundry workflow.';
  if (!wf.schema) wf.schema = WORKFLOW_SCHEMA;
  if (!wf.version) wf.version = WORKFLOW_VERSION;
  if (!wf.createdWith || typeof wf.createdWith !== 'object' || Array.isArray(wf.createdWith)) wf.createdWith = {};
  wf.createdWith = { mode: 'ai-assisted', model };
  wf.createdAt = new Date().toISOString();
  if (!wf.settings) wf.settings = { ...SETTINGS_DEFAULTS };
  // AI candidates never carry sample fixture bindings or input descriptors; those are runtime-owned.
  delete wf.requiredInputs;
  delete wf.capabilities;
  const validated = validateWorkflow(wf, { capabilities, mode: 'full' });
  if (!validated.ok) {
    return { ok: false, errors: validated.errors.slice(0, 14), workflow: null, order: [] };
  }
  // Verify every edge via canConnect as an additional contract guard.
  const empty = { ...validated.workflow, edges: [] };
  for (const edge of validated.workflow.edges) {
    const check = canConnect({ ...empty, edges: [] }, edge.from, edge.to, { capabilities });
    if (!check.ok) errors.push(...check.errors);
  }
  if (errors.length) return { ok: false, errors: errors.slice(0, 14), workflow: null, order: [] };
  return { ok: true, errors: [], workflow: validated.workflow, order: validated.order };
}

export function aiCapabilityCatalog() {
  return CAPABILITIES.map((c) => ({
    id: c.id,
    title: c.title,
    inputs: c.inputs,
    outputs: c.outputs,
    params: c.params.map((p) => ({ key: p.key, type: p.type, default: p.default, ...(p.options ? { options: p.options } : {}) })),
    limits: c.limits,
  }));
}

export function workflowContainsInputNode(workflow) {
  return getInputNodes(workflow).length > 0;
}

export function validateNodeParams(capabilityId, params) {
  const cap = CAPABILITY_MAP[capabilityId];
  if (!cap) return { ok: false, errors: [`Unavailable capability ${capabilityId}.`] };
  return validateParams(cap, params);
}
