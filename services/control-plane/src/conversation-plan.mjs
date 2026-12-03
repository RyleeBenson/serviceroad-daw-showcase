import { HttpError, requireUuid, stableUuid } from './domain.mjs';
import { compileConversationPassage, validateConversationPassage } from './conversation-passage.mjs';
import { compileConnectedSong, validateConnectedSong } from './connected-song.mjs';

const draftKeys = ['schemaVersion', 'style', 'tempoBpm', 'feltPulse', 'materials', 'pinnedRequirements', 'unresolvedChoices', 'proposedChoices', 'sectionIdentities', 'sequence', 'passages', 'connectedSong'];
const identityKeys = ['id', 'name', 'role', 'lyricsState', 'recurringIdeas'];
const sequenceKeys = ['id', 'sectionId', 'order', 'approximateBars', 'treatment'];
const passageIds = values => values.map(item => item.id);

function invalid(path, message, status = 400, code = 'invalid_plan') {
  throw new HttpError(status, code, `${path}: ${message}`);
}

function object(value, path, keys, status = 400, code = 'invalid_plan') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.', status, code);
  const unknown = Object.keys(value).filter(key => !keys.includes(key));
  if (unknown.length) invalid(path, `contains unknown field(s): ${unknown.join(', ')}.`, status, code);
  return value;
}

function text(value, path, maximum, { required = true, status = 400, code = 'invalid_plan' } = {}) {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    invalid(path, `must be ${required ? 'non-empty and ' : ''}plain text no longer than ${maximum} characters.`, status, code);
  }
  return value;
}

function boundedArray(value, path, maximum, itemMaximum, { minimum = 0, status = 400, code = 'invalid_plan' } = {}) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    invalid(path, `must contain ${minimum ? `${minimum} through ` : 'at most '}${maximum} entries.`, status, code);
  }
  return value.map((item, index) => text(item, `${path}[${index}]`, itemMaximum, { status, code }));
}

function uuid(value, path, status = 400, code = 'invalid_plan') {
  try { return requireUuid(value, path); }
  catch { invalid(path, 'must be a UUID.', status, code); }
}

function integer(value, path, minimum, maximum, status = 400, code = 'invalid_plan') {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    invalid(path, `must be an integer in [${minimum}, ${maximum}].`, status, code);
  }
  return value;
}

/** Unknown outline length is intentionally not a fabricated bar count. A
 * concrete passage/score still validates its own required timing separately. */
function outlineBarRange(value, path, status = 400, code = 'invalid_plan') {
  if (value === null) return null;
  const range = object(value, path, ['min', 'max'], status, code);
  const min = integer(range.min, `${path}.min`, 1, 256, status, code);
  const max = integer(range.max, `${path}.max`, min, 256, status, code);
  return { min, max };
}

