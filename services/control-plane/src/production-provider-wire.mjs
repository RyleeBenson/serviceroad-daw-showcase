import { HttpError, sha256Hex, stableJson } from './domain.mjs';

const ENDPOINT = 'https://<ai-resource>.services.ai.azure.com/openai/v1';
const COMPILER = 'production-normalized-parameters-v1';
const DOCUMENTATION = 'https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/structured-outputs';
const unsupported = new Set(['minLength', 'minlength', 'maxLength', 'pattern', 'format', 'minimum', 'maximum', 'multipleOf', 'patternProperties', 'unevaluatedProperties', 'propertyNames', 'minProperties', 'maxProperties', 'unevaluatedItems', 'contains', 'minContains', 'maxContains', 'minItems', 'maxItems', 'uniqueItems', 'allOf', 'not', 'if', 'then', 'else', 'dependentRequired', 'dependentSchemas']);
const hash = value => sha256Hex(stableJson(value));
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const fail = (message, details) => { throw new HttpError(400, 'production_wire_invalid', message, details); };
const profileFail = message => { throw new HttpError(503, 'production_wire_profile_required', message, { admission: 'not_started' }); };
const freeze = value => { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };

/** A shape-compatible profile is not a live musical or deployment qualification. */
export function createProductionWireProfile({ endpoint, deployment, model = 'gpt-6-luna', modelVersion, apiFamily = 'responses', apiVersion = 'v1' }) {
  if (endpoint !== ENDPOINT || deployment !== 'serviceroad-coproducer-luna' || model !== 'gpt-6-luna' || apiFamily !== 'responses' || apiVersion !== 'v1') profileFail('The producer wire profile does not identify the configured private deployment and Responses API.');
  if (typeof modelVersion !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(modelVersion)) profileFail('Pin the verified producer deployment model version before admitting a new request.');
  const body = { schemaVersion: 1, provider: 'azure_openai', endpoint, deployment, apiFamily, apiVersion, model, modelVersion, compiler: COMPILER, documentation: { url: DOCUMENTATION, checkedAt: '2026-10-07' }, envelope: { maxProperties: 100, maxObjectDepth: 5, maxEnums: 1000, maxSchemaStringCharacters: 120000, maxLargeEnumCharacters: 15000, maxSchemaBytes: 262144 } };
  return freeze({ ...body, profileHash: hash(body) });
}

export function productionWireProfileFromConfig(config) {
  return createProductionWireProfile({ endpoint: config.coproducerEndpoint, deployment: config.coproducerDeployment, modelVersion: config.coproducerModelVersion });
}

function validateProfile(profile) {
  const expected = createProductionWireProfile(profile ?? {});
  if (stableJson(expected) !== stableJson(profile)) profileFail('The retained wire profile was changed or uses an unknown compiler/envelope.');
  return expected;
}

function resolveRef(root, ref) {
  if (typeof ref !== 'string' || !/^#\/\$defs\/[A-Za-z0-9_-]+$/.test(ref) || !Object.hasOwn(root.$defs ?? {}, ref.slice(8))) fail('Only existing local schema definitions are supported.');
  return root.$defs[ref.slice(8)];
}

const schemaKeywords = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'pattern', 'maxItems', 'minItems', 'minimum', 'maximum', 'minLength', 'maxLength', '$defs', 'description', 'title', '$ref', 'anyOf']);
const objectType = schema => (Array.isArray(schema.type) ? schema.type : [schema.type]).includes('object');

// Validate the complete canonical grammar before normalization removes parameters.
// Unsupported constraints must block admission, not be discovered after paid work.
function assertSchemaSubset(schema) {
  const visit = (node, parents = new Set()) => {
    if (!node || typeof node !== 'object' || Array.isArray(node) || Object.getPrototypeOf(node) !== Object.prototype) fail('Schema nodes must be plain objects.');
    if (parents.has(node) || parents.size > 64) fail('Recursive or excessively nested producer schemas are unsupported.');
    const chain = new Set(parents).add(node);
    for (const key of Object.keys(node)) if (!schemaKeywords.has(key)) fail(`Unsupported canonical schema keyword ${key}.`);
    const union = Object.hasOwn(node, '$ref') ? '$ref' : Object.hasOwn(node, 'anyOf') ? 'anyOf' : null;
    if (union) {
      if (Object.keys(node).some(key => ![union, '$defs', 'description', 'title'].includes(key))) fail('Schema references and unions cannot silently bypass sibling constraints.');
      if (union === '$ref') visit(resolveRef(schema, node.$ref), chain);
      else {
        if (!Array.isArray(node.anyOf) || !node.anyOf.length) fail('Schema anyOf requires typed alternatives.');
        node.anyOf.forEach(child => visit(child, chain));
      }
    } else {
      const types = Array.isArray(node.type) ? node.type : [node.type];
      if (!types.length || new Set(types).size !== types.length || types.some(type => !['string', 'number', 'integer', 'object', 'array', 'boolean', 'null'].includes(type))) fail('Unsupported canonical schema type.');
      if (objectType(node)) {
        if (!node.properties || typeof node.properties !== 'object' || Array.isArray(node.properties) || node.additionalProperties !== false || !Array.isArray(node.required) || stableJson([...node.required].sort()) !== stableJson(Object.keys(node.properties).sort())) fail('Every schema object must require exactly its properties and disallow additional fields.');
        Object.values(node.properties).forEach(child => visit(child, chain));
      } else if (['properties', 'required', 'additionalProperties'].some(key => Object.hasOwn(node, key))) fail('Object schema fields require an object type.');
      if (types.includes('array')) visit(node.items, chain);
      else if (Object.hasOwn(node, 'items')) fail('Array schema items require an array type.');
    }
    if (node.$defs) Object.values(node.$defs).forEach(child => visit(child, chain));
  };
  visit(schema);
}

