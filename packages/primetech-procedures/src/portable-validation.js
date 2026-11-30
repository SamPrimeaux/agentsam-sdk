// Shared, Worker-safe schema validation and deterministic JSON serialization.
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (isObject(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
export function validateValue(value, schema, location = '$', errors = []) {
  if (!isObject(schema)) {
    errors.push({ path: location, code: 'schema_object_required' });
    return errors;
  }
  const types = Array.isArray(schema.type) ? schema.type : (schema.type ? [schema.type] : []);
  const matches = type => {
    if (type === 'null') return value === null;
    if (type === 'array') return Array.isArray(value);
    if (type === 'object') return isObject(value);
    if (type === 'integer') return Number.isInteger(value) && typeof value === 'number';
    if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
    if (type === 'boolean') return typeof value === 'boolean';
    if (type === 'string') return typeof value === 'string';
    return true;
  };
  if (types.length && !types.some(matches)) {
    errors.push({ path: location, code: 'schema_type_mismatch', expected: types });
    return errors;
  }
  if (Object.hasOwn(schema, 'const') && value !== schema.const) {
    errors.push({ path: location, code: 'schema_const_mismatch' });
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push({ path: location, code: 'schema_enum_mismatch' });
  }
  if (typeof value === 'string') {
    if (Number.isInteger(schema.minLength) && value.length < schema.minLength) errors.push({ path: location, code: 'schema_min_length' });
    if (Number.isInteger(schema.maxLength) && value.length > schema.maxLength) errors.push({ path: location, code: 'schema_max_length' });
    if (schema.pattern && !(new RegExp(schema.pattern)).test(value)) errors.push({ path: location, code: 'schema_pattern_mismatch' });
  }
  if (typeof value === 'number') {
    if (Number.isFinite(schema.minimum) && value < schema.minimum) errors.push({ path: location, code: 'schema_minimum' });
    if (Number.isFinite(schema.maximum) && value > schema.maximum) errors.push({ path: location, code: 'schema_maximum' });
  }
  if (Array.isArray(value)) {
    if (Number.isInteger(schema.minItems) && value.length < schema.minItems) errors.push({ path: location, code: 'schema_min_items' });
    if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) errors.push({ path: location, code: 'schema_max_items' });
    if (schema.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size !== value.length) errors.push({ path: location, code: 'schema_items_not_unique' });
    if (schema.items) value.forEach((item, index) => validateValue(item, schema.items, location + '[' + index + ']', errors));
  }
  if (isObject(value)) {
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) errors.push({ path: location + '.' + key, code: 'schema_required_property_missing' });
    }
    if (isObject(schema.properties)) {
      for (const [key, item] of Object.entries(value)) {
        if (Object.hasOwn(schema.properties, key)) validateValue(item, schema.properties[key], location + '.' + key, errors);
        else if (schema.additionalProperties === false) errors.push({ path: location + '.' + key, code: 'schema_additional_property_not_allowed' });
      }
    } else if (schema.additionalProperties === false && Object.keys(value).length) {
      errors.push({ path: location, code: 'schema_additional_property_not_allowed' });
    }
  }
  return errors;
}

