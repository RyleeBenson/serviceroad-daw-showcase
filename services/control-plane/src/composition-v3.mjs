import { compositionSourcePlan, validateDelegatedCompositionAuthority, validateDelegatedPlanningReceipt, validateCompositionSourceDerivation, validateCompositionExtensionProof } from './composition-authority.mjs';
import {validateMusicalSectionDefinitions} from './musical-plan-sections.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';

export const COMPOSITION_V3_SCHEMA_VERSION = 3;
export const COMPOSITION_V3_UNIT_SCHEMA_VERSION = 1;
export const COMPOSITION_V3_FORMAT = 'service-road-rational-event-grid-v3';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function samePlanRevisionId(left, right) {
  if (left === right) return true;
  return typeof left === 'string' && typeof right === 'string'
    && UUID_PATTERN.test(left) && UUID_PATTERN.test(right)
    && left.toLowerCase() === right.toLowerCase();
}

function invalid(path, message) {
  throw new HttpError(400, 'invalid_plan', `${path}: ${message}`);
}

function object(value, path, allowed = null) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.');
  if (allowed) {
    const unknown = Object.keys(value).filter(key => !allowed.includes(key));
    if (unknown.length) invalid(path, `contains unknown field(s): ${unknown.join(', ')}.`);
  }
  return value;
}

function text(value, path, max = 500, { allowEmpty = false } = {}) {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || value.length > max) invalid(path, `must be ${allowEmpty ? '' : 'non-empty and '}text no longer than ${max} characters.`);
  return value;
}

function safeId(value, path, { prefix = null } = {}) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/.test(value)) invalid(path, 'must be a stable identifier.');
  if (prefix && !value.startsWith(`${prefix}:`)) invalid(path, `must be namespaced with ${prefix}:.`);
  return value;
}

function integer(value, path, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid(path, `must be an integer in [${min}, ${max}].`);
  return value;
}

function decimalRational(value, path) {
  const match = String(value).match(/^(-?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match) invalid(path, 'must be a finite decimal number.');
  const sign = match[1] === '-' ? -1n : 1n;
  const fraction = match[3] ?? '';
  const exponent = Number(match[4] ?? 0);
  if (!Number.isSafeInteger(exponent)) invalid(path, 'has an unsupported decimal exponent.');
  let numerator = BigInt(`${match[2]}${fraction}` || '0') * sign;
  const scale = fraction.length - exponent;
  let denominator = 1n;
  if (scale > 0) denominator = 10n ** BigInt(scale);
  else if (scale < 0) numerator *= 10n ** BigInt(-scale);
  const divisor = gcd(numerator, denominator);
  return { n: numerator / divisor, d: denominator / divisor };
}

function tempoValue(value, path) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 10 || value > 600) {
    invalid(path, 'must be a finite BPM value from 10 through 600.');
  }
  decimalRational(value, path);
  return value;
}

function gcd(a, b) {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}

function q(value, path, { positive = false, nonNegative = false } = {}) {
  object(value, path, ['n', 'd']);
  const n = integer(value.n, `${path}.n`, nonNegative ? 0 : positive ? 1 : -1_000_000_000, 1_000_000_000);
  const d = integer(value.d, `${path}.d`, 1, 1_000_000_000);
  if (positive && n <= 0) invalid(path, 'must be positive.');
  if (nonNegative && n < 0) invalid(path, 'must be non-negative.');
  if (gcd(BigInt(n), BigInt(d)) !== 1n) invalid(path, 'must be reduced to lowest terms.');
  return { n: BigInt(n), d: BigInt(d) };
}

function qPublic(value) {
  const divisor = gcd(value.n, value.d);
  const n = value.n / divisor;
  const d = value.d / divisor;
  if (n < BigInt(Number.MIN_SAFE_INTEGER) || n > BigInt(Number.MAX_SAFE_INTEGER) || d > BigInt(Number.MAX_SAFE_INTEGER)) {
    invalid('rational', 'exceeds safe integer storage.');
  }
  return { n: Number(n), d: Number(d) };
}

function qRead(value, path, options) {
  return qPublic(q(value, path, options));
}

function qFrom(value) { return { n: BigInt(value.n), d: BigInt(value.d) }; }
function qAdd(a, b) { return qPublic({ n: a.n * b.d + b.n * a.d, d: a.d * b.d }); }
function qMul(a, b) {
  a = qFrom(a);
  b = qFrom(b);
  return qPublic({ n: a.n * b.n, d: a.d * b.d });
}
function qSub(a, b) { return qPublic({ n: a.n * b.d - b.n * a.d, d: a.d * b.d }); }
function qCmp(a, b) {
  a = qFrom(a);
  b = qFrom(b);
  const left = a.n * b.d;
  const right = b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
}
function qEq(a, b) { return qCmp(qFrom(a), qFrom(b)) === 0; }

function normalizedBeat(value, path, options) {
  return qRead(value, path, options);
}

function planOf(planDocument, path = 'planDocument') {
  object(planDocument, path);
  const plan = planDocument.musicalPlan ?? planDocument;
  object(plan, `${path}.musicalPlan`);
  return plan;
}