function sameId(left, right) {
  return typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Validate the separate conversational outline stored beside a Song Plan.
 * When a Plan document is supplied, its real definitions and instances must
 * match the draft IDs and order exactly.
 */
export function validateConversationDraft(value, document = null, { status = 400, code = 'invalid_plan' } = {}) {
  const draft = object(value, 'document.conversationDraft', draftKeys, status, code);
  if (draft.schemaVersion !== 1) invalid('document.conversationDraft.schemaVersion', 'must equal 1.', status, code);
  text(draft.style, 'document.conversationDraft.style', 600, { required: false, status, code });
  if (draft.tempoBpm !== null) integer(draft.tempoBpm, 'document.conversationDraft.tempoBpm', 30, 300, status, code);
  if (draft.feltPulse !== null) text(draft.feltPulse, 'document.conversationDraft.feltPulse', 120, { required: false, status, code });

  const materials = object(draft.materials, 'document.conversationDraft.materials', ['lyrics', 'referenceNotes'], status, code);
  text(materials.lyrics, 'document.conversationDraft.materials.lyrics', 40000, { required: false, status, code });
  text(materials.referenceNotes, 'document.conversationDraft.materials.referenceNotes', 20000, { required: false, status, code });

  boundedArray(draft.pinnedRequirements, 'document.conversationDraft.pinnedRequirements', 32, 500, { status, code });
  boundedArray(draft.unresolvedChoices, 'document.conversationDraft.unresolvedChoices', 32, 500, { status, code });

  if (!Array.isArray(draft.sectionIdentities) || draft.sectionIdentities.length > 32) {
    invalid('document.conversationDraft.sectionIdentities', 'must be an array with at most 32 section identities.', status, code);
  }
  const identityById = new Map();
  const allIds = new Set();
  const identities = draft.sectionIdentities.map((raw, index) => {
    const path = `document.conversationDraft.sectionIdentities[${index}]`;
    const identity = object(raw, path, identityKeys, status, code);
    const id = uuid(identity.id, `${path}.id`, status, code);
    if (allIds.has(id)) invalid(`${path}.id`, 'must be unique within the outline.', status, code);
    allIds.add(id);
    const name = text(identity.name, `${path}.name`, 160, { status, code });
    const role = text(identity.role, `${path}.role`, 80, { status, code });
    if (!['unresolved', 'intentionally_instrumental'].includes(identity.lyricsState)) {
      invalid(`${path}.lyricsState`, 'must be unresolved or intentionally_instrumental.', status, code);
    }
    const recurringIdeas = boundedArray(identity.recurringIdeas, `${path}.recurringIdeas`, 16, 400, { status, code });
    const normalized = { id, name, role, lyricsState: identity.lyricsState, recurringIdeas };
    identityById.set(id, normalized);
    return normalized;
  });

  if (!Array.isArray(draft.sequence) || draft.sequence.length > 128) {
    invalid('document.conversationDraft.sequence', 'must be an array with at most 128 section occurrences.', status, code);
  }
  const occurrenceCounts = new Map();
  const sequence = draft.sequence.map((raw, index) => {
    const path = `document.conversationDraft.sequence[${index}]`;
    const instance = object(raw, path, sequenceKeys, status, code);
    const id = uuid(instance.id, `${path}.id`, status, code);
    if (allIds.has(id)) invalid(`${path}.id`, 'must be unique within the outline.', status, code);
    allIds.add(id);
    const sectionId = uuid(instance.sectionId, `${path}.sectionId`, status, code);
    if (!identityById.has(sectionId)) invalid(`${path}.sectionId`, 'must reference a section identity in this outline.', status, code);
    if (instance.order !== index + 1) invalid(`${path}.order`, `must be contiguous and equal ${index + 1}.`, status, code);
    const approximateBars = outlineBarRange(instance.approximateBars, `${path}.approximateBars`, status, code);
    const treatment = text(instance.treatment, `${path}.treatment`, 2000, { required: false, status, code });
    occurrenceCounts.set(sectionId, (occurrenceCounts.get(sectionId) || 0) + 1);
    return { id, sectionId, order: index + 1, approximateBars, treatment };
  });
  if (!identities.length || !sequence.length) invalid('document.conversationDraft', 'must include at least one section identity and one section occurrence.', status, code);
  if (identities.some(item => !occurrenceCounts.has(item.id))) invalid('document.conversationDraft.sectionIdentities', 'contains an identity that is not used by the section sequence.', status, code);

  if (!Array.isArray(draft.passages) || draft.passages.length > 128) {
    invalid('document.conversationDraft.passages', 'must be an array with at most 128 passage artifacts.', status, code);
  }
  const sequenceIds = new Set(sequence.map(item => item.id));
  const passageBySequenceId = new Set();
  const passages = draft.passages.map((passage, index) => {
    let canonical;
    try { canonical = validateConversationPassage(passage, { allowedSequenceIds: [...sequenceIds] }); }
    catch (error) { invalid(`document.conversationDraft.passages[${index}]`, error.message || 'is not a valid canonical passage artifact.', status, code); }
    if (passageBySequenceId.has(canonical.sequenceId)) {
      invalid(`document.conversationDraft.passages[${index}].sequenceId`, 'must be unique; revise the existing passage instead of adding a duplicate.', status, code);
    }
    passageBySequenceId.add(canonical.sequenceId);
    return canonical;
  });

  const normalized = {
    schemaVersion: 1,
    style: draft.style,
    tempoBpm: draft.tempoBpm,
    feltPulse: draft.feltPulse,
    materials: { lyrics: materials.lyrics, referenceNotes: materials.referenceNotes },
    pinnedRequirements: [...draft.pinnedRequirements],
    unresolvedChoices: [...draft.unresolvedChoices],
    ...(draft.proposedChoices !== undefined ? { proposedChoices: boundedArray(draft.proposedChoices, 'document.conversationDraft.proposedChoices', 32, 500, { status, code }) } : {}),
    sectionIdentities: identities,
    sequence,
    passages
  };

  if (document !== null) {
    const definitions = document.sectionDefinitions;
    const instances = document.sectionInstances;
    if (!Array.isArray(definitions) || definitions.length !== identities.length) {
      invalid('document.sectionDefinitions', 'must match conversationDraft.sectionIdentities by ID.', status, code);
    }
    if (!Array.isArray(instances) || instances.length !== sequence.length) {
      invalid('document.sectionInstances', 'must match conversationDraft.sequence by ID and order.', status, code);
    }
    const definitionsById = new Map(definitions.map(item => [String(item.id).toLowerCase(), item]));
    const instancesById = new Map(instances.map(item => [String(item.id).toLowerCase(), item]));
    for (const identity of identities) {
      const definition = definitionsById.get(identity.id);
      if (!definition
          || definition.name !== identity.name
          || definition.kind !== identity.role
          || definition.lyricsState !== identity.lyricsState
          || definition.status !== 'open'
          || definition.preserveState !== 'open'
          || definition.abc?.state !== 'none') {
        invalid('document.sectionDefinitions', 'must preserve each conversation draft identity as an open Song Plan definition.', status, code);
      }
    }
    const counts = new Map();
    for (const [index, item] of sequence.entries()) {
      const instance = instancesById.get(item.id);
      const occurrence = (counts.get(item.sectionId) || 0) + 1;
      counts.set(item.sectionId, occurrence);
      if (!instance
          || !sameId(instance.sectionDefinitionId, item.sectionId)
          || instance.order !== index + 1
          || instance.occurrence !== occurrence
          || instance.treatment !== item.treatment) {
        invalid('document.sectionInstances', 'must match conversationDraft.sequence by ID, identity, and order.', status, code);
      }
    }
  }

  if (draft.connectedSong !== undefined) normalized.connectedSong = validateConnectedSong(draft.connectedSong, { draft: normalized });
  return normalized;
}

/** Returns true only for a blank Plan or a draft-owned, unlocked outline. */
export function canProposeConversationOutline(document) {
  try {
    if (!document || typeof document !== 'object' || Array.isArray(document)) return false;
    if (Object.hasOwn(document, 'composition')) return false;
    if ((document.previewDirections || []).length || (document.inspirations || []).length) return false;
    const definitions = document.sectionDefinitions;
    const instances = document.sectionInstances;
    if (!Array.isArray(definitions) || !Array.isArray(instances)) return false;

    if (!Object.hasOwn(document, 'conversationDraft')) return definitions.length === 0 && instances.length === 0;
    const draft = validateConversationDraft(document.conversationDraft, document);
    if (definitions.some(definition => Object.hasOwn(definition, 'lyricsText')
        || definition.status !== 'open'
        || definition.preserveState !== 'open'
        || definition.abc?.state !== 'none'
        || definition.abc?.assetId != null)) return false;
    if (instances.some(instance => instance.preserveMelody === true || Object.hasOwn(instance, 'lyricsText'))) return false;
    const expected = planSectionsFromDraft(draft);
    if (canonicalJson(expected.definitions) !== canonicalJson(definitions)
        || canonicalJson(expected.instances) !== canonicalJson(instances)) return false;
    return true;
  } catch {
    return false;
  }
}

/** Automatic outline persistence is limited to drafts that do not own a saved passage. */
export function isConversationOutlineReplaceable(document) {
  return canProposeConversationOutline(document) && !document.conversationDraft?.connectedSong && (document.conversationDraft?.passages || []).length === 0;
}

function modelText(value, path, maximum) {
  return text(value, path, maximum, { status: 502, code: 'coproducer_response_invalid' });
}

function modelArray(value, path, maximum, itemMaximum) {
  return boundedArray(value, path, maximum, itemMaximum, { status: 502, code: 'coproducer_response_invalid' });
}

function modelUuidOrNull(value, path) {
  return value === null ? null : uuid(value, path, 502, 'coproducer_response_invalid');
}

function normalizedKey(value, path) {
  const key = modelText(value, path, 48);
  if (!/^[a-z][a-z0-9_-]*$/.test(key)) invalid(path, 'must be a stable lowercase key beginning with a letter.', 502, 'coproducer_response_invalid');
  return key;
}

function upsertTextList(existing, proposed) {
  const result = [];
  const seen = new Set();
  for (const item of [...existing, ...proposed]) {
    const key = item.normalize('NFKC').trim().toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

function modelOutline(raw, { existingDraft, idSeed, materials }) {
  const path = 'response.outline';
  const outline = object(raw, path, ['style', 'tempoBpm', 'feltPulse', 'pinnedRequirements', 'unresolvedChoices', 'proposedChoices', 'sectionIdentities', 'sequence'], 502, 'coproducer_response_invalid');
  const style = modelText(outline.style, `${path}.style`, 600);
  const tempoBpm = outline.tempoBpm === null ? null : integer(outline.tempoBpm, `${path}.tempoBpm`, 30, 300, 502, 'coproducer_response_invalid');
  const feltPulse = outline.feltPulse === null ? null : modelText(outline.feltPulse, `${path}.feltPulse`, 120);
  const pinnedRequirements = modelArray(outline.pinnedRequirements, `${path}.pinnedRequirements`, 32, 500);
  const unresolvedChoices = modelArray(outline.unresolvedChoices, `${path}.unresolvedChoices`, 32, 500);
  if (!Array.isArray(outline.sectionIdentities) || outline.sectionIdentities.length < 1 || outline.sectionIdentities.length > 32) {
    invalid(`${path}.sectionIdentities`, 'must contain 1 through 32 section identities.', 502, 'coproducer_response_invalid');
  }
  const previousIdentityIds = new Set((existingDraft?.sectionIdentities || []).map(item => item.id.toLowerCase()));
  const keys = new Set();
  const idMap = new Map();
  const sectionIdentities = outline.sectionIdentities.map((rawIdentity, index) => {
    const identityPath = `${path}.sectionIdentities[${index}]`;
    const item = object(rawIdentity, identityPath, ['key', 'id', 'name', 'role', 'lyricsState', 'recurringIdeas'], 502, 'coproducer_response_invalid');
    const key = normalizedKey(item.key, `${identityPath}.key`);
    if (keys.has(key)) invalid(`${identityPath}.key`, 'must be unique.', 502, 'coproducer_response_invalid');
    keys.add(key);
    const suppliedId = modelUuidOrNull(item.id, `${identityPath}.id`);
    let id = suppliedId;
    if (suppliedId) {
      if (!previousIdentityIds.has(suppliedId)) invalid(`${identityPath}.id`, 'must identify an existing conversation section identity.', 502, 'coproducer_response_invalid');
    } else {
      id = stableUuid(`${idSeed}:conversation-section:${key}`);
    }
    if (idMap.has(key)) invalid(`${identityPath}.key`, 'must be unique.', 502, 'coproducer_response_invalid');
    idMap.set(key, id);
    if (!['unresolved', 'intentionally_instrumental'].includes(item.lyricsState)) {
      invalid(`${identityPath}.lyricsState`, 'must be unresolved or intentionally_instrumental.', 502, 'coproducer_response_invalid');
    }
    return {
      id,
      name: modelText(item.name, `${identityPath}.name`, 160),
      role: modelText(item.role, `${identityPath}.role`, 80),
      lyricsState: item.lyricsState,
      recurringIdeas: modelArray(item.recurringIdeas, `${identityPath}.recurringIdeas`, 16, 400)
    };
  });
  for (const id of previousIdentityIds) {
    if (!sectionIdentities.some(item => item.id.toLowerCase() === id)) {
      invalid(`${path}.sectionIdentities`, 'must retain every existing section identity ID; ask for clarification before removing one.', 502, 'coproducer_response_invalid');
    }
  }

  if (!Array.isArray(outline.sequence) || outline.sequence.length < 1 || outline.sequence.length > 128) {
    invalid(`${path}.sequence`, 'must contain 1 through 128 section occurrences.', 502, 'coproducer_response_invalid');
  }
  const previousSequenceIds = new Set((existingDraft?.sequence || []).map(item => item.id.toLowerCase()));
  const sequenceKeys = new Set();
  const sequence = outline.sequence.map((rawInstance, index) => {
    const instancePath = `${path}.sequence[${index}]`;
    const item = object(rawInstance, instancePath, ['key', 'id', 'sectionKey', 'order', 'approximateBars', 'treatment'], 502, 'coproducer_response_invalid');
    const key = normalizedKey(item.key, `${instancePath}.key`);
    if (sequenceKeys.has(key)) invalid(`${instancePath}.key`, 'must be unique.', 502, 'coproducer_response_invalid');
    sequenceKeys.add(key);
    const suppliedId = modelUuidOrNull(item.id, `${instancePath}.id`);
    let id = suppliedId;
    if (suppliedId) {
      if (!previousSequenceIds.has(suppliedId)) invalid(`${instancePath}.id`, 'must identify an existing conversation section occurrence.', 502, 'coproducer_response_invalid');
    } else {
      id = stableUuid(`${idSeed}:conversation-instance:${key}`);
    }
    const sectionKey = normalizedKey(item.sectionKey, `${instancePath}.sectionKey`);
    const sectionId = idMap.get(sectionKey);
    if (!sectionId) invalid(`${instancePath}.sectionKey`, 'must reference a section identity key in this outline.', 502, 'coproducer_response_invalid');
    if (item.order !== index + 1) invalid(`${instancePath}.order`, `must equal ${index + 1}.`, 502, 'coproducer_response_invalid');
    const approximateBars = outlineBarRange(item.approximateBars, `${instancePath}.approximateBars`, 502, 'coproducer_response_invalid');
    return {
      id,
      sectionId,
      order: index + 1,
      approximateBars,
      treatment: modelText(item.treatment, `${instancePath}.treatment`, 2000)
    };
  });
  for (const id of previousSequenceIds) {
    if (!sequence.some(item => item.id.toLowerCase() === id)) {
      invalid(`${path}.sequence`, 'must retain every existing section occurrence ID; ask for clarification before removing one.', 502, 'coproducer_response_invalid');
    }
  }

  for (const passage of existingDraft?.passages || []) {
    const previousInstance = existingDraft.sequence.find(item => item.id.toLowerCase() === passage.sequenceId.toLowerCase());
    const nextInstance = sequence.find(item => item.id.toLowerCase() === passage.sequenceId.toLowerCase());
    if (!nextInstance
        || !previousInstance
        || nextInstance.sectionId.toLowerCase() !== previousInstance.sectionId.toLowerCase()) {
      invalid(`${path}.sequence`, 'must keep each saved passage attached to its original section identity.', 502, 'coproducer_response_invalid');
    }
    if (nextInstance.approximateBars ? nextInstance.approximateBars.max < passage.barCount : previousInstance.approximateBars !== null) {
      invalid(`${path}.sequence`, 'A saved passage keeps any existing concrete outline range; a proposed maximum must remain at least as long as that passage.', 502, 'coproducer_response_invalid');
    }
  }

  const oldRequirements = existingDraft?.pinnedRequirements || [];
  return validateConversationDraft({
    schemaVersion: 1,
    style,
    tempoBpm,
    feltPulse,
    materials: { lyrics: materials.lyrics, referenceNotes: materials.referenceNotes },
    pinnedRequirements: upsertTextList(oldRequirements, pinnedRequirements),
    unresolvedChoices,
    ...(outline.proposedChoices !== undefined ? { proposedChoices: modelArray(outline.proposedChoices, `${path}.proposedChoices`, 32, 500) }
      : existingDraft?.proposedChoices !== undefined ? { proposedChoices: [...existingDraft.proposedChoices] } : {}),
    sectionIdentities,
    sequence,
    passages: structuredClone(existingDraft?.passages || []),
    ...(existingDraft?.connectedSong ? { connectedSong: existingDraft.connectedSong } : {})
  }, null, { status: 502, code: 'coproducer_response_invalid' });
}

export function planSectionsFromDraft(draft) {
  const definitions = draft.sectionIdentities.map(identity => ({
    id: identity.id,
    name: identity.name,
    kind: identity.role,
    status: 'open',
    lyricsState: identity.lyricsState,
    musicalNotes: identity.recurringIdeas.length ? `Recurring ideas: ${identity.recurringIdeas.join('; ')}` : '',
    preserveState: 'open',
    abc: { state: 'none' },
    ...(draft.style ? { style: draft.style } : {}),
    ...(draft.tempoBpm ? { tempoBpm: draft.tempoBpm } : {}),
    ...(draft.feltPulse ? { feltPulse: draft.feltPulse } : {})
  }));
  const counts = new Map();
  const instances = draft.sequence.map(item => {
    const occurrence = (counts.get(item.sectionId) || 0) + 1;
    counts.set(item.sectionId, occurrence);
    return {
      id: item.id,
      sectionDefinitionId: item.sectionId,
      order: item.order,
      occurrence,
      treatment: item.treatment
    };
  });
  return { definitions, instances };
}

/** Build the real open/unlocked Song Plan sections from a validated draft. */
export function compileConversationOutline({ document, outline, idSeed, materials, existingMaterials } = {}) {
  if (!canProposeConversationOutline(document)) {
    invalid('document.conversationDraft', 'can only propose changes to a blank Plan or a draft-owned outline with no composition, locks, lyrics, or external references.', 409, 'conversation_outline_not_replaceable');
  }
  const seed = uuid(idSeed, 'userMessageId', 502, 'coproducer_response_invalid');
  const sourceDraft = document.conversationDraft || null;
  const preservedMaterials = materials ?? existingMaterials ?? sourceDraft?.materials ?? { lyrics: '', referenceNotes: '' };
  const safeMaterials = object(preservedMaterials, 'materials', ['lyrics', 'referenceNotes'], 502, 'coproducer_response_invalid');
  const normalizedMaterials = {
    lyrics: text(safeMaterials.lyrics ?? '', 'materials.lyrics', 40000, { required: false, status: 502, code: 'coproducer_response_invalid' }),
    referenceNotes: text(safeMaterials.referenceNotes ?? '', 'materials.referenceNotes', 20000, { required: false, status: 502, code: 'coproducer_response_invalid' })
  };
  const draft = modelOutline(outline, { existingDraft: sourceDraft, idSeed: seed, materials: normalizedMaterials });
  const afterDocument = structuredClone(document);
  const { definitions, instances } = planSectionsFromDraft(draft);
  afterDocument.sectionDefinitions = definitions;
  afterDocument.sectionInstances = instances;
  afterDocument.conversationDraft = draft;
  return {
    operation: { type: 'set_outline', draft },
    beforeDraft: sourceDraft ? structuredClone(sourceDraft) : null,
    afterDraft: draft,
    afterDocument
  };
}

/** Apply one passage operation inside a conversation draft without touching the Song Plan composition. */
export function applyConversationPassageOperation(document, operation) {
  const draft = validateConversationDraft(document?.conversationDraft, document);
  if (!['create_passage', 'revise_passage'].includes(operation?.type)) {
    invalid('operation.type', 'must equal create_passage or revise_passage.', 502, 'coproducer_response_invalid');
  }
  const sequenceId = uuid(operation.sequenceId, 'operation.sequenceId', 502, 'coproducer_response_invalid');
  const existing = draft.passages.find(item => item.sequenceId === sequenceId) || null;
  const passage = compileConversationPassage(operation, {
    allowedSequenceIds: passageIds(draft.sequence),
    existingPassage: existing
  });
  const passages = existing
    ? draft.passages.map(item => item.sequenceId === sequenceId ? passage : item)
    : [...draft.passages, passage];
  const afterDocument = structuredClone(document);
  afterDocument.conversationDraft = { ...draft, passages };
  validateConversationDraft(afterDocument.conversationDraft, afterDocument, { status: 502, code: 'coproducer_response_invalid' });
  return {
    operation: {
      type: operation.type,
      sequenceId,
      passage,
      ...(operation.type === 'revise_passage' ? { baseContentSha256: operation.baseContentSha256 } : {})
    },
    beforeDraft: draft,
    afterDraft: afterDocument.conversationDraft,
    afterDocument
  };
}

/** Expand one provider-authored journey while retaining the saved outline and kept passages. */
export function compileConversationConnectedSong({ document, song, idSeed, availableIdeas = [] }) {
  if (!canProposeConversationOutline(document) || !document.conversationDraft) {
    throw new HttpError(409, 'conversation_song_not_draft', 'This arrangement contains established music that needs a deliberate review before replacement.');
  }
  const draft = validateConversationDraft(document.conversationDraft, document);
  const connectedSong = compileConnectedSong(song, { draft, idSeed, availableIdeas });
  const afterDocument = { ...structuredClone(document), conversationDraft: { ...draft, connectedSong } };
  return { operation: { type: 'develop_connected_song', connectedSong }, afterDocument };
}
