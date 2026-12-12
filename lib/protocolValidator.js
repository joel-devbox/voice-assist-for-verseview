'use strict';

/**
 * Zero-dependency JSON Schema validator for Python->Node and Node->UI events
 * plus protocolVersion handshake verification.
 */
const fs = require('node:fs');
const path = require('node:path');

const PROTOCOL_VERSION = '1.0';
const SCHEMAS_DIR = path.join(__dirname, '..', 'schemas');

const PYTHON_TO_NODE_SCHEMA = JSON.parse(
  fs.readFileSync(path.join(SCHEMAS_DIR, 'python-to-node.schema.json'), 'utf8')
);
const NODE_TO_UI_SCHEMA = JSON.parse(
  fs.readFileSync(path.join(SCHEMAS_DIR, 'node-to-ui.schema.json'), 'utf8')
);

function matchesType(val, expected) {
  if (Array.isArray(expected)) return expected.some((t) => matchesType(val, t));
  if (expected === 'null') return val === null;
  if (expected === 'array') return Array.isArray(val);
  if (expected === 'object') return val !== null && typeof val === 'object' && !Array.isArray(val);
  if (expected === 'number') return typeof val === 'number' && !Number.isNaN(val);
  return typeof val === expected;
}

function validateAgainstSubschema(val, schema, pathPrefix = '$') {
  const errors = [];
  if (schema.const !== undefined && val !== schema.const) {
    errors.push(`${pathPrefix}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(val)}`);
    return errors;
  }
  if (schema.enum && !schema.enum.includes(val)) {
    errors.push(`${pathPrefix}: value ${JSON.stringify(val)} not in enum ${JSON.stringify(schema.enum)}`);
    return errors;
  }
  if (schema.type && !matchesType(val, schema.type)) {
    errors.push(`${pathPrefix}: expected type ${JSON.stringify(schema.type)}, got ${val === null ? 'null' : typeof val}`);
    return errors;
  }
  if (schema.required && val && typeof val === 'object') {
    for (const reqKey of schema.required) {
      if (!(reqKey in val) || val[reqKey] === undefined) {
        errors.push(`${pathPrefix}.${reqKey}: missing required property`);
      }
    }
  }
  if (schema.properties && val && typeof val === 'object' && !Array.isArray(val)) {
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(val)) {
        if (!(k in schema.properties)) {
          errors.push(`${pathPrefix}.${k}: unexpected additional property`);
        }
      }
    }
    for (const [k, propSchema] of Object.entries(schema.properties)) {
      if (k in val && val[k] !== undefined) {
        errors.push(...validateAgainstSubschema(val[k], propSchema, `${pathPrefix}.${k}`));
      }
    }
  }
  if (schema.items && Array.isArray(val)) {
    val.forEach((item, idx) => {
      errors.push(...validateAgainstSubschema(item, schema.items, `${pathPrefix}[${idx}]`));
    });
  }
  return errors;
}

function validateUnion(eventObj, rootSchema) {
  if (!eventObj || typeof eventObj !== 'object' || Array.isArray(eventObj)) {
    return { ok: false, errors: ['$: event must be a JSON object'] };
  }
  const typeVal = eventObj.type;
  if (typeof typeVal !== 'string') {
    return { ok: false, errors: ['$.type: missing or non-string event type'] };
  }
  const variant = (rootSchema.oneOf || []).find((s) => s.properties?.type?.const === typeVal);
  if (!variant) {
    return { ok: false, errors: [`$.type: unknown event type ${JSON.stringify(typeVal)}`] };
  }
  const errors = validateAgainstSubschema(eventObj, variant, '$');
  return { ok: errors.length === 0, errors };
}

function validatePythonEvent(eventObj) {
  return validateUnion(eventObj, PYTHON_TO_NODE_SCHEMA);
}

function validateUiEvent(eventObj) {
  return validateUnion(eventObj, NODE_TO_UI_SCHEMA);
}

function checkProtocolVersion(received, expected = PROTOCOL_VERSION) {
  if (received === expected) {
    return { ok: true, expected, received };
  }
  return {
    ok: false,
    expected,
    received: received ?? null,
    message: `Protocol version mismatch: received ${JSON.stringify(received ?? null)}, expected ${JSON.stringify(expected)}. Please restart or update Voice Assist for VerseVIEW.`,
  };
}

module.exports = {
  PROTOCOL_VERSION,
  PYTHON_TO_NODE_SCHEMA,
  NODE_TO_UI_SCHEMA,
  validatePythonEvent,
  validateUiEvent,
  checkProtocolVersion,
};