function planIndex(planDocument) {
  const plan = planOf(planDocument);
  if (!Array.isArray(plan.parts) || !plan.parts.length) invalid('musicalPlan.parts', 'must contain at least one part.');
  if (!Array.isArray(plan.occurrences) || !plan.occurrences.length) invalid('musicalPlan.occurrences', 'must contain at least one ordered occurrence.');
  const parts = new Map();
  for (const [index, raw] of plan.parts.entries()) {
    const path = `musicalPlan.parts[${index}]`;
    object(raw, path);
    const id = safeId(raw.id, `${path}.id`);
    if (parts.has(id)) invalid(`${path}.id`, 'must be unique.');
    const kind = text(raw.kind, `${path}.kind`, 32);
    if (!['pitched', 'percussion', 'vocal'].includes(kind)) invalid(`${path}.kind`, 'must be pitched, percussion, or vocal.');
    if (typeof raw.required !== 'boolean') invalid(`${path}.required`, 'must be a boolean.');
    parts.set(id, { ...raw, id, name: text(raw.name, `${path}.name`, 160), role: text(raw.role, `${path}.role`, 40000), kind });
  }

  const motifs = new Map();
  for (const [index, raw] of (plan.motifs ?? []).entries()) {
    const path = `musicalPlan.motifs[${index}]`;
    object(raw, path);
    const id = safeId(raw.id, `${path}.id`);
    if (motifs.has(id)) invalid(`${path}.id`, 'must be unique.');
    motifs.set(id, { ...raw, id, description: text(raw.description, `${path}.description`, 40000) });
  }

  let cursor = { n: 0, d: 1 };
  const occurrences = [];
  const occurrenceById = new Map();
  for (const [index, raw] of plan.occurrences.entries()) {
    const path = `musicalPlan.occurrences[${index}]`;
    object(raw, path);
    const id = safeId(raw.id, `${path}.id`);
    if (occurrenceById.has(id)) invalid(`${path}.id`, 'must be unique.');
    const startBeat = normalizedBeat(raw.startBeat, `${path}.startBeat`, { nonNegative: true });
    const durationBeats = normalizedBeat(raw.durationBeats, `${path}.durationBeats`, { positive: true });
    if (!qEq(startBeat, cursor)) invalid(`${path}.startBeat`, `must continue the previous occurrence at ${cursor.n}/${cursor.d}.`);
    const requiredPartIds = raw.requiredPartIds ?? [...parts.values()].filter(part => part.required).map(part => part.id);
    if (!Array.isArray(requiredPartIds)) invalid(`${path}.requiredPartIds`, 'must be an array.');
    const seenRequired = new Set();
    requiredPartIds.forEach((partId, partIndex) => {
      safeId(partId, `${path}.requiredPartIds[${partIndex}]`);
      if (!parts.has(partId) || seenRequired.has(partId)) invalid(`${path}.requiredPartIds[${partIndex}]`, 'must identify a unique declared part.');
      seenRequired.add(partId);
    });
    const recurringIdeaIds = raw.recurringIdeaIds ?? [];
    if (!Array.isArray(recurringIdeaIds)) invalid(`${path}.recurringIdeaIds`, 'must be an array.');
    recurringIdeaIds.forEach((motifId, motifIndex) => {
      safeId(motifId, `${path}.recurringIdeaIds[${motifIndex}]`);
      if (!motifs.has(motifId)) invalid(`${path}.recurringIdeaIds[${motifIndex}]`, 'must identify a declared musicalPlan motif.');
    });
    const occurrence = {
      ...raw,
      id,
      name: text(raw.name, `${path}.name`, 160),
      startBeat,
      durationBeats,
      requiredPartIds: [...requiredPartIds],
      recurringIdeaIds: [...recurringIdeaIds],
      harmonicIntent: text(raw.harmonicIntent ?? '', `${path}.harmonicIntent`, 40000, { allowEmpty: true }),
      transitionIntent: text(raw.transitionIntent ?? '', `${path}.transitionIntent`, 40000, { allowEmpty: true })
    };
    occurrences.push(occurrence);
    occurrenceById.set(id, occurrence);
    cursor = qAdd(qFrom(startBeat), qFrom(durationBeats));
  }

  const totalBeats = cursor;
  if (!Array.isArray(plan.tempoMap) || !plan.tempoMap.length) invalid('musicalPlan.tempoMap', 'must contain at least one tempo event.');
  const tempoMap = plan.tempoMap.map((raw, index) => {
    const path = `musicalPlan.tempoMap[${index}]`;
    object(raw, path);
    const atBeat = normalizedBeat(raw.atBeat, `${path}.atBeat`, { nonNegative: true });
    const bpm = tempoValue(raw.bpm, `${path}.bpm`);
    if (qCmp(qFrom(atBeat), qFrom(totalBeats)) >= 0) invalid(`${path}.atBeat`, 'must fall before the composition ending.');
    if (index === 0 && !qEq(atBeat, { n: 0, d: 1 })) invalid(`${path}.atBeat`, 'the first tempo event must begin at beat 0.');
    if (index && qCmp(qFrom(atBeat), qFrom(plan.tempoMap[index - 1].atBeat)) <= 0) invalid(`${path}.atBeat`, 'must be strictly increasing.');
    return { ...raw, atBeat, bpm };
  });

  if (!Array.isArray(plan.meterMap) || !plan.meterMap.length) invalid('musicalPlan.meterMap', 'must contain at least one meter event.');
  const meterMap = plan.meterMap.map((raw, index) => {
    const path = `musicalPlan.meterMap[${index}]`;
    object(raw, path);
    const atBeat = normalizedBeat(raw.atBeat, `${path}.atBeat`, { nonNegative: true });
    const numerator = integer(raw.numerator, `${path}.numerator`, 1, 64);
    const denominator = integer(raw.denominator, `${path}.denominator`, 1, 64);
    if ((denominator & (denominator - 1)) !== 0) invalid(`${path}.denominator`, 'must be a power of two.');
    if (qCmp(qFrom(atBeat), qFrom(totalBeats)) >= 0) invalid(`${path}.atBeat`, 'must fall before the composition ending.');
    if (index === 0 && !qEq(atBeat, { n: 0, d: 1 })) invalid(`${path}.atBeat`, 'the first meter event must begin at beat 0.');
    if (index && qCmp(qFrom(atBeat), qFrom(plan.meterMap[index - 1].atBeat)) <= 0) invalid(`${path}.atBeat`, 'must be strictly increasing.');
    if (index) {
      const previous = plan.meterMap[index - 1];
      const barBeats = qPublic({ n: BigInt(previous.numerator * 4), d: BigInt(previous.denominator) });
      const delta = qSub(atBeat, previous.atBeat);
      const bars = qPublic({ n: BigInt(delta.n) * BigInt(barBeats.d), d: BigInt(delta.d) * BigInt(barBeats.n) });
      if (bars.d !== 1) invalid(`${path}.atBeat`, 'meter changes must begin on the preceding meter’s bar line.');
    }
    return { ...raw, atBeat, numerator, denominator };
  });

  const grooveMap = (plan.grooveMap ?? []).map((raw, index) => {
    const path = `musicalPlan.grooveMap[${index}]`;
    object(raw, path);
    const atBeat = normalizedBeat(raw.atBeat, `${path}.atBeat`, { nonNegative: true });
    const subdivisionBeats = normalizedBeat(raw.subdivisionBeats, `${path}.subdivisionBeats`, { positive: true });
    const longShortRatio = normalizedBeat(raw.longShortRatio, `${path}.longShortRatio`, { positive: true });
    if (qCmp(qFrom(atBeat), qFrom(totalBeats)) >= 0) invalid(`${path}.atBeat`, 'must fall before the composition ending.');
    if (index && qCmp(qFrom(atBeat), qFrom(plan.grooveMap[index - 1].atBeat)) <= 0) invalid(`${path}.atBeat`, 'must be strictly increasing.');
    return { ...raw, atBeat, subdivisionBeats, longShortRatio };
  });

  const lyrics = (plan.lyrics ?? []).map((raw, index) => {
    const path = `musicalPlan.lyrics[${index}]`;
    object(raw, path);
    const referenceId = safeId(raw.referenceId, `${path}.referenceId`);
    const textValue = text(raw.text, `${path}.text`, 64_000, { allowEmpty: true });
    if (typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256) || sha256Hex(textValue) !== raw.sha256) invalid(`${path}.sha256`, 'must match the exact UTF-8 lyric text.');
    if (!['supplied', 'requested_draft'].includes(raw.origin)) invalid(`${path}.origin`, 'must identify supplied lyrics or explicitly requested draft lyrics.');
    if (!Array.isArray(raw.placements)) invalid(`${path}.placements`, 'must be an array.');
    const placements = raw.placements.map((placement, placementIndex) => {
      const placementPath = `${path}.placements[${placementIndex}]`;
      object(placement, placementPath);
      const occurrenceId = safeId(placement.occurrenceId, `${placementPath}.occurrenceId`);
      const occurrence = occurrenceById.get(occurrenceId);
      if (!occurrence) invalid(`${placementPath}.occurrenceId`, 'must identify a declared occurrence.');
      const partId = safeId(placement.partId, `${placementPath}.partId`);
      if (!parts.has(partId) || parts.get(partId).kind !== 'vocal') invalid(`${placementPath}.partId`, 'must identify a declared vocal part.');
      const startBeat = normalizedBeat(placement.startBeat, `${placementPath}.startBeat`, { nonNegative: true });
      const endBeat = normalizedBeat(placement.endBeat, `${placementPath}.endBeat`, { positive: true });
      const occurrenceEnd = qAdd(qFrom(occurrence.startBeat), qFrom(occurrence.durationBeats));
      if (qCmp(qFrom(startBeat), qFrom(occurrence.startBeat)) < 0 || qCmp(qFrom(endBeat), occurrenceEnd) > 0 || qCmp(qFrom(endBeat), qFrom(startBeat)) <= 0) invalid(placementPath, 'must fit within its occurrence with positive duration.');
      const textStart = integer(placement.textStart, `${placementPath}.textStart`, 0, textValue.length);
      const textEnd = integer(placement.textEnd, `${placementPath}.textEnd`, textStart, textValue.length);
      return { ...placement, occurrenceId, partId, startBeat, endBeat, textStart, textEnd };
    });
    return { ...raw, referenceId, text: textValue, placements };
  });

  const ending = object(plan.ending, 'musicalPlan.ending');
  const endingOccurrenceId = safeId(ending.occurrenceId, 'musicalPlan.ending.occurrenceId');
  if (endingOccurrenceId !== occurrences.at(-1).id) invalid('musicalPlan.ending.occurrenceId', 'must identify the final occurrence.');
  text(ending.intent, 'musicalPlan.ending.intent', 40000);

  validateMusicalSectionDefinitions(plan);
  return { plan, parts, motifs, occurrences, occurrenceById, totalBeats, tempoMap, meterMap, grooveMap, lyrics, ending: { ...ending, occurrenceId: endingOccurrenceId } };
}

function validateTuplet(value, path, occurrenceId) {
  if (value == null) return null;
  object(value, path, ['groupId', 'actual', 'normal', 'index', 'unitBeats']);
  const groupId = safeId(value.groupId, `${path}.groupId`, { prefix: occurrenceId });
  const actual = integer(value.actual, `${path}.actual`, 2, 32);
  const normal = integer(value.normal, `${path}.normal`, 1, 32);
  const index = integer(value.index, `${path}.index`, 0, actual - 1);
  const unitBeats = normalizedBeat(value.unitBeats, `${path}.unitBeats`, { positive: true });
  return { groupId, actual, normal, index, unitBeats };
}

