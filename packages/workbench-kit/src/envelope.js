/**
 * Small shared primitives for versioned JSON workbench models.
 * Each experiment keeps its own domain schema and semantics; these helpers only
 * cover envelope checks, safe JSON parsing and explicit migrations.
 */
export function parseJsonText(text) {
  if (typeof text !== 'string') throw new Error('Expected JSON text.');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('File is not valid JSON.');
  }
}

export function validateEnvelope(raw, { schema, allowedKeys = null, requiredKeys = [], label = 'Document' } = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: [`${label} must be a JSON object.`] };
  if (schema && raw.schema !== schema) errors.push(`${label} schema must be "${schema}" (got ${JSON.stringify(raw.schema)}).`);
  if (allowedKeys) {
    const allowed = new Set(allowedKeys);
    for (const key of Object.keys(raw)) if (!allowed.has(key)) errors.push(`${label} has unknown field "${key}".`);
  }
  for (const key of requiredKeys) {
    if (!(key in raw)) errors.push(`${label} is missing required field "${key}".`);
  }
  return { ok: errors.length === 0, errors };
}

export function createMigrator(migrations = {}) {
  // migrations maps a legacy schema/version string to (raw) => migratedRaw.
  // Chains are followed until no migration is registered for the current schema.
  return function migrate(raw) {
    if (!raw || typeof raw !== 'object') return raw;
    const visited = new Set();
    let current = raw;
    let steps = 0;
    while (current && typeof current === 'object' && typeof current.schema === 'string' && migrations[current.schema]) {
      if (visited.has(current.schema)) throw new Error(`Migration cycle detected at "${current.schema}".`);
      visited.add(current.schema);
      const next = migrations[current.schema](current);
      if (!next || typeof next !== 'object') throw new Error(`Migration from "${current.schema}" did not return an object.`);
      current = next;
      steps += 1;
      if (steps > 12) throw new Error('Too many migration steps.');
    }
    return current;
  };
}