/** Counts emitted definitions once; separately resolves every reachable branch for depth. */
export function inspectProductionWireSchema(schema) {
  let propertyCount = 0, enumCount = 0, stringCharacters = 0, largeEnumCharacters = 0;
  const unsupportedKeywords = new Set();
  const scan = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(scan); return; }
    if (value.properties) { propertyCount += Object.keys(value.properties).length; stringCharacters += Object.keys(value.properties).join('').length; }
    if (value.$defs) stringCharacters += Object.keys(value.$defs).join('').length;
    if (value.enum) { enumCount += value.enum.length; const chars = value.enum.filter(x => typeof x === 'string').join('').length; stringCharacters += chars; if (value.enum.length > 250) largeEnumCharacters = Math.max(largeEnumCharacters, chars); }
    if (typeof value.const === 'string') stringCharacters += value.const.length;
    for (const [key, child] of Object.entries(value)) {
      if (unsupported.has(key) || !schemaKeywords.has(key)) unsupportedKeywords.add(key);
      if (key === 'properties' || key === '$defs') Object.values(child).forEach(scan);
      else if (key === 'items' || key === 'anyOf') scan(child);
    }
  };
  const depth = (node, parents = new Set(), level = 0) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return level;
    if (parents.has(node)) fail('Recursive producer schemas cannot be budgeted by this compiler.');
    const chain = new Set(parents).add(node);
    const union = Object.hasOwn(node, '$ref') ? '$ref' : Object.hasOwn(node, 'anyOf') ? 'anyOf' : null;
    if (union && Object.keys(node).some(key => ![union, '$defs', 'description', 'title'].includes(key))) fail('Schema references and unions cannot silently bypass sibling constraints.');
    if (node.$ref) return depth(resolveRef(schema, node.$ref), chain, level);
    const next = level + (objectType(node) ? 1 : 0);
    if (objectType(node) && (node.additionalProperties !== false || stableJson([...node.required ?? []].sort()) !== stableJson(Object.keys(node.properties ?? {}).sort()))) fail('Every wire object must have exactly its required properties and additionalProperties false.');
    return Math.max(next, ...Object.values(node.properties ?? {}).map(x => depth(x, chain, next)), ...(node.anyOf ?? []).map(x => depth(x, chain, next)), ...(node.items ? [depth(node.items, chain, next)] : []));
  };
  if (schema?.type !== 'object' || schema.anyOf) fail('The wire schema requires a non-union object root.');
  scan(schema);
  return { schemaSha256: hash(schema), schemaBytes: Buffer.byteLength(stableJson(schema)), propertyCount, objectDepth: depth(schema), enumCount, stringCharacters, largeEnumCharacters, unsupportedKeywords: [...unsupportedKeywords].sort() };
}

export function preflightProductionWireSchema(schema, profile) {
  validateProfile(profile);
  const counts = inspectProductionWireSchema(schema), bound = profile.envelope;
  if (counts.propertyCount > bound.maxProperties || counts.objectDepth > bound.maxObjectDepth || counts.enumCount > bound.maxEnums || counts.stringCharacters > bound.maxSchemaStringCharacters || counts.largeEnumCharacters > bound.maxLargeEnumCharacters || counts.schemaBytes > bound.maxSchemaBytes || counts.unsupportedKeywords.length) throw new HttpError(413, 'production_wire_schema_unsupported', 'This producer schema exceeds the pinned deployment profile. No provider request was admitted.', { admission: 'not_started', counts, profileHash: profile.profileHash });
  return freeze({ ...counts, profileHash: profile.profileHash, compiler: COMPILER, outcome: 'shape_preflight_passed', liveDeploymentQualified: false });
}