function validateUnitEvent(raw, path, context, voices, motifs) {
  object(raw, path, [
    'id', 'occurrenceId', 'partId', 'voiceId', 'startBeat', 'durationBeats', 'kind', 'midi', 'pitchesMidi',
    'hitName', 'hitMidi', 'velocity', 'motifId', 'tieGroupId', 'tuplet'
  ]);
  const id = safeId(raw.id, `${path}.id`, { prefix: context.occurrenceId });
  if (raw.occurrenceId != null && raw.occurrenceId !== context.occurrenceId) invalid(`${path}.occurrenceId`, 'must match the unit occurrence.');
  const partId = safeId(raw.partId, `${path}.partId`);
  const voiceId = safeId(raw.voiceId, `${path}.voiceId`, { prefix: context.occurrenceId });
  const voice = voices.get(voiceId);
  if (!voice || voice.partId !== partId) invalid(`${path}.voiceId`, 'must identify a declared voice for the same part.');
  const startBeat = normalizedBeat(raw.startBeat, `${path}.startBeat`, { nonNegative: true });
  const durationBeats = normalizedBeat(raw.durationBeats, `${path}.durationBeats`, { positive: true });
  const endBeat = qAdd(qFrom(startBeat), qFrom(durationBeats));
  if (qCmp(qFrom(endBeat), qFrom(context.occurrence.durationBeats)) > 0) invalid(path, 'event extends beyond its occurrence.');
  if (!['note', 'chord', 'percussion', 'rest'].includes(raw.kind)) invalid(`${path}.kind`, 'must be note, chord, percussion, or rest.');
  const part = context.plan.parts.get(partId);
  if (raw.kind === 'percussion' && (part.kind !== 'percussion' || voice.kind !== 'percussion')) invalid(`${path}.kind`, 'percussion hits require a percussion part and voice.');
  if (['note', 'chord'].includes(raw.kind) && (part.kind === 'percussion' || voice.kind === 'percussion')) invalid(`${path}.kind`, 'pitched events cannot be assigned to a percussion part or voice.');

  const midi = raw.kind === 'note' ? integer(raw.midi, `${path}.midi`, 0, 127) : null;
  if (raw.kind !== 'note' && raw.midi != null) invalid(`${path}.midi`, 'is only valid for a note event.');
  let pitchesMidi = null;
  if (raw.kind === 'chord') {
    if (!Array.isArray(raw.pitchesMidi) || raw.pitchesMidi.length < 2 || raw.pitchesMidi.length > 32) invalid(`${path}.pitchesMidi`, 'must contain 2 through 32 chord pitches.');
    pitchesMidi = raw.pitchesMidi.map((pitch, index) => integer(pitch, `${path}.pitchesMidi[${index}]`, 0, 127));
    if (pitchesMidi.some((pitch, index) => index > 0 && pitch <= pitchesMidi[index - 1])) invalid(`${path}.pitchesMidi`, 'must be unique and ascending.');
  } else if (raw.pitchesMidi != null) invalid(`${path}.pitchesMidi`, 'is only valid for a chord event.');
  const hitName = raw.kind === 'percussion' && raw.hitName != null ? text(raw.hitName, `${path}.hitName`, 80) : null;
  const hitMidi = raw.kind === 'percussion' && raw.hitMidi != null ? integer(raw.hitMidi, `${path}.hitMidi`, 0, 127) : null;
  if (raw.kind === 'percussion' && hitName === null && hitMidi === null) invalid(path, 'percussion events require hitName, hitMidi, or both.');
  if (raw.kind !== 'percussion' && (raw.hitName != null || raw.hitMidi != null)) invalid(path, 'hitName and hitMidi are only valid for percussion events.');
  const velocity = raw.velocity == null ? null : integer(raw.velocity, `${path}.velocity`, 1, 127);
  if (raw.kind === 'rest' && velocity !== null) invalid(`${path}.velocity`, 'is only valid for note, chord, or percussion events.');
  const motifId = raw.motifId == null ? null : safeId(raw.motifId, `${path}.motifId`);
  if (motifId && !motifs.has(motifId)) invalid(`${path}.motifId`, 'must identify a declared Plan motif.');
  const tieGroupId = raw.tieGroupId == null ? null : safeId(raw.tieGroupId, `${path}.tieGroupId`, { prefix: context.occurrenceId });
  const tuplet = validateTuplet(raw.tuplet, `${path}.tuplet`, context.occurrenceId);
  return {
    id,
    partId,
    voiceId,
    occurrenceId: context.occurrenceId,
    startBeat,
    durationBeats,
    kind: raw.kind,
    ...(midi === null ? {} : { midi }),
    ...(pitchesMidi === null ? {} : { pitchesMidi }),
    ...(hitName === null ? {} : { hitName }),
    ...(hitMidi === null ? {} : { hitMidi }),
    ...(velocity === null ? {} : { velocity }),
    ...(motifId === null ? {} : { motifId }),
    ...(tieGroupId === null ? {} : { tieGroupId }),
    ...(tuplet === null ? {} : { tuplet })
  };
}

function validateUnitHarmony(raw, path, context) {
  object(raw, path, ['id', 'occurrenceId', 'startBeat', 'durationBeats', 'symbol', 'role', 'bassMidi', 'voicingMidi']);
  const id = safeId(raw.id, `${path}.id`, { prefix: context.occurrenceId });
  if (raw.occurrenceId != null && raw.occurrenceId !== context.occurrenceId) invalid(`${path}.occurrenceId`, 'must match the unit occurrence.');
  const startBeat = normalizedBeat(raw.startBeat, `${path}.startBeat`, { nonNegative: true });
  const durationBeats = normalizedBeat(raw.durationBeats, `${path}.durationBeats`, { positive: true });
  const end = qAdd(qFrom(startBeat), qFrom(durationBeats));
  if (qCmp(qFrom(end), qFrom(context.occurrence.durationBeats)) > 0) invalid(path, 'extends beyond its occurrence.');
  const result = {
    id,
    occurrenceId: context.occurrenceId,
    startBeat,
    durationBeats,
    symbol: text(raw.symbol, `${path}.symbol`, 120),
    role: text(raw.role ?? '', `${path}.role`, 160, { allowEmpty: true })
  };
  if (raw.bassMidi != null) result.bassMidi = integer(raw.bassMidi, `${path}.bassMidi`, 0, 127);
  if (raw.voicingMidi != null) {
    if (!Array.isArray(raw.voicingMidi) || raw.voicingMidi.length < 2 || raw.voicingMidi.length > 32) invalid(`${path}.voicingMidi`, 'must contain 2 through 32 pitches.');
    result.voicingMidi = raw.voicingMidi.map((pitch, index) => integer(pitch, `${path}.voicingMidi[${index}]`, 0, 127));
    if (result.voicingMidi.some((pitch, index) => index > 0 && pitch <= result.voicingMidi[index - 1])) invalid(`${path}.voicingMidi`, 'must be unique and ascending.');
  }
  return result;
}

function validateUnitMotif(raw, path, context, events) {
  object(raw, path, ['occurrenceId', 'motifId', 'startBeat', 'durationBeats', 'relation', 'eventIds']);
  if (raw.occurrenceId != null && raw.occurrenceId !== context.occurrenceId) invalid(`${path}.occurrenceId`, 'must match the unit occurrence.');
  const motifId = safeId(raw.motifId, `${path}.motifId`);
  if (!context.plan.motifs.has(motifId)) invalid(`${path}.motifId`, 'must identify a declared Plan motif.');
  const startBeat = normalizedBeat(raw.startBeat, `${path}.startBeat`, { nonNegative: true });
  const durationBeats = normalizedBeat(raw.durationBeats, `${path}.durationBeats`, { positive: true });
  const end = qAdd(qFrom(startBeat), qFrom(durationBeats));
  if (qCmp(qFrom(end), qFrom(context.occurrence.durationBeats)) > 0) invalid(path, 'extends beyond its occurrence.');
  if (!['introduce', 'repeat', 'return', 'variation', 'development'].includes(raw.relation)) invalid(`${path}.relation`, 'must identify how this motif relates to earlier material.');
  if (!Array.isArray(raw.eventIds) || !raw.eventIds.length) invalid(`${path}.eventIds`, 'must identify authored events that realize the motif.');
  const seen = new Set();
  const eventIds = raw.eventIds.map((eventId, index) => {
    const id = safeId(eventId, `${path}.eventIds[${index}]`, { prefix: context.occurrenceId });
    const event = events.get(id);
    if (!event || seen.has(id)) invalid(`${path}.eventIds[${index}]`, 'must identify a unique event in this occurrence.');
    seen.add(id);
    if (qCmp(qFrom(event.startBeat), qFrom(startBeat)) < 0 || qCmp(qAdd(qFrom(event.startBeat), qFrom(event.durationBeats)), qFrom(end)) > 0) invalid(`${path}.eventIds[${index}]`, 'must fall within the motif placement range.');
    return id;
  });
  return { motifId, occurrenceId: context.occurrenceId, startBeat, durationBeats, relation: raw.relation, eventIds };
}

