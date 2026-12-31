/**
 * WT-007 Flow Foundry — bounded deterministic DAG execution engine.
 *
 * Pure orchestration (no DOM, no arbitrary generated code, no loops/feedback
 * edges). Capability implementations are injected as runners. The engine owns
 * dependency resolution, typed artifact transfer, cancellation, failure
 * propagation, human approval pauses/resume, execution limits, telemetry and
 * provenance receipts.
 */
import {
  CAPABILITY_MAP,
  FLOW_ENGINE_VERSION,
  RECEIPT_SCHEMA,
  validateParams,
} from './contracts.js';
import { topologicalOrder, validateWorkflow } from './workflow.js';

export class FlowRunError extends Error {
  constructor(message, code = 'FLOW_ERROR', nodeId = null, extra = {}) {
    super(message);
    this.name = 'FlowRunError';
    this.code = code;
    this.nodeId = nodeId;
    Object.assign(this, extra);
  }
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v, (_k, val) => (typeof val === 'bigint' ? val.toString() : val))));

function bytesToHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Bytes(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes));
  return bytesToHex(await crypto.subtle.digest('SHA-256', data));
}

export async function sha256Text(text) {
  return sha256Bytes(new TextEncoder().encode(String(text)));
}

function canonicalJson(value) {
  const sanitize = (v) => {
    if (typeof v === 'bigint') return v.toString();
    if (v instanceof Uint8Array) return { __bytes: v.byteLength };
    if (Array.isArray(v)) return v.map(sanitize);
    if (v && typeof v === 'object') {
      if (typeof v.then === 'function') return '[Promise]';
      const out = {};
      for (const key of Object.keys(v).sort()) {
        if (key === 'bytes' && v instanceof Uint8Array) continue;
        out[key] = sanitize(v[key]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(sanitize(value));
}

function isDocBatch(value) {
  return Array.isArray(value) && value.every((d) => d && (d.bytes instanceof Uint8Array || d.content instanceof Uint8Array || typeof d === 'string'));
}

export async function artifactFingerprint(value) {
  if (value instanceof Uint8Array) return sha256Bytes(value);
  if (typeof value === 'string') return sha256Text(value);
  if (isDocBatch(value)) {
    const parts = [];
    const encoder = new TextEncoder();
    for (const doc of value) {
      const bytes = doc.bytes instanceof Uint8Array ? doc.bytes : doc.content instanceof Uint8Array ? doc.content : encoder.encode(String(doc.content || ''));
      parts.push(bytes);
    }
    const total = parts.reduce((a, p) => a + p.byteLength, 0);
    const joined = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { joined.set(p, off); off += p.byteLength; }
    return sha256Bytes(joined);
  }
  return sha256Text(canonicalJson(value));
}

export async function summarizeArtifact(value, type = 'artifact') {
  let bytes = 0;
  let itemCount = null;
  if (value instanceof Uint8Array) bytes = value.byteLength;
  else if (typeof value === 'string') bytes = new TextEncoder().encode(value).byteLength;
  else if (Array.isArray(value)) {
    itemCount = value.length;
    if (isDocBatch(value)) {
      bytes = value.reduce((a, d) => a + (d.bytes?.byteLength || d.content?.byteLength || new TextEncoder().encode(String(d.content || '')).byteLength || 0), 0);
    } else {
      bytes = new TextEncoder().encode(canonicalJson(value)).byteLength;
    }
  } else if (value && typeof value === 'object') {
    bytes = new TextEncoder().encode(canonicalJson(value)).byteLength;
  }
  const sha256 = await artifactFingerprint(value);
  return { type, bytes, itemCount, sha256, summary: artifactSummaryLine(value, type) };
}

function artifactSummaryLine(value, type) {
  if (Array.isArray(value)) {
    if (type === 'document-batch') {
      const mimes = Array.from(new Set(value.map((d) => d.mime || d.format || 'unknown'))).sort();
      return `${value.length} document(s) · ${mimes.join(', ')}`;
    }
    return `${value.length} item(s) · ${type}`;
  }
  if (typeof value === 'string') return `${type} · ${new TextEncoder().encode(value).byteLength} characters/bytes`;
  if (value && typeof value === 'object') return `${type} · keys: ${Object.keys(value).slice(0, 8).join(', ')}`;
  return type;
}

function descendantsOf(startIds, edges) {
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from.node)) adj.set(e.from.node, []);
    adj.get(e.from.node).push(e.to.node);
  }
  const seen = new Set();
  const stack = [...startIds];
  while (stack.length) {
    const cur = stack.pop();
    for (const nxt of adj.get(cur) || []) {
      if (!seen.has(nxt)) { seen.add(nxt); stack.push(nxt); }
    }
  }
  return seen;
}

export function buildReceipt({
  runId,
  workflow,
  capabilityRefs,
  order,
  nodeStates,
  transfers,
  approvals,
  inputDigests,
  status,
  error,
  startedAt,
  finishedAt,
  durationMs,
  activeDurationMs,
  approvalWaitMs,
  assetDownloads,
  outputs,
  workflowSha256,
}) {
  const nodes = order.map((id) => {
    const st = nodeStates.get(id);
    return clone({
      nodeId: id,
      label: workflow.nodes.find((n) => n.id === id)?.label || null,
      capability: st.capability,
      capabilityVersion: st.capabilityVersion,
      integrity: st.integrity,
      status: st.status,
      startedAt: st.startedAt,
      finishedAt: st.finishedAt,
      durationMs: st.durationMs,
      computeMs: st.computeMs,
      waitMs: st.waitMs,
      error: st.error,
      telemetry: st.telemetry,
      outputs: st.outputs,
    });
  });
  const network = {
    workflowDataEgressBytes: 0,
    externalRequests: [],
    initializationAssetDownloads: assetDownloads,
    note: 'Initialization asset downloads are same-origin runtime/model files fetched lazily by capabilities. Workflow data egress is 0 B; deterministic execution makes no external network requests.',
  };
  const provenancePayload = {
    workflowSha256,
    inputs: inputDigests,
    status,
    nodes: nodes.map((n) => ({ nodeId: n.nodeId, capability: n.capability, capabilityVersion: n.capabilityVersion, status: n.status, outputs: n.outputs })),
    transfers,
    approvals: approvals.map((a) => ({ nodeId: a.nodeId, documentsApproved: a.documentsApproved, editedFields: a.editedFields, approvedAt: a.approvedAt })),
    finalOutputs: outputs,
  };
  return {
    schema: RECEIPT_SCHEMA,
    engineVersion: FLOW_ENGINE_VERSION,
    runId,
    workflow: {
      id: workflow.id,
      name: workflow.name,
      version: workflow.version,
      sha256: workflowSha256,
      capabilityRefs,
    },
    status,
    startedAt,
    finishedAt,
    durationMs: Number(durationMs.toFixed(2)),
    activeDurationMs: Number(activeDurationMs.toFixed(2)),
    approvalWaitMs: Number(approvalWaitMs.toFixed(2)),
    nodes,
    transfers,
    approvals,
    outputs,
    network,
    inference: {
      calls: 0,
      costMicros: 0,
      providerReported: false,
      note: 'Workflow execution uses deterministic local capabilities only. No AI inference calls are made during a run.',
    },
    provenance: {
      workflowSha256,
      inputDigests,
      capabilityIntegrity: capabilityRefs.map((c) => ({ id: c.id, version: c.version, integrity: c.integrity })),
      replaySignaturePending: true,
      finalOutputs: outputs,
    },
    error: error || null,
    limitations: [
      'Flow execution is deterministic and bounded to a validated acyclic graph; capability outputs depend on input document quality.',
      'Human approval is required at review gates; downstream nodes do not run while a gate is waiting.',
      'Initialization asset downloads are same-origin only and separate from workflow data egress (0 B).',
    ],
  };
}

export async function executeWorkflowGraph({
  workflow: rawWorkflow,
  capabilities = CAPABILITY_MAP,
  runners,
  inputBindings = {},
  approve = null,
  signal = null,
  onEvent = null,
  nowMs = () => performance.now(),
} = {}) {
  const validation = validateWorkflow(rawWorkflow, { capabilities, mode: 'full' });
  if (!validation.ok) {
    throw new FlowRunError(`Invalid workflow: ${validation.errors.join(' ')}`, 'INVALID_WORKFLOW');
  }
  const workflow = validation.workflow;
  const order = validation.order;
  const nodeMap = new Map(workflow.nodes.map((n) => [n.id, n]));
  if (!runners || typeof runners !== 'object') throw new FlowRunError('No capability runners provided.', 'NO_RUNNERS');
  for (const node of workflow.nodes) {
    if (typeof runners[node.capability] !== 'function') {
      throw new FlowRunError(`No runner available for capability "${node.capability}".`, 'UNAVAILABLE_CAPABILITY', node.id);
    }
    const cap = capabilities[node.capability];
    const pv = validateParams(cap, node.params);
    if (!pv.ok) throw new FlowRunError(`Invalid parameters for node "${node.id}": ${pv.errors.join(' ')}`, 'INVALID_PARAMS', node.id);
  }
  const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const startedIso = new Date().toISOString();
  const startedPerf = nowMs();
  const workflowSha256 = await sha256Text(JSON.stringify({ workflow: { ...workflow, nodes: workflow.nodes.map((n) => ({ id: n.id, capability: n.capability, params: n.params })) } }));

  const nodeStates = new Map();
  for (const node of workflow.nodes) {
    const cap = capabilities[node.capability];
    nodeStates.set(node.id, {
      nodeId: node.id,
      capability: node.capability,
      capabilityVersion: cap.version,
      integrity: cap.integrity.digest,
      status: 'idle',
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      computeMs: null,
      waitMs: 0,
      error: null,
      telemetry: null,
      outputs: {},
      attempt: 1,
    });
  }
  const incoming = new Map();
  for (const edge of workflow.edges) {
    if (!incoming.has(edge.to.node)) incoming.set(edge.to.node, []);
    incoming.get(edge.to.node).push(edge);
  }
  const artifacts = new Map(); // nodeId -> { portId: value }
  const transfers = [];
  const approvals = [];
  const assetDownloads = [];
  const inputDigests = [];
  let externalAbort = signal || null;
  let cancelled = false;
  let activeElapsed = 0;
  let approvalWaitTotal = 0;
  let runError = null;
  let runStatus = 'running';
  const maxDurationMs = workflow.settings.maxDurationMs;
  const failurePolicy = workflow.settings.failurePolicy;

  const emit = (type, payload = {}) => {
    if (typeof onEvent === 'function') {
      try { onEvent({ type, runId, ...payload }); } catch { /* listener errors must not corrupt engine */ }
    }
  };
  const setNodeStatus = (nodeId, status, extra = {}) => {
    const st = nodeStates.get(nodeId);
    if (!st) return;
    st.status = status;
    if (extra.error !== undefined) st.error = extra.error;
    emit('node-status', { nodeId, status, error: st.error, ...extra });
  };

  const onExternalAbort = () => {
    cancelled = true;
  };
  externalAbort?.addEventListener?.('abort', onExternalAbort, { once: true });
  emit('run-start', { workflowId: workflow.id, nodeCount: workflow.nodes.length, edgeCount: workflow.edges.length, startedAt: startedIso });

  const markRemaining = (predicate, status, reason) => {
    const changed = [];
    for (const id of order) {
      const st = nodeStates.get(id);
      if (st.status !== 'idle') continue;
      if (predicate(id)) {
        st.status = status;
        st.error = { code: status === 'blocked' ? 'DEPENDENCY_FAILED' : 'SKIPPED', message: reason };
        st.finishedAt = new Date().toISOString();
        changed.push(id);
        emit('node-status', { nodeId: id, status, error: st.error });
      }
    }
    return changed;
  };

  try {
    for (const nodeId of order) {
      if (cancelled || externalAbort?.aborted) {
        cancelled = true;
        break;
      }
      const state = nodeStates.get(nodeId);
      if (state.status !== 'idle') continue;
      // If any dependency is not successful, this node should already be blocked; guard again.
      const edgesIn = incoming.get(nodeId) || [];
      const badDep = edgesIn.find((e) => {
        const src = nodeStates.get(e.from.node);
        return !src || src.status !== 'succeeded';
      });
      if (badDep) {
        state.status = 'blocked';
        state.error = { code: 'DEPENDENCY_FAILED', message: `Blocked: dependency node "${badDep.from.node}" did not succeed.` };
        state.finishedAt = new Date().toISOString();
        emit('node-status', { nodeId, status: 'blocked', error: state.error });
        continue;
      }
      const remainingActive = maxDurationMs - activeElapsed;
      if (remainingActive <= 0) {
        const err = { code: 'WORKFLOW_TIMEOUT', message: `Workflow active duration limit ${maxDurationMs} ms exceeded before node "${nodeId}".` };
        state.status = 'failed';
        state.error = err;
        state.startedAt = new Date().toISOString();
        state.finishedAt = state.startedAt;
        state.durationMs = 0;
        state.computeMs = 0;
        runError = { nodeId, ...err };
        emit('node-status', { nodeId, status: 'failed', error: err });
        const desc = descendantsOf([nodeId], workflow.edges);
        markRemaining((id) => desc.has(id), 'blocked', `Blocked: dependency node "${nodeId}" failed (${err.code}).`);
        if (failurePolicy === 'fail-fast') markRemaining(() => true, 'skipped', `Workflow halted: active duration limit exceeded at "${nodeId}".`);
        runStatus = 'failed';
        break;
      }

      const node = nodeMap.get(nodeId);
      const cap = capabilities[node.capability];
      const inputs = {};
      for (const edge of edgesIn) {
        const srcOutputs = artifacts.get(edge.from.node);
        const value = srcOutputs ? srcOutputs[edge.from.port] : undefined;
        if (value === undefined) {
          state.status = 'failed';
          state.error = { code: 'MISSING_ARTIFACT', message: `Missing artifact on ${edge.from.node}.${edge.from.port}.` };
          state.startedAt = new Date().toISOString();
          state.finishedAt = state.startedAt;
          runError = { nodeId, ...state.error };
          emit('node-status', { nodeId, status: 'failed', error: state.error });
          const desc = descendantsOf([nodeId], workflow.edges);
          markRemaining((id) => desc.has(id), 'blocked', `Blocked: dependency node "${nodeId}" failed.`);
          runStatus = 'failed';
          break;
        }
        inputs[edge.to.port] = value;
      }
      for (const inputPort of cap.inputs) {
        if (inputPort.required && inputs[inputPort.id] === undefined) {
          state.status = 'failed';
          state.error = { code: 'MISSING_INPUT', message: `Required input "${inputPort.id}" had no artifact.` };
          state.startedAt = new Date().toISOString();
          state.finishedAt = state.startedAt;
          runError = { nodeId, ...state.error };
          emit('node-status', { nodeId, status: 'failed', error: state.error });
          const desc = descendantsOf([nodeId], workflow.edges);
          markRemaining((id) => desc.has(id), 'blocked', `Blocked: dependency node "${nodeId}" failed.`);
          runStatus = 'failed';
          break;
        }
      }
      if (state.status === 'failed') {
        if (failurePolicy === 'fail-fast') markRemaining(() => true, 'skipped', `Workflow halted after node "${nodeId}" failed.`);
        if (failurePolicy === 'fail-fast') break;
        continue;
      }

      // Record artifact transfers on incoming edges.
      for (const edge of edgesIn) {
        const src = nodeStates.get(edge.from.node);
        const meta = (src?.outputs || {})[edge.from.port];
        const toPort = cap.inputs.find((p) => p.id === edge.to.port);
        transfers.push({
          edgeId: edge.id,
          from: { node: edge.from.node, port: edge.from.port },
          to: { node: edge.to.node, port: edge.to.port },
          type: toPort?.type || meta?.type || 'unknown',
          artifact: meta || null,
          recordedAt: new Date().toISOString(),
        });
      }

      const nodeController = new AbortController();
      const linkAbort = () => nodeController.abort(externalAbort?.reason || new Error('Run cancelled.'));
      if (externalAbort?.aborted) nodeController.abort(externalAbort.reason || new Error('Run cancelled.'));
      else externalAbort?.addEventListener?.('abort', linkAbort, { once: true });

      state.status = 'running';
      state.startedAt = new Date().toISOString();
      const nodeStart = nowMs();
      emit('node-status', { nodeId, status: 'running' });

      const maxNodeMs = Math.min(cap.limits.maxDurationMs || 60000, remainingActive);
      let timeoutHandle = null;
      let timeoutReject = null;
      const timeoutPromise = new Promise((_, reject) => {
        timeoutReject = reject;
        timeoutHandle = setTimeout(() => {
          nodeController.abort(new Error('Node timeout'));
          reject(new FlowRunError(`Node "${nodeId}" exceeded ${maxNodeMs} ms limit.`, 'NODE_TIMEOUT', nodeId));
        }, maxNodeMs);
      });

      const requestApproval = async (requestPayload) => {
        if (typeof approve !== 'function') throw new FlowRunError('No approval handler is available for a human approval gate.', 'NO_APPROVAL_HANDLER', nodeId);
        setNodeStatus(nodeId, 'awaiting-approval', { approvalRequest: requestPayload });
        emit('approval-request', { nodeId, request: requestPayload });
        const waitStart = nowMs();
        const maxWaitMs = Math.max(1000, Math.min(3600000, Number(node.params.maxWaitMs) || 600000));
        let timer = null;
        try {
          const decision = await Promise.race([
            Promise.resolve().then(() => approve(requestPayload, { nodeId, signal: nodeController.signal })),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                nodeController.abort(new Error('Approval wait timeout'));
                reject(new FlowRunError(`Human approval at node "${nodeId}" timed out after ${maxWaitMs} ms.`, 'APPROVAL_TIMEOUT', nodeId));
              }, maxWaitMs);
            }),
            new Promise((_, reject) => {
              if (nodeController.signal.aborted) { reject(new FlowRunError('Run cancelled during approval.', 'CANCELLED', nodeId)); return; }
              nodeController.signal.addEventListener('abort', () => {
                const reason = nodeController.signal.reason;
                const isTimeout = reason && reason.message === 'Approval wait timeout';
                reject(new FlowRunError(isTimeout ? 'Approval wait timed out.' : 'Run cancelled during approval.', isTimeout ? 'APPROVAL_TIMEOUT' : 'CANCELLED', nodeId));
              }, { once: true });
            }),
          ]);
          const waited = nowMs() - waitStart;
          state.waitMs = Number(((state.waitMs || 0) + waited).toFixed(2));
          approvalWaitTotal += waited;
          emit('approval-resolved', { nodeId, decision: { approved: Boolean(decision?.approved) } });
          if (!decision || decision.approved !== true) {
            throw new FlowRunError('Human reviewer rejected the approval checkpoint.', 'APPROVAL_REJECTED', nodeId);
          }
          setNodeStatus(nodeId, 'running');
          return decision;
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      const ctx = {
        node: { ...node, params: clone(node.params) },
        params: clone(node.params),
        capability: cap,
        inputs,
        inputBindings,
        signal: nodeController.signal,
        runSignal: externalAbort,
        requestApproval,
        runContext: { runId, workflowId: workflow.id, workflowName: workflow.name },
        emit: (event) => emit('runner-event', { nodeId, ...event }),
      };

      let runnerResult;
      try {
        const runnerPromise = Promise.resolve().then(() => runners[node.capability](ctx));
        runnerResult = await Promise.race([runnerPromise, timeoutPromise]);
        if (nodeController.signal.aborted) {
          const reason = nodeController.signal.reason;
          if (reason?.message === 'Node timeout') throw new FlowRunError(`Node "${nodeId}" exceeded ${maxNodeMs} ms limit.`, 'NODE_TIMEOUT', nodeId);
          throw new FlowRunError('Run cancelled.', 'CANCELLED', nodeId);
        }
        if (!runnerResult || typeof runnerResult !== 'object') throw new FlowRunError(`Capability "${node.capability}" returned no result object.`, 'INVALID_RESULT', nodeId);
        const outputs = runnerResult.outputs || {};
        for (const key of Object.keys(outputs)) {
          if (!cap.outputs.some((p) => p.id === key)) throw new FlowRunError(`Capability returned unknown output port "${key}".`, 'INVALID_OUTPUT', nodeId);
        }
        const artifactStore = {};
        const summaries = {};
        for (const outPort of cap.outputs) {
          const val = outputs[outPort.id];
          if (val === undefined || val === null) throw new FlowRunError(`Capability "${node.capability}" did not produce required output "${outPort.id}".`, 'MISSING_OUTPUT', nodeId);
          const meta = await summarizeArtifact(val, outPort.type);
          if (cap.limits.maxOutputBytes && meta.bytes > cap.limits.maxOutputBytes) {
            throw new FlowRunError(`Output "${outPort.id}" is ${meta.bytes} bytes; capability limit is ${cap.limits.maxOutputBytes}.`, 'OUTPUT_LIMIT', nodeId);
          }
          if (cap.limits.maxItems && meta.itemCount != null && meta.itemCount > cap.limits.maxItems) {
            throw new FlowRunError(`Output "${outPort.id}" has ${meta.itemCount} items; capability limit is ${cap.limits.maxItems}.`, 'OUTPUT_LIMIT', nodeId);
          }
          artifactStore[outPort.id] = val;
          summaries[outPort.id] = meta;
        }
        artifacts.set(nodeId, artifactStore);
        const telemetry = runnerResult.telemetry && typeof runnerResult.telemetry === 'object' ? clone(runnerResult.telemetry) : {};
        if (Number(telemetry.dataEgressBytes) > 0) {
          throw new FlowRunError(`Capability "${node.capability}" reported ${telemetry.dataEgressBytes} B workflow data egress; capability contract forbids workflow data egress.`, 'EGRESS_VIOLATION', nodeId);
        }
        for (const asset of Array.isArray(telemetry.assetDownloads) ? telemetry.assetDownloads : []) {
          if (asset && typeof asset === 'object') {
            const safeAsset = {
              capability: node.capability,
              nodeId,
              source: asset.source === 'external' ? 'external' : 'same-origin',
              kind: String(asset.kind || 'asset').slice(0, 40),
              path: typeof asset.path === 'string' ? asset.path.slice(0, 240) : null,
              bytes: Number.isFinite(asset.bytes) ? Math.max(0, Math.round(asset.bytes)) : 0,
              verified: asset.verified === true,
              note: typeof asset.note === 'string' ? asset.note.slice(0, 240) : '',
            };
            if (safeAsset.source === 'external') {
              throw new FlowRunError(`External initialization asset downloads are not allowed by capability contract: ${safeAsset.path || safeAsset.kind}.`, 'EGRESS_VIOLATION', nodeId);
            }
            assetDownloads.push(safeAsset);
          }
        }
        const durationMs = nowMs() - nodeStart;
        state.durationMs = Number(durationMs.toFixed(2));
        state.computeMs = Number(Math.max(0, durationMs - (state.waitMs || 0)).toFixed(2));
        activeElapsed += state.computeMs;
        state.telemetry = telemetry;
        state.outputs = summaries;
        state.finishedAt = new Date().toISOString();
        state.status = 'succeeded';
        state.error = null;
        if (telemetry.approval) approvals.push(telemetry.approval);
        emit('node-status', { nodeId, status: 'succeeded', durationMs: state.durationMs, computeMs: state.computeMs, waitMs: state.waitMs, outputs: summaries });
        continue;
      } catch (err) {
        const durationMs = nowMs() - nodeStart;
        state.durationMs = Number(durationMs.toFixed(2));
        state.computeMs = Number(Math.max(0, durationMs - (state.waitMs || 0)).toFixed(2));
        state.finishedAt = new Date().toISOString();
        if (cancelled || externalAbort?.aborted || (err && err.code === 'CANCELLED')) {
          cancelled = true;
          state.status = 'cancelled';
          state.error = { code: 'CANCELLED', message: err?.message || 'Run cancelled.' };
          runError = { nodeId, ...state.error };
          emit('node-status', { nodeId, status: 'cancelled', error: state.error });
          break;
        }
        const code = err instanceof FlowRunError ? err.code : 'CAPABILITY_ERROR';
        const message = err instanceof Error ? err.message : String(err);
        state.status = 'failed';
        state.error = { code, message };
        runError = { nodeId, code, message };
        emit('node-status', { nodeId, status: 'failed', error: state.error });
        const desc = descendantsOf([nodeId], workflow.edges);
        markRemaining((id) => desc.has(id), 'blocked', `Blocked: dependency node "${nodeId}" failed (${code}).`);
        if (failurePolicy === 'fail-fast' || code === 'APPROVAL_REJECTED') {
          markRemaining(() => true, 'skipped', `Workflow halted after node "${nodeId}" failed (${code}).`);
          break;
        }
        continue;
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        externalAbort?.removeEventListener?.('abort', linkAbort);
      }
    }
  } catch (err) {
    runError = { nodeId: err?.nodeId || null, code: err?.code || 'ENGINE_ERROR', message: err instanceof Error ? err.message : String(err) };
    runStatus = 'failed';
  } finally {
    externalAbort?.removeEventListener?.('abort', onExternalAbort);
  }

  if (cancelled) {
    runStatus = 'cancelled';
    for (const id of order) {
      const st = nodeStates.get(id);
      if (st.status === 'idle') {
        st.status = 'skipped';
        st.error = { code: 'CANCELLED', message: 'Run cancelled before this node executed.' };
        st.finishedAt = new Date().toISOString();
        emit('node-status', { nodeId: id, status: 'skipped', error: st.error });
      }
    }
  } else if (runStatus === 'running') {
    const failed = order.some((id) => nodeStates.get(id).status === 'failed');
    const succeeded = order.some((id) => nodeStates.get(id).status === 'succeeded');
    if (runError) runStatus = failed && failurePolicy === 'continue-independent' && succeeded ? 'partial-failure' : 'failed';
    else if (failed) {
      runStatus = failurePolicy === 'continue-independent' && succeeded ? 'partial-failure' : 'failed';
    } else runStatus = 'succeeded';
  }

  const finishedIso = new Date().toISOString();
  const durationMs = nowMs() - startedPerf;
  const outputs = {};
  for (const node of workflow.nodes) {
    const st = nodeStates.get(node.id);
    if (st.status === 'succeeded' && Object.keys(st.outputs).length) {
      const cap = capabilities[node.capability];
      const terminal = !workflow.edges.some((e) => e.from.node === node.id);
      outputs[node.id] = { terminal, capability: node.capability, ports: st.outputs };
    }
  }
  const capabilityRefs = Array.from(new Set(workflow.nodes.map((n) => n.capability))).map((id) => ({
    id,
    version: capabilities[id].version,
    integrity: capabilities[id].integrity.digest,
  }));
  const receipt = buildReceipt({
    runId,
    workflow,
    capabilityRefs,
    order,
    nodeStates,
    transfers,
    approvals,
    inputDigests,
    status: runStatus,
    error: runError,
    startedAt: startedIso,
    finishedAt: finishedIso,
    durationMs,
    activeDurationMs: activeElapsed,
    approvalWaitMs: approvalWaitTotal,
    assetDownloads,
    outputs,
    workflowSha256,
  });
  const replaySignature = await sha256Text(JSON.stringify({
    workflowSha256,
    status: receipt.status,
    nodes: receipt.nodes.map((n) => ({ nodeId: n.nodeId, capability: n.capability, capabilityVersion: n.capabilityVersion, status: n.status, outputs: n.outputs, error: n.error?.code || null })),
    transfers: receipt.transfers.map((t) => ({ edgeId: t.edgeId, type: t.type, sha256: t.artifact?.sha256 || null })),
    approvals: receipt.approvals.map((a) => ({ nodeId: a.nodeId, documentsApproved: a.documentsApproved, editedFields: a.editedFields, documentIds: a.documentIds || [] })),
    assetDownloads: receipt.network.initializationAssetDownloads.map((a) => ({ capability: a.capability, kind: a.kind, bytes: a.bytes })),
  }));
  receipt.provenance.replaySignature = `sha256-${replaySignature}`;
  delete receipt.provenance.replaySignaturePending;

  if (externalAbort?.aborted) cancelled = true;
  emit(runStatus === 'succeeded' ? 'run-complete' : 'run-ended', { status: runStatus, receipt });
  return {
    receipt,
    artifacts,
    nodeStates,
    approvalRecords: approvals,
    outputs,
  };
}