function pruneDefinitions(schema) {
  const needed = new Set();
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    if (value.$ref) { const name = value.$ref.slice(8); if (!needed.has(name)) { needed.add(name); visit(resolveRef(schema, value.$ref)); } }
    for (const [key, child] of Object.entries(value)) if (key !== '$defs') visit(child);
  };
  visit(schema);
  if (needed.size) schema.$defs = Object.fromEntries([...needed].map(name => [name, schema.$defs[name]])); else delete schema.$defs;
}

/** Normalize only operation parameters; preserve complete musical context and canonical schema. */
export function productionWireSchema(canonicalSchema) {
  assertSchemaSubset(canonicalSchema);
  const schema = structuredClone(canonicalSchema), branches = schema?.properties?.operations?.items?.anyOf;
  if (!Array.isArray(branches) || !branches.length) fail('The canonical producer operation union is missing.');
  const operation = structuredClone(branches[0]);
  delete operation.properties.parameters;
  operation.required = operation.required.filter(key => key !== 'parameters');
  operation.properties.kind = { type: 'string', enum: branches.flatMap(branch => branch.properties.kind.enum) };
  // Pairing each kind with its exact parameters is revalidated before handle expansion.
  schema.properties.operations.items = operation;
  schema.properties.wireVersion = { type: 'integer', enum: [1] };
  schema.properties.parameterNodes = { type: 'array', items: object({ operationId: structuredClone(operation.properties.id), path: { type: 'array', items: { type: 'string' } }, kind: { type: 'string', enum: ['object', 'array', 'string', 'number', 'boolean', 'null'] }, stringValue: { type: ['string', 'null'] }, numberValue: { type: ['number', 'null'] }, booleanValue: { type: ['boolean', 'null'] } }) };
  schema.required.push('wireVersion', 'parameterNodes');
  const strip = value => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(strip); return; }
    for (const key of Object.keys(value)) {
      if (unsupported.has(key)) delete value[key];
      else if (key === 'properties' || key === '$defs') Object.values(value[key]).forEach(strip);
      else if (key === 'items' || key === 'anyOf') strip(value[key]);
    }
  };
  strip(schema); pruneDefinitions(schema);
  return schema;
}

// This intentionally implements only the finite JSON-schema subset emitted by the
// canonical producer. Unknown schema keywords reject rather than weaken admission.
function conforms(value, schema, root = schema, path = '$') {
  if (path === '$' && root === schema) assertSchemaSubset(schema);
  if (schema.$ref) return conforms(value, resolveRef(root, schema.$ref), root, path);
  if (schema.anyOf) { if (!schema.anyOf.some(child => { try { conforms(value, child, root, path); return true; } catch { return false; } })) fail(`${path}: no canonical typed alternative matches.`); return; }
  const known = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'pattern', 'maxItems', 'minItems', 'minimum', 'maximum', 'minLength', 'maxLength', '$defs', 'description', 'title']);
  for (const key of Object.keys(schema)) if (!known.has(key)) fail(`Unsupported canonical schema keyword ${key}.`);
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const matches = type => type === 'null' ? value === null : type === 'array' ? Array.isArray(value) : type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype : type === 'integer' ? Number.isSafeInteger(value) : type === 'number' ? typeof value === 'number' && Number.isFinite(value) : typeof value === type;
  if (!types.some(matches)) fail(`${path}: canonical type mismatch.`);
  if (schema.enum && !schema.enum.some(item => stableJson(item) === stableJson(value)) || Object.hasOwn(schema, 'const') && stableJson(schema.const) !== stableJson(value)) fail(`${path}: canonical membership mismatch.`);
  if (typeof value === 'string' && (schema.pattern && !new RegExp(schema.pattern).test(value) || schema.minLength !== undefined && value.length < schema.minLength || schema.maxLength !== undefined && value.length > schema.maxLength)) fail(`${path}: canonical string constraint failed.`);
  if (typeof value === 'number' && (schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum)) fail(`${path}: canonical numeric bounds failed.`);
  if (Array.isArray(value)) { if (schema.minItems !== undefined && value.length < schema.minItems || schema.maxItems !== undefined && value.length > schema.maxItems) fail(`${path}: canonical array bounds failed.`); value.forEach((item, index) => conforms(item, schema.items, root, `${path}[${index}]`)); }
  else if (value && typeof value === 'object') { if ((schema.required ?? []).some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !Object.hasOwn(schema.properties ?? {}, key))) fail(`${path}: canonical object fields differ.`); for (const [key, child] of Object.entries(value)) conforms(child, schema.properties[key], root, `${path}.${key}`); }
}