function validateEventMotifMembership(events, placements, path) {
  const placementKeys = new Set();
  for (const placement of placements) {
    for (const eventId of placement.eventIds) {
      placementKeys.add(`${placement.occurrenceId}\u0000${placement.motifId}\u0000${eventId}`);
    }
  }
  for (const event of events) {
    if (event.motifId && !placementKeys.has(`${event.occurrenceId}\u0000${event.motifId}\u0000${event.id}`)) {
      invalid(path, `event ${event.id} declares motif ${event.motifId} without a matching motif placement.`);
    }
  }
}

function validateTupletGroups(events, path) {
  const groups = new Map();
  for (const event of events) {
    if (!event.tuplet) continue;
    const key = event.tuplet.groupId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(event);
  }
  for (const [groupId, members] of groups) {
    const first = members[0].tuplet;
    if (members.length !== first.actual || members.some(event => event.tuplet.actual !== first.actual
      || event.tuplet.normal !== first.normal || !qEq(event.tuplet.unitBeats, first.unitBeats))) {
      invalid(path, `tuplet ${groupId} must contain exactly ${first.actual} matching events.`);
    }
    members.sort((left, right) => left.tuplet.index - right.tuplet.index);
    const expectedDuration = qMul(first.unitBeats, { n: first.normal, d: first.actual });
    for (let index = 0; index < members.length; index += 1) {
      const member = members[index];
      if (member.tuplet.index !== index || !qEq(member.durationBeats, expectedDuration)) invalid(path, `tuplet ${groupId} members must have ordered indices and duration unitBeats × normal/actual.`);
      if (index && (!qEq(member.startBeat, qAdd(qFrom(members[index - 1].startBeat), qFrom(members[index - 1].durationBeats)))
        || members[index - 1].voiceId !== member.voiceId)) invalid(path, `tuplet ${groupId} members must be contiguous in one voice.`);
    }
  }
}

function validateTieGroups(events, path) {
  const groups = new Map();
  for (const event of events) {
    if (!event.tieGroupId) continue;
    if (!['note', 'chord'].includes(event.kind)) invalid(path, 'only pitched notes and chords can be tied.');
    if (!groups.has(event.tieGroupId)) groups.set(event.tieGroupId, []);
    groups.get(event.tieGroupId).push(event);
  }
  for (const [id, members] of groups) {
    if (members.length < 2) invalid(path, `tie group ${id} must contain at least two events.`);
    members.sort((left, right) => qCmp(qFrom(left.startBeat), qFrom(right.startBeat)));
    for (let index = 1; index < members.length; index += 1) {
      const previous = members[index - 1];
      const current = members[index];
      if (previous.voiceId !== current.voiceId || previous.kind !== current.kind
        || stableJson(previous.pitchesMidi ?? [previous.midi]) !== stableJson(current.pitchesMidi ?? [current.midi])
        || !qEq(qAdd(qFrom(previous.startBeat), qFrom(previous.durationBeats)), current.startBeat)
        || effectiveTieVelocity(previous) !== effectiveTieVelocity(current)) {
        invalid(path, `tie group ${id} must join adjacent matching pitches with one effective velocity in one voice.`);
      }
    }
  }
}

function effectiveTieVelocity(event) {
  return event.velocity ?? (event.kind === 'chord' ? 82 : 96);
}

