/**
 * WT-008 TerraScope — declarative versioned spatial-analysis recipes.
 * Recipes describe input roles and ordered spatial operations only. They never
 * embed coordinates, addresses, feature records, document contents or code.
 */
export const RECIPE_SCHEMA = 'wasmtastic.terrascope-recipe/v0.1';
export const RECIPE_VERSION = '1.0.0';
export const TERRA_ENGINE_VERSION = 'wasmtastic-terrascope/0.1.0';
export const GEOMETRY_ROLES = ['Point', 'Line', 'Polygon', 'Any'];
export const OPS = Object.freeze({
  'classify-points': { label: 'Point-in-polygon classification', family: 'Spatial join', outputKind: 'layer', outputGeometry: 'Point' },
  'spatial-join': { label: 'Spatial join', family: 'Spatial join', outputKind: 'layer', outputGeometry: 'Point' },
  buffer: { label: 'Buffer zones (meters)', family: 'Geometry', outputKind: 'layer', outputGeometry: 'Polygon' },
  nearest: { label: 'Nearest feature / distance', family: 'Proximity', outputKind: 'layer', outputGeometry: 'Point' },
  intersection: { label: 'Polygon intersection', family: 'Overlay', outputKind: 'layer', outputGeometry: 'Polygon' },
  union: { label: 'Polygon union', family: 'Overlay', outputKind: 'layer', outputGeometry: 'Polygon' },
  aggregate: { label: 'Attribute aggregation', family: 'Summary', outputKind: 'table', outputGeometry: 'Table' },
  filter: { label: 'Bounding-box / attribute filter', family: 'Filter', outputKind: 'layer', outputGeometry: 'Any' },
});
export const FILTER_OPERATORS = ['=', '!=', '>', '>=', '<', '<=', 'contains', 'exists'];

const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_ .()-]{0,79}$/;
const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => isNum(v) && Number.isInteger(v);
const isStr = (v) => typeof v === 'string';

function validRef(ref) {
  return isStr(ref) && (ref.startsWith('input:') ? ID_RE.test(ref.slice(6)) : ID_RE.test(ref));
}

function validateFilterAttribute(attr, label, errors) {
  if (!isObj(attr)) { errors.push(`${label}.attribute must be an object.`); return; }
  for (const k of Object.keys(attr)) if (!['field', 'operator', 'value'].includes(k)) errors.push(`${label}.attribute: unknown field "${k}".`);
  if (!isStr(attr.field) || !FIELD_RE.test(attr.field)) errors.push(`${label}.attribute.field is invalid.`);
  if (!FILTER_OPERATORS.includes(attr.operator)) errors.push(`${label}.attribute.operator must be one of ${FILTER_OPERATORS.join(', ')}.`);
  if (attr.operator !== 'exists') {
    if (!(isStr(attr.value) || isNum(attr.value) || typeof attr.value === 'boolean')) errors.push(`${label}.attribute.value must be a string, number or boolean.`);
    if (isStr(attr.value) && attr.value.length > 160) errors.push(`${label}.attribute.value is too long (max 160).`);
  }
}

export function defaultValueRecipe() {
  return {
    schema: RECIPE_SCHEMA,
    id: 'service-territory-coverage',
    name: 'Service territory coverage & customer assignment',
    description: 'Classify customer points into synthetic service territories, sum monthly value by zone, and report unmatched customers.',
    version: RECIPE_VERSION,
    createdWith: { mode: 'example', model: null },
    inputs: [
      { id: 'points', label: 'Customer points', geometry: 'Point', required: true },
      { id: 'zones', label: 'Service territories', geometry: 'Polygon', required: true },
    ],
    steps: [
      { id: 'classify', op: 'classify-points', params: { points: 'input:points', zones: 'input:zones', valueField: 'monthly_value', labelField: 'zone_name', outputName: 'customers-assigned' } },
      { id: 'zone-summary', op: 'aggregate', params: { layerRef: 'classify', groupBy: 'zone_name', valueField: 'monthly_value', outputName: 'zone-summary', includeUnmatched: true } },
    ],
  };
}