export function prepareProductionProviderRequest({ instructions, input, schema, profile }) {
  validateProfile(profile);
  const wireSchema = productionWireSchema(schema), preflight = preflightProductionWireSchema(wireSchema, profile);
  const wireContract = { version: 1, compiler: COMPILER, canonicalSchema: schema, canonicalSchemaHash: hash(schema), encoding: 'Keep the complete unbound decision fields except operations[].parameters. Encode each operation parameters tree in parameterNodes, in parent-before-child order. Each node has operationId, path (object keys or decimal array indexes), kind, and exactly one applicable typed scalar slot; all other slots are null. Include containers and empty containers. The root parameters object has path []. Arrays have contiguous zero-based indexes. No JSON strings, aliases, extra fields, omitted parameters, or invented bindings. The canonicalSchema is authoritative and validated after lossless expansion. wireVersion must be 1.' };
  const preparedInput = { ...structuredClone(input), wireContract };
  if (Buffer.byteLength(stableJson(preparedInput)) > 2 * 1024 * 1024) throw new HttpError(413, 'production_context_too_large', 'The complete producer context exceeds its bound; no musical data was truncated.', { admission: 'not_started' });
  return freeze({ instructions: `${instructions}\nTransport: ${wireContract.encoding}`, input: preparedInput, schema: wireSchema, canonicalSchema: structuredClone(schema), profile, preflight, contractVersion: 3 });
}

export function assertProductionWireDeployment(profile, { endpoint, deployment, model, version }) {
  validateProfile(profile);
  if (profile.endpoint !== endpoint || profile.deployment !== deployment || profile.model !== model || profile.modelVersion !== version) profileFail('The resolved deployment differs from the exact admitted wire profile. Refresh its verified pin before a new request.');
}

/** Fixture encoder only, never a means of repairing a rejected provider response. */
export function encodeProductionWireCandidate(candidate, { schema, profile }) {
  validateProfile(profile); conforms(candidate, schema);
  const result = structuredClone(candidate), parameterNodes = [];
  const visit = (operationId, value, path) => {
    const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    parameterNodes.push({ operationId, path, kind, stringValue: kind === 'string' ? value : null, numberValue: kind === 'number' ? value : null, booleanValue: kind === 'boolean' ? value : null });
    if (kind === 'object' || kind === 'array') for (const [key, child] of Object.entries(value)) visit(operationId, child, [...path, key]);
  };
  result.operations.forEach(op => { visit(op.id, op.parameters, []); delete op.parameters; });
  return { ...result, wireVersion: 1, parameterNodes };
}

export function expandProductionWireCandidate(value, { schema, profile }) {
  const wireSchema = productionWireSchema(schema); preflightProductionWireSchema(wireSchema, profile);
  if (Buffer.byteLength(stableJson(value)) > 2 * 1024 * 1024) fail('The retained wire response exceeds its byte bound.');
  conforms(value, wireSchema);
  if (value.parameterNodes.length > 16384) fail('Too many parameter nodes.');
  const { wireVersion: _version, parameterNodes, ...candidate } = structuredClone(value), roots = new Map();
  const operations = new Map(candidate.operations.map(op => [op.id, op]));
  if (operations.size !== candidate.operations.length) fail('Duplicate operation declarations.');
  const seen = new Set();
  for (const node of parameterNodes) {
    if (!operations.has(node.operationId) || node.path.length > 16 || node.path.some(key => !key.length || key.length > 192 || ['__proto__', 'prototype', 'constructor'].includes(key))) fail('Parameter node has an unknown operation or invalid path.');
    const slots = { string: 'stringValue', number: 'numberValue', boolean: 'booleanValue' }, active = slots[node.kind];
    for (const key of Object.values(slots)) if (key !== active && node[key] !== null || key === active && node[key] === null) fail('Parameter node has inconsistent typed scalar slots.');
    const item = node.kind === 'object' ? {} : node.kind === 'array' ? [] : active ? node[active] : null;
    const key = stableJson([node.operationId, node.path]); if (seen.has(key)) fail('Duplicate parameter path.'); seen.add(key);
    if (!node.path.length) { if (node.kind !== 'object') fail('Parameters must have an object root.'); roots.set(node.operationId, item); continue; }
    let parent = roots.get(node.operationId);
    for (const segment of node.path.slice(0, -1)) { if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, segment)) fail('Parameter parent must precede its children.'); parent = parent[segment]; }
    const segment = node.path.at(-1);
    if (!parent || typeof parent !== 'object' || Object.hasOwn(parent, segment) || Array.isArray(parent) && (!/^(0|[1-9][0-9]*)$/.test(segment) || Number(segment) !== parent.length)) fail('Parameter children require unique keys or contiguous array indexes.');
    parent[segment] = item;
  }
  for (const op of candidate.operations) { if (!roots.has(op.id)) fail('Every operation requires its complete parameters object.'); op.parameters = roots.get(op.id); }
  conforms(candidate, schema);
  return candidate;
}