/** Validate and normalize one occurrence-local composition unit before it is durably retained. */
export function validateCompositionUnitV3(value, { planDocument, planRevisionId, planSha256, runId, occurrenceId } = {}) {
  const path = 'compositionUnit';
  const index = planIndex(planDocument);
  safeId(runId, 'runId');
  safeId(planRevisionId, 'planRevisionId');
  if (typeof planSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(planSha256)) invalid('planSha256', 'must be a lowercase SHA-256 digest.');
  const expectedPlanSha = sha256Hex(stableJson(planDocument));
  if (planSha256 !== expectedPlanSha) invalid('planSha256', 'must match the canonical reviewed Plan document.');
  const occurrenceKey = safeId(occurrenceId, 'occurrenceId');
  const occurrence = index.occurrenceById.get(occurrenceKey);
  if (!occurrence) invalid('occurrenceId', 'must identify a reviewed Plan occurrence.');
  object(value, path, ['schemaVersion', 'runId', 'planRevisionId', 'planSha256', 'occurrenceId', 'voices', 'events', 'harmony', 'motifs', 'grooveMap', 'transition', 'ending']);
  if (value.schemaVersion !== COMPOSITION_V3_UNIT_SCHEMA_VERSION) invalid(`${path}.schemaVersion`, `must equal ${COMPOSITION_V3_UNIT_SCHEMA_VERSION}.`);
  if (value.runId !== runId) invalid(`${path}.runId`, 'must match the active durable composition run.');
  if (!samePlanRevisionId(value.planRevisionId, planRevisionId)) invalid(`${path}.planRevisionId`, 'must match the explicitly reviewed Plan revision.');
  if (value.planSha256 !== planSha256) invalid(`${path}.planSha256`, 'must match the explicitly reviewed Plan hash.');
  if (value.occurrenceId !== occurrenceKey) invalid(`${path}.occurrenceId`, 'must match the requested occurrence.');
  const context = { plan: index, occurrence, occurrenceId: occurrenceKey };
  if (!Array.isArray(value.voices) || !value.voices.length || value.voices.length > 128) invalid(`${path}.voices`, 'must contain 1 through 128 named voices.');
  const voices = new Map();
  const normalizedVoices = value.voices.map((raw, voiceIndex) => {
    const voicePath = `${path}.voices[${voiceIndex}]`;
    object(raw, voicePath, ['id', 'partId', 'name', 'kind']);
    const id = safeId(raw.id, `${voicePath}.id`, { prefix: occurrenceKey });
    if (voices.has(id)) invalid(`${voicePath}.id`, 'must be unique within the unit.');
    const partId = safeId(raw.partId, `${voicePath}.partId`);
    const part = index.parts.get(partId);
    if (!part) invalid(`${voicePath}.partId`, 'must identify a declared Plan part.');
    const kind = text(raw.kind, `${voicePath}.kind`, 32);
    if (kind !== part.kind) invalid(`${voicePath}.kind`, 'must match the declared Plan part kind.');
    const voice = { id, partId, name: text(raw.name, `${voicePath}.name`, 120), kind };
    voices.set(id, voice);
    return voice;
  });

  if (!Array.isArray(value.events) || value.events.length > 100_000) invalid(`${path}.events`, 'must be an array with at most 100000 events.');
  const eventIds = new Set();
  const events = value.events.map((raw, eventIndex) => {
    const event = validateUnitEvent(raw, `${path}.events[${eventIndex}]`, context, voices, index.motifs);
    if (eventIds.has(event.id)) invalid(`${path}.events[${eventIndex}].id`, 'must be unique.');
    eventIds.add(event.id);
    return event;
  });
  if (!events.length) invalid(`${path}.events`, 'must include authored notes, chords, percussion, or explicit rests.');
  const entryEvent = events.find(event => event.id === `${occurrenceKey}:entry`);
  if (!entryEvent || entryEvent.voiceId !== normalizedVoices[0]?.id || !qEq(entryEvent.startBeat, { n: 0, d: 1 })) {
    invalid(`${path}.events`, 'the first authored event must use occurrenceId:entry on the leading declared voice at beat zero.');
  }
  for (const [voiceId, voice] of voices) {
    const lane = events.filter(event => event.voiceId === voiceId).sort((left, right) => qCmp(qFrom(left.startBeat), qFrom(right.startBeat)));
    if (!lane.length) invalid(`${path}.voices`, `voice ${voiceId} has no events.`);
    for (let eventIndex = 1; eventIndex < lane.length; eventIndex += 1) {
      const previous = lane[eventIndex - 1];
      const current = lane[eventIndex];
      const previousEnd = qAdd(qFrom(previous.startBeat), qFrom(previous.durationBeats));
      if (qCmp(qFrom(current.startBeat), qFrom(previousEnd)) < 0
        && (voice.kind !== 'percussion' || previous.kind === 'rest' || current.kind === 'rest')) {
        invalid(`${path}.events`, `voice ${voiceId} contains overlapping events; use independent voice IDs for pitched polyphony and do not overlap explicit rests.`);
      }
    }
  }
  for (const partId of occurrence.requiredPartIds) {
    const partEvents = events.filter(event => event.partId === partId).sort((left, right) => qCmp(qFrom(left.startBeat), qFrom(right.startBeat)));
    if (!partEvents.length) invalid(`${path}.events`, `required part ${partId} has no authored event in this occurrence.`);
    let coveredUntil = { n: 0, d: 1 };
    for (const event of partEvents) {
      if (qCmp(qFrom(event.startBeat), qFrom(coveredUntil)) > 0) invalid(`${path}.events`, `required part ${partId} has an uncovered span; encode silence with explicit rests.`);
      const end = qAdd(qFrom(event.startBeat), qFrom(event.durationBeats));
      if (qCmp(qFrom(end), qFrom(coveredUntil)) > 0) coveredUntil = end;
    }
    if (!qEq(coveredUntil, occurrence.durationBeats)) invalid(`${path}.events`, `required part ${partId} must cover the full occurrence with notes, hits, chords, or explicit rests.`);
  }
  for (const lyric of index.lyrics) {
    for (const placement of lyric.placements.filter(item => item.occurrenceId === occurrenceKey)) {
      const localStart = qSub(placement.startBeat, occurrence.startBeat);
      const localEnd = qSub(placement.endBeat, occurrence.startBeat);
      const hasSungEvent = events.some(event => event.partId === placement.partId && ['note', 'chord'].includes(event.kind)
        && qCmp(qFrom(event.startBeat), qFrom(localEnd)) < 0
        && qCmp(qAdd(qFrom(event.startBeat), qFrom(event.durationBeats)), qFrom(localStart)) > 0);
      if (!hasSungEvent) invalid(`${path}.events`, `lyric placement ${lyric.referenceId} must overlap an authored vocal note in part ${placement.partId}.`);
    }
  }
  validateTupletGroups(events, `${path}.events`);
  validateTieGroups(events, `${path}.events`);

  const harmony = (value.harmony ?? []).map((raw, itemIndex) => validateUnitHarmony(raw, `${path}.harmony[${itemIndex}]`, context));
  for (let itemIndex = 1; itemIndex < harmony.length; itemIndex += 1) {
    const previousEnd = qAdd(qFrom(harmony[itemIndex - 1].startBeat), qFrom(harmony[itemIndex - 1].durationBeats));
    if (qCmp(qFrom(harmony[itemIndex].startBeat), qFrom(previousEnd)) < 0) invalid(`${path}.harmony`, 'harmony events cannot overlap.');
  }
  const eventById = new Map(events.map(event => [event.id, event]));
  const motifs = (value.motifs ?? []).map((raw, itemIndex) => validateUnitMotif(raw, `${path}.motifs[${itemIndex}]`, context, eventById));
  const motifStartsByIdentity = new Map();
  for (const motif of motifs) {
    const identity = `${motif.occurrenceId}:${motif.motifId}`;
    const priorStarts = motifStartsByIdentity.get(identity) ?? [];
    // Cross multiplication keeps placement identity exact if rational
    // normalization ever changes; equal fractions at the same onset collide.
    if (priorStarts.some(startBeat => qEq(startBeat, motif.startBeat))) {
      invalid(`${path}.motifs`, 'a motif can have only one placement at a given exact beat in an occurrence.');
    }
    priorStarts.push(motif.startBeat);
    motifStartsByIdentity.set(identity, priorStarts);
  }
  for (const motifId of occurrence.recurringIdeaIds) {
    if (!motifs.some(motif => motif.motifId === motifId)) invalid(`${path}.motifs`, `must realize reviewed recurring idea ${motifId}.`);
  }
  validateEventMotifMembership(events, motifs, `${path}.events`);

  const grooveMap = (value.grooveMap ?? []).map((raw, itemIndex) => {
    const groovePath = `${path}.grooveMap[${itemIndex}]`;
    object(raw, groovePath, ['startBeat', 'subdivisionBeats', 'longShortRatio']);
    const startBeat = normalizedBeat(raw.startBeat, `${groovePath}.startBeat`, { nonNegative: true });
    const subdivisionBeats = normalizedBeat(raw.subdivisionBeats, `${groovePath}.subdivisionBeats`, { positive: true });
    const longShortRatio = normalizedBeat(raw.longShortRatio, `${groovePath}.longShortRatio`, { positive: true });
    if (qCmp(qFrom(startBeat), qFrom(occurrence.durationBeats)) >= 0) invalid(`${groovePath}.startBeat`, 'must fall inside the occurrence.');
    if (itemIndex && qCmp(qFrom(startBeat), qFrom(value.grooveMap[itemIndex - 1].startBeat)) <= 0) invalid(`${groovePath}.startBeat`, 'must be strictly increasing.');
    return { startBeat, subdivisionBeats, longShortRatio };
  });

  let transition = null;
  const occurrencePosition = index.occurrences.findIndex(item => item.id === occurrenceKey);
  const nextOccurrence = index.occurrences[occurrencePosition + 1];
  if (nextOccurrence && occurrence.transitionIntent.trim()) {
    object(value.transition, `${path}.transition`, ['fromOccurrenceId', 'toOccurrenceId', 'intent', 'eventIds']);
    if ((value.transition.fromOccurrenceId != null && value.transition.fromOccurrenceId !== occurrenceKey)
      || value.transition.toOccurrenceId !== nextOccurrence.id
      || (value.transition.intent != null && value.transition.intent !== occurrence.transitionIntent)) invalid(`${path}.transition`, 'must preserve the reviewed outgoing transition intent and adjacent occurrence identities.');
    if (!Array.isArray(value.transition.eventIds) || value.transition.eventIds.length < 2) invalid(`${path}.transition.eventIds`, 'must identify at least two boundary events.');
    transition = {
      fromOccurrenceId: occurrenceKey,
      toOccurrenceId: nextOccurrence.id,
      intent: occurrence.transitionIntent,
      eventIds: value.transition.eventIds.map((eventId, itemIndex) => safeId(eventId, `${path}.transition.eventIds[${itemIndex}]`))
    };
    if (new Set(transition.eventIds).size !== transition.eventIds.length) invalid(`${path}.transition.eventIds`, 'must not contain duplicate event IDs.');
    const pendingEntryId = `${nextOccurrence.id}:entry`;
    if (!transition.eventIds.includes(pendingEntryId)) {
      invalid(`${path}.transition.eventIds`, `must include the next occurrence entry ${pendingEntryId}.`);
    }
    const localTransitionEvents = transition.eventIds
      .filter(eventId => eventId !== pendingEntryId)
      .map(eventId => eventById.get(eventId));
    if (localTransitionEvents.some(event => !event)) {
      invalid(`${path}.transition.eventIds`, 'all transition references other than the exact next occurrence entry must resolve to authored events in this occurrence.');
    }
    if (!localTransitionEvents.some(event => qEq(eventEnd(event), occurrence.durationBeats))) {
      invalid(`${path}.transition.eventIds`, 'must include an authored event from this occurrence that reaches its exact boundary.');
    }
  } else if (value.transition != null) invalid(`${path}.transition`, 'is only valid for an occurrence with a reviewed outgoing transition intent.');

  let ending = null;
  if (!nextOccurrence) {
    object(value.ending, `${path}.ending`, ['occurrenceId', 'intent', 'eventIds']);
    if (value.ending.occurrenceId != null && value.ending.occurrenceId !== occurrenceKey) invalid(`${path}.ending.occurrenceId`, 'must match the final occurrence.');
    if (value.ending.intent !== index.ending.intent) invalid(`${path}.ending.intent`, 'must exactly match the reviewed ending intent.');
    if (!Array.isArray(value.ending.eventIds) || !value.ending.eventIds.length) invalid(`${path}.ending.eventIds`, 'must identify authored events realizing the ending.');
    ending = { occurrenceId: occurrenceKey, intent: index.ending.intent, eventIds: value.ending.eventIds.map((eventId, itemIndex) => safeId(eventId, `${path}.ending.eventIds[${itemIndex}]`, { prefix: occurrenceKey })) };
    if (new Set(ending.eventIds).size !== ending.eventIds.length || ending.eventIds.some(eventId => !eventById.has(eventId))) invalid(`${path}.ending.eventIds`, 'must identify unique events in the final occurrence.');
    if (!ending.eventIds.some(eventId => qEq(eventEnd(eventById.get(eventId)), occurrence.durationBeats))) {
      invalid(`${path}.ending.eventIds`, 'must include an authored final-occurrence event that reaches its exact boundary, the exact end of the composition.');
    }
  } else if (value.ending != null) invalid(`${path}.ending`, 'is only valid in the final occurrence.');

  return {
    schemaVersion: COMPOSITION_V3_UNIT_SCHEMA_VERSION,
    runId,
    planRevisionId: value.planRevisionId,
    planSha256,
    occurrenceId: occurrenceKey,
    voices: normalizedVoices,
    events,
    harmony,
    motifs,
    grooveMap,
    ...(transition ? { transition } : {}),
    ...(ending ? { ending } : {})
  };
}