export function recipeTemplates() {
  return [
    defaultValueRecipe(),
    {
      schema: RECIPE_SCHEMA,
      id: 'delivery-zone-demand',
      name: 'Delivery-zone demand analysis',
      description: 'Assign synthetic delivery orders to service zones and total order value by zone.',
      version: RECIPE_VERSION,
      createdWith: { mode: 'example', model: null },
      inputs: [
        { id: 'points', label: 'Delivery orders', geometry: 'Point', required: true },
        { id: 'zones', label: 'Delivery zones', geometry: 'Polygon', required: true },
      ],
      steps: [
        { id: 'assign', op: 'classify-points', params: { points: 'input:points', zones: 'input:zones', valueField: 'order_value', labelField: 'zone_name', outputName: 'orders-assigned' } },
        { id: 'demand-summary', op: 'aggregate', params: { layerRef: 'assign', groupBy: 'zone_name', valueField: 'order_value', outputName: 'zone-demand', includeUnmatched: true } },
      ],
    },
    {
      schema: RECIPE_SCHEMA,
      id: 'wildlife-habitat-summary',
      name: 'Wildlife observation habitat classification',
      description: 'Classify synthetic wildlife observations into habitats and sum observed individuals by habitat.',
      version: RECIPE_VERSION,
      createdWith: { mode: 'example', model: null },
      inputs: [
        { id: 'points', label: 'Wildlife observations', geometry: 'Point', required: true },
        { id: 'zones', label: 'Habitat polygons', geometry: 'Polygon', required: true },
      ],
      steps: [
        { id: 'habitat-join', op: 'classify-points', params: { points: 'input:points', zones: 'input:zones', valueField: 'count', labelField: 'habitat_name', outputName: 'observations-by-habitat' } },
        { id: 'habitat-summary', op: 'aggregate', params: { layerRef: 'habitat-join', groupBy: 'habitat_name', valueField: 'count', outputName: 'habitat-totals', includeUnmatched: true } },
      ],
    },
    {
      schema: RECIPE_SCHEMA,
      id: 'waterway-proximity',
      name: 'Observation proximity to waterways',
      description: 'Compute the nearest synthetic waterway for each observation point and filter those within 1,000 m.',
      version: RECIPE_VERSION,
      createdWith: { mode: 'example', model: null },
      inputs: [
        { id: 'points', label: 'Observation points', geometry: 'Point', required: true },
        { id: 'targets', label: 'Waterway lines', geometry: 'Line', required: true },
      ],
      steps: [
        { id: 'nearest-waterway', op: 'nearest', params: { points: 'input:points', targets: 'input:targets', maxDistanceMeters: 100000, outputName: 'obs-nearest-waterway' } },
        { id: 'within-1000m', op: 'filter', params: { layerRef: 'nearest-waterway', attribute: { field: 'nearest_distance_m', operator: '<=', value: 1000 }, outputName: 'obs-within-1km' } },
      ],
    },
  ];
}

export function slugifyRecipeId(name) {
  const s = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return s && /^[a-z]/.test(s) ? s : `spatial-recipe${s ? `-${s}` : ''}`;
}