/** Validate motif introduction/reuse chronology over a Plan-ordered prefix of units. */
export function validateCompositionUnitMotifHistoryV3({ planDocument, units } = {}) {
  const index = planIndex(planDocument);
  if (!Array.isArray(units)) invalid('units', 'must be an ordered array of occurrence units.');
  if (units.length > index.occurrences.length) invalid('units', 'cannot contain more units than the reviewed Plan occurrences.');
  if (!units.length) return [];

  const runId = safeId(units[0]?.runId, 'units[0].runId');
  const planRevisionId = safeId(units[0]?.planRevisionId, 'units[0].planRevisionId');
  const planSha256 = sha256Hex(stableJson(planDocument));
  const placements = [];
  for (let unitIndex = 0; unitIndex < units.length; unitIndex += 1) {
    const unit = units[unitIndex];
    const occurrence = index.occurrences[unitIndex];
    if (unit?.occurrenceId !== occurrence.id) {
      invalid(`units[${unitIndex}].occurrenceId`, `must identify the next reviewed Plan occurrence ${occurrence.id} in prefix order.`);
    }
    if (unit.runId !== runId || !samePlanRevisionId(unit.planRevisionId, planRevisionId)) {
      invalid(`units[${unitIndex}]`, 'must preserve the same run and Plan revision identity throughout the prefix.');
    }
    const validated = validateCompositionUnitV3(unit, {
      planDocument, planRevisionId, planSha256, runId, occurrenceId: occurrence.id
    });
    for (const motif of validated.motifs) {
      placements.push({
        ...motif,
        startBeat: qAdd(qFrom(occurrence.startBeat), qFrom(motif.startBeat))
      });
    }
  }
  return validateMotifPlacementHistory(placements);
}

function exactDurationSeconds(index) {
  let duration = { n: 0, d: 1 };
  for (let tempoIndex = 0; tempoIndex < index.tempoMap.length; tempoIndex += 1) {
    const tempo = index.tempoMap[tempoIndex];
    const nextBeat = index.tempoMap[tempoIndex + 1]?.atBeat ?? qPublic(index.totalBeats);
    const beats = qSub(nextBeat, tempo.atBeat);
    const bpm = decimalRational(tempo.bpm, `musicalPlan.tempoMap[${tempoIndex}].bpm`);
    const seconds = qMul(beats, { n: 60n * bpm.d, d: bpm.n });
    duration = qAdd(qFrom(duration), qFrom(seconds));
  }
  return duration;
}

function eventEnd(event) {
  return qAdd(qFrom(event.startBeat), qFrom(event.durationBeats));
}

function validateMotifPlacementHistory(placements) {
  const placementsByMotif = new Map();
  const chronological = [...placements].sort((left, right) =>
    qCmp(qFrom(left.startBeat), qFrom(right.startBeat)) || left.motifId.localeCompare(right.motifId));
  for (const placement of chronological) {
    const previous = placementsByMotif.get(placement.motifId) ?? [];
    if (placement.relation === 'introduce' && previous.length) {
      invalid('document.composition.motifPlacements', `motif ${placement.motifId} cannot be introduced after its first placement.`);
    }
    if (['repeat', 'return', 'variation', 'development'].includes(placement.relation) && !previous.length) {
      invalid('document.composition.motifPlacements', `motif ${placement.motifId} must have an earlier placement before ${placement.relation}.`);
    }
    previous.push(placement);
    placementsByMotif.set(placement.motifId, previous);
  }
  return [...placementsByMotif.keys()];
}

function validateAggregateReferences(composition, index) {
  const eventById = new Map(composition.events.map(event => [event.id, event]));
  if (eventById.size !== composition.events.length) invalid('document.composition.events', 'event IDs must be globally unique.');
  validateMotifPlacementHistory(composition.motifPlacements);
  validateEventMotifMembership(composition.events, composition.motifPlacements, 'document.composition.events');

  const expectedTransitions = [];
  for (let indexValue = 0; indexValue < index.occurrences.length - 1; indexValue += 1) {
    const from = index.occurrences[indexValue];
    const to = index.occurrences[indexValue + 1];
    if (from.transitionIntent.trim()) expectedTransitions.push({ from, to });
  }
  if (composition.transitions.length !== expectedTransitions.length) invalid('document.composition.transitions', 'must contain exactly the transitions required by the reviewed Plan.');
  for (const [transitionIndex, expected] of expectedTransitions.entries()) {
    const transition = composition.transitions[transitionIndex];
    if (transition.fromOccurrenceId !== expected.from.id || transition.toOccurrenceId !== expected.to.id || transition.intent !== expected.from.transitionIntent) {
      invalid(`document.composition.transitions[${transitionIndex}]`, 'must preserve the reviewed outgoing transition and adjacent occurrence identities.');
    }
    if (new Set(transition.eventIds).size !== transition.eventIds.length || transition.eventIds.length < 2) invalid(`document.composition.transitions[${transitionIndex}].eventIds`, 'must identify at least two unique boundary events.');
    const refs = transition.eventIds.map(id => eventById.get(id));
    if (refs.some(event => !event)) invalid(`document.composition.transitions[${transitionIndex}].eventIds`, 'must resolve to saved composition events.');
    if (!refs.some(event => event.occurrenceId === expected.from.id && qEq(eventEnd(event), qAdd(qFrom(expected.from.startBeat), qFrom(expected.from.durationBeats))))
      || !refs.some(event => event.occurrenceId === expected.to.id && qEq(event.startBeat, expected.to.startBeat))) {
      invalid(`document.composition.transitions[${transitionIndex}].eventIds`, 'must identify authored events that meet on both sides of the occurrence boundary.');
    }
  }

  const finalOccurrence = index.occurrences.at(-1);
  if (composition.ending.occurrenceId !== finalOccurrence.id || composition.ending.intent !== index.ending.intent) invalid('document.composition.ending', 'must match the reviewed final occurrence and ending intent.');
  const endingEvents = composition.ending.eventIds.map(id => eventById.get(id));
  if (!endingEvents.length || endingEvents.some(event => !event || event.occurrenceId !== finalOccurrence.id)) invalid('document.composition.ending.eventIds', 'must identify final-occurrence events.');
  if (!endingEvents.some(event => qEq(eventEnd(event), qPublic(index.totalBeats)))) invalid('document.composition.ending.eventIds', 'at least one ending event must reach the exact end of the composition.');
}

export function unitFromComposition(composition, occurrence) {
  const subtractOccurrenceStart = beat => qSub(beat, occurrence.startBeat);
  const removeOccurrence = value => {
    const copy = structuredClone(value);
    delete copy.occurrenceId;
    return copy;
  };
  const unit = {
    schemaVersion: COMPOSITION_V3_UNIT_SCHEMA_VERSION,
    runId: composition.provenance.runId,
    planRevisionId: composition.sourcePlanRevisionId,
    planSha256: composition.sourceIntegrity.canonicalDocumentSha256,
    occurrenceId: occurrence.id,
    voices: composition.voices.filter(voice => voice.occurrenceId === occurrence.id).map(removeOccurrence),
    events: composition.events.filter(event => event.occurrenceId === occurrence.id).map(event => ({
      ...removeOccurrence(event), startBeat: subtractOccurrenceStart(event.startBeat)
    })),
    harmony: composition.harmony.filter(item => item.occurrenceId === occurrence.id).map(item => ({
      ...removeOccurrence(item), startBeat: subtractOccurrenceStart(item.startBeat)
    })),
    motifs: composition.motifPlacements.filter(item => item.occurrenceId === occurrence.id).map(item => ({
      ...removeOccurrence(item), startBeat: subtractOccurrenceStart(item.startBeat)
    })),
    grooveMap: composition.grooveMap.filter(item => item.occurrenceId === occurrence.id).map(item => ({
      startBeat: subtractOccurrenceStart(item.atBeat), subdivisionBeats: item.subdivisionBeats, longShortRatio: item.longShortRatio
    }))
  };
  const transition = composition.transitions.find(item => item.fromOccurrenceId === occurrence.id);
  if (transition) unit.transition = { toOccurrenceId: transition.toOccurrenceId, intent: transition.intent, eventIds: transition.eventIds };
  if (occurrence.id === composition.ending.occurrenceId) unit.ending = { intent: composition.ending.intent, eventIds: composition.ending.eventIds };
  return unit;
}

function validateCanonicalEventCoverage(composition, index) {
  for (const occurrence of index.occurrences) {
    const occurrenceStart = qFrom(occurrence.startBeat);
    const occurrenceEnd = qAdd(occurrenceStart, qFrom(occurrence.durationBeats));
    const occurrenceEvents = composition.events.filter(event => event.occurrenceId === occurrence.id);
    const voices = new Map(composition.voices
      .filter(voice => voice.occurrenceId === occurrence.id)
      .map(voice => [voice.id, voice]));

    for (const [voiceId, voice] of voices) {
      const lane = occurrenceEvents.filter(event => event.voiceId === voiceId)
        .sort((left, right) => qCmp(qFrom(left.startBeat), qFrom(right.startBeat)));
      for (let eventIndex = 1; eventIndex < lane.length; eventIndex += 1) {
        const previous = lane[eventIndex - 1];
        const current = lane[eventIndex];
        if (qCmp(qFrom(current.startBeat), eventEnd(previous)) < 0
          && (voice.kind !== 'percussion' || previous.kind === 'rest' || current.kind === 'rest')) {
          invalid('document.composition.events', `voice ${voiceId} contains overlapping events; use independent voice IDs for pitched polyphony and do not overlap explicit rests.`);
        }
      }
    }

    for (const partId of occurrence.requiredPartIds) {
      const partEvents = occurrenceEvents.filter(event => event.partId === partId)
        .sort((left, right) => qCmp(qFrom(left.startBeat), qFrom(right.startBeat)));
      if (!partEvents.length) invalid('document.composition.events', `required part ${partId} has no authored event in occurrence ${occurrence.id}.`);
      let coveredUntil = occurrenceStart;
      for (const event of partEvents) {
        const start = qFrom(event.startBeat);
        const end = eventEnd(event);
        if (qCmp(start, occurrenceStart) < 0 || qCmp(end, occurrenceEnd) > 0) {
          invalid('document.composition.events', `required part ${partId} has an event outside occurrence ${occurrence.id}.`);
        }
        if (qCmp(start, coveredUntil) > 0) {
          invalid('document.composition.events', `required part ${partId} has an uncovered span in occurrence ${occurrence.id}; encode silence with explicit rests.`);
        }
        if (qCmp(end, coveredUntil) > 0) coveredUntil = end;
      }
      if (!qEq(coveredUntil, occurrenceEnd)) {
        invalid('document.composition.events', `required part ${partId} must cover occurrence ${occurrence.id} with notes, hits, chords, or explicit rests.`);
      }
    }
  }
}

/** Validate a complete v3 score using its immutable approved Plan snapshot. */
export function validateCompositionV3(value, _currentPlanDocument = null) {
  const path = 'document.composition';
  object(value, path, [
    'schemaVersion', 'reviewState', 'sourcePlanRevisionId', 'sourceIntegrity', 'title', 'durationBeats', 'durationSeconds',
    'parts', 'occurrences', 'voices', 'events', 'harmony', 'motifPlacements', 'transitions', 'lyrics', 'ending',
    'tempoMap', 'meterMap', 'grooveMap', 'provenance', 'rehearsal'
  ]);
  if (value.schemaVersion !== COMPOSITION_V3_SCHEMA_VERSION) invalid(`${path}.schemaVersion`, `must equal ${COMPOSITION_V3_SCHEMA_VERSION}.`);
  if (!['draft', 'review_required'].includes(value.reviewState)) invalid(`${path}.reviewState`, 'must be draft or review_required.');
  safeId(value.sourcePlanRevisionId, `${path}.sourcePlanRevisionId`);
  const integrity = object(value.sourceIntegrity, `${path}.sourceIntegrity`, ['planRevisionId', 'canonicalDocumentSha256']);
  if (!samePlanRevisionId(integrity.planRevisionId, value.sourcePlanRevisionId)) invalid(`${path}.sourceIntegrity.planRevisionId`, 'must match sourcePlanRevisionId.');
  const provenance = object(value.provenance, `${path}.provenance`, ['runId', 'planReviewId', 'referenceSetSha256', 'approvedPlanDocument', 'sourcePlanDocument', 'snapshotOrigin', 'draftAuthority', 'planningReceipt', 'sourceDerivation', 'extensionProof']);
  safeId(provenance.runId, `${path}.provenance.runId`);
  if (provenance.planReviewId != null) safeId(provenance.planReviewId, `${path}.provenance.planReviewId`);
  if (provenance.referenceSetSha256 != null && !/^[a-f0-9]{64}$/.test(provenance.referenceSetSha256)) invalid(`${path}.provenance.referenceSetSha256`, 'must be a lowercase SHA-256 digest.');
  const approvedPlanDocument = compositionSourcePlan(value);
  if (!approvedPlanDocument || typeof approvedPlanDocument !== 'object') invalid(`${path}.provenance.approvedPlanDocument`, 'must retain the immutable reviewed Plan snapshot.');
  for (const key of ['parts', 'occurrences', 'voices', 'events', 'harmony', 'motifPlacements', 'transitions', 'lyrics', 'tempoMap', 'meterMap', 'grooveMap']) {
    if (!Array.isArray(value[key])) invalid(`${path}.${key}`, 'must be an array.');
  }
  object(value.ending, `${path}.ending`, ['occurrenceId', 'intent', 'eventIds']);
  const expectedPlanSha = sha256Hex(stableJson(approvedPlanDocument));
  if (!/^[a-f0-9]{64}$/.test(integrity.canonicalDocumentSha256) || integrity.canonicalDocumentSha256 !== expectedPlanSha) invalid(`${path}.sourceIntegrity.canonicalDocumentSha256`, 'must match the retained approved Plan snapshot.');
  const index = planIndex(approvedPlanDocument);
  text(value.title, `${path}.title`, 200);
  const durationBeats = normalizedBeat(value.durationBeats, `${path}.durationBeats`, { positive: true });
  if (!qEq(durationBeats, qPublic(index.totalBeats))) invalid(`${path}.durationBeats`, 'must equal the full ordered Plan occurrence duration.');
  const durationSeconds = normalizedBeat(value.durationSeconds, `${path}.durationSeconds`, { positive: true });
  if (!qEq(durationSeconds, exactDurationSeconds(index))) invalid(`${path}.durationSeconds`, 'must equal exact duration derived from the tempo map.');
  if (stableJson(value.parts) !== stableJson([...index.parts.values()])) invalid(`${path}.parts`, 'must preserve the reviewed Plan parts and role requirements.');
  if (stableJson(value.occurrences) !== stableJson(index.occurrences)) invalid(`${path}.occurrences`, 'must preserve the reviewed occurrence order and timing.');
  if (stableJson(value.tempoMap) !== stableJson(index.tempoMap) || stableJson(value.meterMap) !== stableJson(index.meterMap)) invalid(path, 'tempo and meter maps must match the reviewed Plan exactly.');
  if (stableJson(value.lyrics) !== stableJson(index.lyrics)) invalid(`${path}.lyrics`, 'must preserve reviewed lyric text and placements byte-for-byte.');

  const unitContexts = index.occurrences.map(occurrence => unitFromComposition(value, occurrence));
  for (const unit of unitContexts) validateCompositionUnitV3(unit, {
    planDocument: approvedPlanDocument,
    planRevisionId: value.sourcePlanRevisionId,
    planSha256: expectedPlanSha,
    runId: provenance.runId,
    occurrenceId: unit.occurrenceId
  });
  validateCanonicalEventCoverage(value, index);

  const allIds = [
    ...value.voices.map(item => item.id),
    ...value.events.map(item => item.id),
    ...value.harmony.map(item => item.id)
  ];
  if (new Set(allIds).size !== allIds.length) invalid(path, 'voice, event, and harmony IDs must be unique across the composition.');
  for (const [indexValue, event] of value.events.entries()) {
    if (indexValue && qCmp(qFrom(event.startBeat), qFrom(value.events[indexValue - 1].startBeat)) < 0) invalid(`${path}.events`, 'must be sorted by absolute beat position.');
  }
  if (!Array.isArray(value.grooveMap)) invalid(`${path}.grooveMap`, 'must be an array.');
  validateAggregateReferences(value, index);
  return value;
}