export function parseRecipe(raw) {
  const errors = [];
  if (!isObj(raw)) return { ok: false, recipe: null, errors: ['Recipe must be a JSON object.'] };
  const allowedTop = ['schema', 'id', 'name', 'description', 'version', 'createdWith', 'createdAt', 'inputs', 'steps'];
  for (const k of Object.keys(raw)) if (!allowedTop.includes(k)) errors.push(`Recipe has unknown field "${k}".`);
  if (raw.schema !== RECIPE_SCHEMA) errors.push(`Unsupported recipe schema ${JSON.stringify(raw.schema)} (expected ${RECIPE_SCHEMA}).`);
  if (!isStr(raw.id) || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(raw.id)) errors.push('Recipe.id must be lowercase letters/numbers/hyphens (max 64).');
  if (!isStr(raw.name) || !raw.name.trim() || raw.name.length > 120) errors.push('Recipe.name must be 1..120 characters.');
  if (raw.description !== undefined && (!isStr(raw.description) || raw.description.length > 800)) errors.push('Recipe.description must be a string (max 800 chars).');
  if (raw.version !== undefined && (!isStr(raw.version) || !/^\d+\.\d+\.\d+$/.test(raw.version))) errors.push('Recipe.version must be semver x.y.z.');
  if (raw.createdWith !== undefined) {
    if (!isObj(raw.createdWith)) errors.push('createdWith must be an object.');
    else {
      for (const k of Object.keys(raw.createdWith)) if (!['mode', 'model'].includes(k)) errors.push(`createdWith: unknown field "${k}".`);
      if (!['manual', 'example', 'ai-assisted', 'imported'].includes(raw.createdWith.mode)) errors.push('createdWith.mode is invalid.');
    }
  }
  if (raw.createdAt !== undefined && (!isStr(raw.createdAt) || Number.isNaN(Date.parse(raw.createdAt)))) errors.push('createdAt must be an ISO timestamp.');

  const roles = new Map();
  const inputs = [];
  if (!Array.isArray(raw.inputs) || raw.inputs.length === 0 || raw.inputs.length > 6) errors.push('Recipe.inputs must contain 1..6 input roles.');
  else {
    raw.inputs.forEach((inp, i) => {
      const il = `inputs[${i}]`;
      if (!isObj(inp)) { errors.push(`${il} must be an object.`); return; }
      for (const k of Object.keys(inp)) if (!['id', 'label', 'geometry', 'required'].includes(k)) errors.push(`${il}: unknown field "${k}".`);
      if (!isStr(inp.id) || !ID_RE.test(inp.id)) errors.push(`${il}.id must be lowercase identifier (max 32).`);
      else if (roles.has(inp.id)) errors.push(`${il}.id "${inp.id}" is duplicated.`);
      if (!isStr(inp.label) || !inp.label.trim() || inp.label.length > 80) errors.push(`${il}.label must be 1..80 characters.`);
      if (!GEOMETRY_ROLES.includes(inp.geometry)) errors.push(`${il}.geometry must be one of ${GEOMETRY_ROLES.join(', ')}.`);
      if (inp.required !== undefined && typeof inp.required !== 'boolean') errors.push(`${il}.required must be boolean.`);
      if (isStr(inp.id)) roles.set(inp.id, { geometry: inp.geometry });
      inputs.push({ id: inp.id, label: isStr(inp.label) ? inp.label.trim() : '', geometry: inp.geometry, required: inp.required !== false });
    });
  }

  const steps = [];
  const layerTypes = new Map(); // step id -> {geometry, kind}
  const refGeometry = (ref) => {
    if (!isStr(ref)) return null;
    if (ref.startsWith('input:')) return roles.get(ref.slice(6)) || null;
    return layerTypes.get(ref) || null;
  };
  const requireRoleGeometry = (ref, accept, label) => {
    const info = refGeometry(ref);
    if (!info) { errors.push(`${label}: unknown layer reference "${ref}" (use input:<role> or an earlier step id).`); return; }
    if (info.kind === 'table') { errors.push(`${label}: "${ref}" is a table output, not a geometry layer.`); return; }
    if (!accept.includes(info.geometry) && info.geometry !== 'Any') errors.push(`${label}: "${ref}" has geometry ${info.geometry}; expected ${accept.join(' or ')}.`);
  };

  if (!Array.isArray(raw.steps) || raw.steps.length === 0 || raw.steps.length > 10) errors.push('Recipe.steps must contain 1..10 operations.');
  else {
    raw.steps.forEach((step, i) => {
      const sl = `steps[${i}]`;
      if (!isObj(step)) { errors.push(`${sl} must be an object.`); return; }
      for (const k of Object.keys(step)) if (!['id', 'op', 'params', 'label'].includes(k)) errors.push(`${sl}: unknown field "${k}".`);
      if (!isStr(step.id) || !ID_RE.test(step.id)) errors.push(`${sl}.id must be lowercase identifier (max 32).`);
      else if (layerTypes.has(step.id)) errors.push(`${sl}.id "${step.id}" is duplicated.`);
      if (!isStr(step.op) || !OPS[step.op]) { errors.push(`${sl}.op is not a supported TerraScope operation.`); return; }
      if (step.label !== undefined && (!isStr(step.label) || step.label.length > 80)) errors.push(`${sl}.label must be ≤ 80 chars.`);
      if (!isObj(step.params)) { errors.push(`${sl}.params must be an object.`); return; }
      const p = step.params;
      const op = step.op;
      const allowed = {
        'classify-points': ['points', 'zones', 'valueField', 'labelField', 'outputName'],
        'spatial-join': ['points', 'zones', 'valueField', 'labelField', 'outputName'],
        buffer: ['input', 'radiusMeters', 'segments', 'outputName'],
        nearest: ['points', 'targets', 'maxDistanceMeters', 'outputName'],
        intersection: ['layerA', 'layerB', 'outputName'],
        union: ['layer', 'outputName'],
        aggregate: ['layerRef', 'groupBy', 'valueField', 'outputName', 'includeUnmatched'],
        filter: ['layerRef', 'bbox', 'attribute', 'outputName'],
      }[op];
      for (const k of Object.keys(p)) if (!allowed.includes(k)) errors.push(`${sl}.params: unknown parameter "${k}" for ${op}.`);
      if (p.outputName !== undefined && (!isStr(p.outputName) || !p.outputName.trim() || p.outputName.length > 60)) errors.push(`${sl}.params.outputName must be 1..60 chars.`);
      if ((op === 'classify-points' || op === 'spatial-join')) {
        if (!validRef(p.points)) errors.push(`${sl}.params.points must be a layer reference.`);
        if (!validRef(p.zones)) errors.push(`${sl}.params.zones must be a layer reference.`);
        requireRoleGeometry(p.points, ['Point', 'Any'], `${sl}.params.points`);
        requireRoleGeometry(p.zones, ['Polygon', 'Any'], `${sl}.params.zones`);
        if (p.valueField !== undefined && (!isStr(p.valueField) || !FIELD_RE.test(p.valueField))) errors.push(`${sl}.params.valueField is invalid.`);
        if (p.labelField !== undefined && (!isStr(p.labelField) || !FIELD_RE.test(p.labelField))) errors.push(`${sl}.params.labelField is invalid.`);
        if (isStr(step.id)) layerTypes.set(step.id, { kind: 'layer', geometry: 'Point' });
      } else if (op === 'buffer') {
        if (!validRef(p.input)) errors.push(`${sl}.params.input must be a layer reference.`);
        requireRoleGeometry(p.input, ['Point', 'Line', 'Polygon', 'Any'], `${sl}.params.input`);
        if (!isNum(p.radiusMeters) || p.radiusMeters < 1 || p.radiusMeters > 500000) errors.push(`${sl}.params.radiusMeters must be 1..500000 meters.`);
        if (p.segments !== undefined && (!isInt(p.segments) || p.segments < 4 || p.segments > 32)) errors.push(`${sl}.params.segments must be integer 4..32.`);
        if (isStr(step.id)) layerTypes.set(step.id, { kind: 'layer', geometry: 'Polygon' });
      } else if (op === 'nearest') {
        if (!validRef(p.points)) errors.push(`${sl}.params.points must be a layer reference.`);
        if (!validRef(p.targets)) errors.push(`${sl}.params.targets must be a layer reference.`);
        requireRoleGeometry(p.points, ['Point', 'Any'], `${sl}.params.points`);
        requireRoleGeometry(p.targets, ['Point', 'Line', 'Polygon', 'Any'], `${sl}.params.targets`);
        if (p.maxDistanceMeters !== undefined && (!isNum(p.maxDistanceMeters) || p.maxDistanceMeters < 1 || p.maxDistanceMeters > 1000000)) errors.push(`${sl}.params.maxDistanceMeters must be 1..1000000 meters.`);
        if (isStr(step.id)) layerTypes.set(step.id, { kind: 'layer', geometry: 'Point' });
      } else if (op === 'intersection') {
        if (!validRef(p.layerA)) errors.push(`${sl}.params.layerA must be a layer reference.`);
        if (!validRef(p.layerB)) errors.push(`${sl}.params.layerB must be a layer reference.`);
        requireRoleGeometry(p.layerA, ['Polygon', 'Any'], `${sl}.params.layerA`);
        requireRoleGeometry(p.layerB, ['Polygon', 'Any'], `${sl}.params.layerB`);
        if (isStr(step.id)) layerTypes.set(step.id, { kind: 'layer', geometry: 'Polygon' });
      } else if (op === 'union') {
        if (!validRef(p.layer)) errors.push(`${sl}.params.layer must be a layer reference.`);
        requireRoleGeometry(p.layer, ['Polygon', 'Any'], `${sl}.params.layer`);
        if (isStr(step.id)) layerTypes.set(step.id, { kind: 'layer', geometry: 'Polygon' });
      } else if (op === 'aggregate') {
        if (!validRef(p.layerRef)) errors.push(`${sl}.params.layerRef must be a layer reference.`);
        else requireRoleGeometry(p.layerRef, ['Point', 'Line', 'Polygon', 'Any'], `${sl}.params.layerRef`);
        if (!isStr(p.groupBy) || !FIELD_RE.test(p.groupBy)) errors.push(`${sl}.params.groupBy must be a field name.`);
        if (p.valueField !== undefined && p.valueField !== null && (!isStr(p.valueField) || !FIELD_RE.test(p.valueField))) errors.push(`${sl}.params.valueField is invalid.`);
        if (p.includeUnmatched !== undefined && typeof p.includeUnmatched !== 'boolean') errors.push(`${sl}.params.includeUnmatched must be boolean.`);
        if (isStr(step.id)) layerTypes.set(step.id, { kind: 'table', geometry: 'Table' });
      } else if (op === 'filter') {
        if (!validRef(p.layerRef)) errors.push(`${sl}.params.layerRef must be a layer reference.`);
        const src = refGeometry(p.layerRef);
        if (p.bbox !== undefined) {
          if (!Array.isArray(p.bbox) || p.bbox.length !== 4 || !p.bbox.every(isNum)) errors.push(`${sl}.params.bbox must be [west, south, east, north] numbers.`);
          else {
            const [w, s, e, n] = p.bbox;
            if (w < -180 || e > 180 || s < -90 || n > 90 || w >= e || s >= n) errors.push(`${sl}.params.bbox must be valid WGS84 [west,south,east,north] with west<east and south<north.`);
          }
        }
        if (p.attribute !== undefined) validateFilterAttribute(p.attribute, `${sl}.params`, errors);
        if (p.bbox === undefined && p.attribute === undefined) errors.push(`${sl}.params requires bbox and/or attribute filter.`);
        if (isStr(step.id)) layerTypes.set(step.id, { kind: 'layer', geometry: src && src.kind !== 'table' ? src.geometry : 'Any' });
      }
      if (step.label !== undefined && typeof step.label !== 'string') errors.push(`${sl}.label must be a string.`);
      steps.push({ id: step.id, op, label: step.label || '', params: clone(p) });
    });
  }
  if (errors.length) return { ok: false, recipe: null, errors };
  const recipe = {
    schema: RECIPE_SCHEMA,
    id: raw.id,
    name: raw.name.trim(),
    description: (raw.description || '').trim(),
    version: raw.version || RECIPE_VERSION,
    createdWith: raw.createdWith ? { mode: raw.createdWith.mode, model: raw.createdWith.model ?? null } : { mode: 'manual', model: null },
    inputs,
    steps,
  };
  if (raw.createdAt) recipe.createdAt = raw.createdAt;
  return { ok: true, recipe, errors: [] };
}

export function makeRecipe(raw) {
  const res = parseRecipe(raw);
  if (!res.ok) throw new Error(res.errors.join(' '));
  return res.recipe;
}

export function recipeSummary(recipe) {
  return {
    id: recipe.id,
    name: recipe.name,
    inputs: recipe.inputs.map((i) => `${i.id}:${i.geometry}`).join(', '),
    steps: recipe.steps.map((s) => `${s.id}:${s.op}`).join(' → '),
    stepCount: recipe.steps.length,
  };
}

export function validateRecipeReferences(recipe, mapping) {
  const errors = [];
  for (const inp of recipe.inputs) {
    if (inp.required && !mapping?.[inp.id]) errors.push(`Input role "${inp.id}" (${inp.label}) is not mapped to a layer.`);
  }
  return { ok: errors.length === 0, errors };
}

export function recipeExport(recipe) {
  const r = clone(recipe);
  return r;
}