/** Assemble occurrence-local provider units into one complete, editable composition. */
export function assembleCompositionV3({
  planDocument,
  planRevisionId,
  planSha256,
  runId,
  planReviewId = null,
  referenceSetSha256 = null,
  draftAuthority = null,
  planningReceipt = null,
  sourceDerivation = null,
  extensionProof = null,
  units,
  title = null,
  reviewState = 'review_required'
} = {}) {
  const index = planIndex(planDocument);
  const expectedPlanSha = sha256Hex(stableJson(planDocument));
  if (planSha256 !== expectedPlanSha) invalid('planSha256', 'must match the canonical reviewed Plan document.');
  safeId(runId, 'runId');
  safeId(planRevisionId, 'planRevisionId');
  if (!Array.isArray(units) || units.length !== index.occurrences.length) invalid('units', 'must contain exactly one unit for every reviewed occurrence.');
  const byOccurrence = new Map();
  for (const unit of units) {
    const occurrenceId = safeId(unit?.occurrenceId, 'units[].occurrenceId');
    if (byOccurrence.has(occurrenceId)) invalid('units', `occurrence ${occurrenceId} has more than one unit.`);
    byOccurrence.set(occurrenceId, validateCompositionUnitV3(unit, { planDocument, planRevisionId, planSha256, runId, occurrenceId }));
  }
  if (index.occurrences.some(occurrence => !byOccurrence.has(occurrence.id))) invalid('units', 'are missing at least one reviewed occurrence.');
  if (referenceSetSha256 != null && !/^[a-f0-9]{64}$/.test(referenceSetSha256)) invalid('referenceSetSha256', 'must be a lowercase SHA-256 digest.');
  if (planReviewId != null) safeId(planReviewId, 'planReviewId');
  if (draftAuthority !== null) {
    validateDelegatedCompositionAuthority(draftAuthority);
    validateDelegatedPlanningReceipt(planningReceipt);
    if (planReviewId !== null) invalid('planReviewId', 'a delegated draft cannot claim a human Plan approval.');
    if (extensionProof !== null) validateCompositionExtensionProof(extensionProof, draftAuthority, sourceDerivation ? null : planDocument);
    if (sourceDerivation !== null) validateCompositionSourceDerivation(sourceDerivation, draftAuthority);
    if (!samePlanRevisionId(sourceDerivation?.baseRevisionId ?? draftAuthority.baseRevisionId, planRevisionId) || draftAuthority.referenceSetSha256 !== referenceSetSha256) invalid('draftAuthority', 'must match the real source revision and reference set.');
  } else if (planningReceipt !== null || sourceDerivation !== null || extensionProof !== null) invalid('planningReceipt', 'a delegated planning/derivation receipt requires explicit delegated authority.');

  const voices = [];
  const events = [];
  const harmony = [];
  const motifPlacements = [];
  const grooveMap = [];
  const transitions = [];
  let ending = null;
  for (const occurrence of index.occurrences) {
    const unit = byOccurrence.get(occurrence.id);
    voices.push(...unit.voices.map(voice => ({ ...voice, occurrenceId: occurrence.id })));
    events.push(...unit.events.map(event => ({ ...event, startBeat: qAdd(qFrom(occurrence.startBeat), qFrom(event.startBeat)) })));
    harmony.push(...unit.harmony.map(item => ({ ...item, startBeat: qAdd(qFrom(occurrence.startBeat), qFrom(item.startBeat)) })));
    motifPlacements.push(...unit.motifs.map(item => ({ ...item, startBeat: qAdd(qFrom(occurrence.startBeat), qFrom(item.startBeat)) })));
    grooveMap.push(...unit.grooveMap.map(item => ({
      occurrenceId: occurrence.id,
      atBeat: qAdd(qFrom(occurrence.startBeat), qFrom(item.startBeat)),
      subdivisionBeats: item.subdivisionBeats,
      longShortRatio: item.longShortRatio
    })));
    if (unit.transition) transitions.push(unit.transition);
    if (unit.ending) ending = unit.ending;
  }
  events.sort((left, right) => qCmp(qFrom(left.startBeat), qFrom(right.startBeat)) || left.partId.localeCompare(right.partId) || left.voiceId.localeCompare(right.voiceId) || left.id.localeCompare(right.id));
  harmony.sort((left, right) => qCmp(qFrom(left.startBeat), qFrom(right.startBeat)) || left.id.localeCompare(right.id));
  motifPlacements.sort((left, right) => qCmp(qFrom(left.startBeat), qFrom(right.startBeat)) || left.motifId.localeCompare(right.motifId));
  grooveMap.sort((left, right) => qCmp(qFrom(left.atBeat), qFrom(right.atBeat)));
  const composition = {
    schemaVersion: COMPOSITION_V3_SCHEMA_VERSION,
    reviewState,
    sourcePlanRevisionId: planRevisionId,
    sourceIntegrity: { planRevisionId, canonicalDocumentSha256: expectedPlanSha },
    title: text(title ?? planDocument.title ?? index.plan.title ?? 'Untitled composition', 'title', 200),
    durationBeats: qPublic(index.totalBeats),
    durationSeconds: exactDurationSeconds(index),
    parts: [...index.parts.values()],
    occurrences: index.occurrences,
    voices,
    events,
    harmony,
    motifPlacements,
    transitions,
    lyrics: index.lyrics,
    ending,
    tempoMap: index.tempoMap,
    meterMap: index.meterMap,
    grooveMap,
    provenance: {
      runId,
      ...(planReviewId == null ? {} : { planReviewId }),
      ...(referenceSetSha256 == null ? {} : { referenceSetSha256 }),
      ...(draftAuthority === null ? { approvedPlanDocument: structuredClone(planDocument) } : {
        snapshotOrigin: sourceDerivation === null ? 'staged_plan_from_owner_request' : 'derived_plan_from_owner_command',
        ...(sourceDerivation === null ? {} : { sourceDerivation: structuredClone(sourceDerivation) }),
        ...(extensionProof === null ? {} : { extensionProof: structuredClone(extensionProof) }),
        sourcePlanDocument: structuredClone(planDocument),
        draftAuthority: structuredClone(draftAuthority),
        planningReceipt: structuredClone(planningReceipt)
      })
    }
  };
  validateCompositionV3(composition);
  return composition;
}

export function isCompositionV3(value) {
  return value?.schemaVersion === COMPOSITION_V3_SCHEMA_VERSION;
}

/** Validate the approved musical contract before any composer unit is requested. */
export function validateCompositionPlanV3(planDocument){planIndex(planDocument);return true;}
