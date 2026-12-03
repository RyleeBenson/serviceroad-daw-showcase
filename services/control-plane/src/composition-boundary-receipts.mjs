import { HttpError, sha256Hex, stableJson } from './domain.mjs';

function invalid(path, message) {
  throw new HttpError(400, 'invalid_plan', `${path}: ${message}`);
}

function object(value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.');
  return value;
}

function safeId(value, path) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/.test(value)) {
    invalid(path, 'must be a stable identifier.');
  }
  return value;
}

function rational(value, path, { positive = false, nonNegative = false } = {}) {
  object(value, path);
  if (Object.keys(value).some(key => !['n', 'd'].includes(key))) invalid(path, 'must contain only n and d.');
  if (!Number.isSafeInteger(value.n) || !Number.isSafeInteger(value.d) || value.d <= 0) {
    invalid(path, 'must contain safe integer numerator and positive denominator.');
  }
  const n = BigInt(value.n);
  const d = BigInt(value.d);
  if (positive && n <= 0n) invalid(path, 'must be positive.');
  if (nonNegative && n < 0n) invalid(path, 'must be non-negative.');
  return { n, d };
}

function gcd(a, b) {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}

function normalized(value) {
  const divisor = gcd(value.n, value.d);
  const n = value.n / divisor;
  const d = value.d / divisor;
  if (n < BigInt(Number.MIN_SAFE_INTEGER) || n > BigInt(Number.MAX_SAFE_INTEGER)
    || d > BigInt(Number.MAX_SAFE_INTEGER)) {
    invalid('rational', 'exceeds safe integer storage.');
  }
  return { n: Number(n), d: Number(d) };
}

function add(left, right) {
  const n = left.n * right.d + right.n * left.d;
  const d = left.d * right.d;
  const divisor = gcd(n, d);
  return { n: n / divisor, d: d / divisor };
}

function equal(left, right) {
  return left.n * right.d === right.n * left.d;
}

function compare(left, right) {
  const a = left.n * right.d;
  const b = right.n * left.d;
  return a < b ? -1 : a > b ? 1 : 0;
}

function planContext(planDocument) {
  object(planDocument, 'planDocument');
  const plan = planDocument.musicalPlan ?? planDocument;
  object(plan, 'planDocument.musicalPlan');
  if (!Array.isArray(plan.parts) || !plan.parts.length) invalid('musicalPlan.parts', 'must contain at least one part.');
  if (!Array.isArray(plan.occurrences) || !plan.occurrences.length) invalid('musicalPlan.occurrences', 'must contain ordered occurrences.');

  const parts = new Map();
  for (const [index, raw] of plan.parts.entries()) {
    object(raw, `musicalPlan.parts[${index}]`);
    const id = safeId(raw.id, `musicalPlan.parts[${index}].id`);
    if (parts.has(id)) invalid(`musicalPlan.parts[${index}].id`, 'must be unique.');
    parts.set(id, { id, required: raw.required === true });
  }

  const occurrences = [];
  const occurrenceById = new Map();
  let cursor = { n: 0n, d: 1n };
  for (const [index, raw] of plan.occurrences.entries()) {
    const path = `musicalPlan.occurrences[${index}]`;
    object(raw, path);
    const id = safeId(raw.id, `${path}.id`);
    if (occurrenceById.has(id)) invalid(`${path}.id`, 'must be unique.');
    const start = rational(raw.startBeat, `${path}.startBeat`, { nonNegative: true });
    const duration = rational(raw.durationBeats, `${path}.durationBeats`, { positive: true });
    if (!equal(start, cursor)) invalid(`${path}.startBeat`, 'must continue the preceding occurrence exactly.');
    const requiredPartIds = raw.requiredPartIds ?? [...parts.values()].filter(part => part.required).map(part => part.id);
    if (!Array.isArray(requiredPartIds)) invalid(`${path}.requiredPartIds`, 'must be an array.');
    const required = new Set();
    for (const [partIndex, partIdValue] of requiredPartIds.entries()) {
      const partId = safeId(partIdValue, `${path}.requiredPartIds[${partIndex}]`);
      if (!parts.has(partId) || required.has(partId)) invalid(`${path}.requiredPartIds[${partIndex}]`, 'must identify a unique declared part.');
      required.add(partId);
    }
    const occurrence = {
      id,
      startBeat: normalized(start),
      durationBeats: normalized(duration),
      endBeat: normalized(add(start, duration)),
      requiredPartIds: [...required],
      transitionIntent: typeof raw.transitionIntent === 'string' ? raw.transitionIntent : ''
    };
    occurrences.push(occurrence);
    occurrenceById.set(id, occurrence);
    cursor = add(start, duration);
  }
  const ending = object(plan.ending, 'musicalPlan.ending');
  if (ending.occurrenceId !== occurrences.at(-1).id) invalid('musicalPlan.ending.occurrenceId', 'must identify the final occurrence.');
  if (typeof ending.intent !== 'string' || !ending.intent.trim()) invalid('musicalPlan.ending.intent', 'must contain the reviewed ending intent.');
  return { plan, parts, occurrences, occurrenceById, ending };
}

function indexUnit(unit, occurrence, parts) {
  const path = `units[${occurrence.id}]`;
  object(unit, path);
  if (unit.occurrenceId !== occurrence.id) invalid(`${path}.occurrenceId`, 'must match the ordered Plan occurrence.');
  if (!Array.isArray(unit.events) || !unit.events.length) invalid(`${path}.events`, 'must contain authored events before boundary receipts can be compiled.');
  const eventById = new Map();
  const events = [];
  for (const [eventIndex, raw] of unit.events.entries()) {
    const eventPath = `${path}.events[${eventIndex}]`;
    object(raw, eventPath);
    const id = safeId(raw.id, `${eventPath}.id`);
    if (!id.startsWith(`${occurrence.id}:`)) invalid(`${eventPath}.id`, 'must belong to this occurrence.');
    if (eventById.has(id)) invalid(`${eventPath}.id`, 'must be unique within the occurrence.');
    if (raw.occurrenceId != null && raw.occurrenceId !== occurrence.id) invalid(`${eventPath}.occurrenceId`, 'must match this occurrence.');
    const partId = safeId(raw.partId, `${eventPath}.partId`);
    if (!parts.has(partId)) invalid(`${eventPath}.partId`, 'must identify a declared Plan part.');
    const start = rational(raw.startBeat, `${eventPath}.startBeat`, { nonNegative: true });
    const duration = rational(raw.durationBeats, `${eventPath}.durationBeats`, { positive: true });
    const end = add(start, duration);
    if (compare(end, rational(occurrence.durationBeats, `${path}.durationBeats`, { positive: true })) > 0) {
      invalid(eventPath, 'extends beyond its occurrence.');
    }
    const event = { id, partId, startBeat: normalized(start), durationBeats: normalized(duration), endBeat: normalized(end) };
    events.push(event);
    eventById.set(id, event);
  }
  const terminalEvents = events.filter(event => equal(
    rational(event.endBeat, `${path}.events[${event.id}].endBeat`),
    rational(occurrence.durationBeats, `${path}.durationBeats`, { positive: true })
  ));
  const terminalIds = terminalEvents.map(event => event.id);
  for (const partId of occurrence.requiredPartIds) {
    if (!terminalEvents.some(event => event.partId === partId)) {
      invalid(`${path}.events`, `required part ${partId} has no authored event ending at this occurrence boundary.`);
    }
  }
  return { eventById, terminalEvents, terminalIds };
}

function compileTransition(unit, occurrence, nextOccurrence, currentIndex, nextIndex) {
  const path = `units[${occurrence.id}].transition`;
  if (unit.ending != null) invalid(`units[${occurrence.id}].ending`, 'is only valid on the final Plan occurrence.');
  const transition = object(unit.transition, path);
  if (transition.toOccurrenceId !== nextOccurrence.id) invalid(`${path}.toOccurrenceId`, 'must identify the adjacent next occurrence.');
  if (transition.fromOccurrenceId != null && transition.fromOccurrenceId !== occurrence.id) invalid(`${path}.fromOccurrenceId`, 'must identify this source occurrence.');
  if (transition.intent != null && transition.intent !== occurrence.transitionIntent) invalid(`${path}.intent`, 'must preserve the reviewed transition intent.');
  const originalEventIds = transition.eventIds ?? [];
  if (!Array.isArray(originalEventIds)) invalid(`${path}.eventIds`, 'must be an array.');
  const refs = [...originalEventIds];
  if (nextIndex) {
    const entry = nextIndex.eventById.get(`${nextOccurrence.id}:entry`);
    if (!entry) invalid(`${path}.eventIds`, 'the known next occurrence must contain its exact authored entry event.');
    if (!equal(rational(entry.startBeat, `${path}.nextEntry.startBeat`, { nonNegative: true }), { n: 0n, d: 1n })) {
      invalid(`${path}.eventIds`, 'the next occurrence entry must start at its local beat zero.');
    }
  }
  const seen = new Set();
  let hasTerminal = false;
  let hasEntry = false;
  for (const [index, refValue] of refs.entries()) {
    const ref = safeId(refValue, `${path}.eventIds[${index}]`);
    if (seen.has(ref)) invalid(`${path}.eventIds[${index}]`, 'duplicate boundary event IDs are not allowed.');
    seen.add(ref);
    if (ref === `${nextOccurrence.id}:entry`) {
      hasEntry = true;
      if (nextIndex) {
        const entry = nextIndex.eventById.get(ref);
        if (!entry) invalid(`${path}.eventIds[${index}]`, 'must resolve to the authored next occurrence entry.');
        if (!equal(rational(entry.startBeat, `${path}.nextEntry.startBeat`, { nonNegative: true }), { n: 0n, d: 1n })) {
          invalid(`${path}.eventIds[${index}]`, 'the next occurrence entry must start at its local beat zero.');
        }
      }
      continue;
    }
    const event = currentIndex.eventById.get(ref);
    if (!event) invalid(`${path}.eventIds[${index}]`, 'must resolve to an authored event in this source occurrence or the exact next entry.');
    if (currentIndex.terminalIds.includes(ref)) hasTerminal = true;
  }

  const addedEventIds = [];
  if (!hasTerminal) {
    for (const id of currentIndex.terminalIds) {
      if (!seen.has(id)) {
        refs.push(id);
        seen.add(id);
        addedEventIds.push(id);
      }
    }
  }
  if (!hasEntry) {
    refs.push(`${nextOccurrence.id}:entry`);
    addedEventIds.push(`${nextOccurrence.id}:entry`);
  }
  if (!currentIndex.terminalIds.some(id => refs.includes(id))) invalid(path, 'has no authored source event at the exact occurrence end.');
  if (!refs.includes(`${nextOccurrence.id}:entry`)) invalid(path, 'must include the exact adjacent occurrence entry.');

  return {
    unit: { ...unit, transition: { ...transition, eventIds: [...refs] } },
    audit: {
      fromOccurrenceId: occurrence.id,
      toOccurrenceId: nextOccurrence.id,
      sourceBoundary: { localBeat: occurrence.durationBeats, globalBeat: occurrence.endBeat },
      sourceTerminalEventIds: [...currentIndex.terminalIds],
      originalEventIds: [...originalEventIds],
      addedEventIds,
      nextEntry: {
        eventId: `${nextOccurrence.id}:entry`,
        expectedLocalBeat: { n: 0, d: 1 },
        status: nextIndex ? 'resolved' : 'pending-prefix',
        ...(nextIndex ? { authoredLocalBeat: nextIndex.eventById.get(`${nextOccurrence.id}:entry`)?.startBeat ?? null } : {})
      }
    }
  };
}

function compileEnding(unit, occurrence, context, unitIndex) {
  const path = `units[${occurrence.id}].ending`;
  const ending = object(unit.ending, path);
  if (ending.occurrenceId != null && ending.occurrenceId !== occurrence.id) invalid(`${path}.occurrenceId`, 'must identify the final occurrence.');
  if (ending.intent !== context.ending.intent) invalid(`${path}.intent`, 'must preserve the reviewed ending intent.');
  const originalEventIds = ending.eventIds ?? [];
  if (!Array.isArray(originalEventIds)) invalid(`${path}.eventIds`, 'must be an array.');
  const refs = [...originalEventIds];
  const seen = new Set();
  let hasTerminal = false;
  for (const [index, refValue] of refs.entries()) {
    const ref = safeId(refValue, `${path}.eventIds[${index}]`);
    if (seen.has(ref)) invalid(`${path}.eventIds[${index}]`, 'duplicate ending event IDs are not allowed.');
    seen.add(ref);
    const event = unitIndex.eventById.get(ref);
    if (!event) invalid(`${path}.eventIds[${index}]`, 'must resolve to an authored event in the final occurrence.');
    if (unitIndex.terminalIds.includes(ref)) hasTerminal = true;
  }
  const addedEventIds = [];
  if (!hasTerminal) {
    for (const id of unitIndex.terminalIds) {
      if (!seen.has(id)) {
        refs.push(id);
        seen.add(id);
        addedEventIds.push(id);
      }
    }
  }
  if (!unitIndex.terminalIds.some(id => refs.includes(id))) invalid(path, 'must include an authored event at the exact composition end.');
  return {
    unit: { ...unit, ending: { ...ending, eventIds: [...refs] } },
    audit: {
      occurrenceId: occurrence.id,
      intent: context.ending.intent,
      sourceBoundary: { localBeat: occurrence.durationBeats, globalBeat: occurrence.endBeat },
      sourceTerminalEventIds: [...unitIndex.terminalIds],
      originalEventIds: [...originalEventIds],
      addedEventIds
    }
  };
}

/** Admit only the fresh compiler-owned wire. Never erase authored/owner
 * pointer selections or repair an unresolved historical citation. */
export function assertCompilerOwnedCompositionBoundaries(unit, { compile, compileBoundaryReceipts, retainedBoundaryContext, compileAddedPartMetadata } = {}) {
  if (!compile || !compileBoundaryReceipts || retainedBoundaryContext != null || compileAddedPartMetadata) {
    invalid('compositionUnit.boundaryWire', 'compiler-owned boundaries require complete fresh-unit compilation, not a retained or added-part scope.');
  }
  object(unit, 'compositionUnit');
  for (const field of ['transition', 'ending']) {
    if (unit[field] != null) {
      object(unit[field], `compositionUnit.${field}`);
      if (unit[field].eventIds !== null) invalid(`compositionUnit.${field}.eventIds`, 'must be null in the compiler-owned boundary contract; explicit selections are not discarded.');
    }
  }
}

/** Add exact boundary pointers to authored events, without changing any musical payload. */
export function compileCompositionBoundaryReceipts({ planDocument, units } = {}) {
  const context = planContext(planDocument);
  if (!Array.isArray(units) || !units.length || units.length > context.occurrences.length) {
    invalid('units', 'must be a non-empty ordered Plan prefix.');
  }
  const sourceUnits = structuredClone(units);
  const originalUnitsSha256 = sha256Hex(stableJson(sourceUnits));
  for (let index = 0; index < sourceUnits.length; index += 1) {
    if (sourceUnits[index]?.occurrenceId !== context.occurrences[index].id) {
      invalid(`units[${index}].occurrenceId`, 'units must form an ordered prefix of the reviewed Plan occurrences.');
    }
  }
  const unitIndexes = sourceUnits.map((unit, index) => indexUnit(unit, context.occurrences[index], context.parts));
  const transitions = [];
  const endings = [];
  const compiledUnits = sourceUnits.map((unit, index) => {
    const occurrence = context.occurrences[index];
    const nextOccurrence = context.occurrences[index + 1];
    const nextIndex = index + 1 < unitIndexes.length ? unitIndexes[index + 1] : null;
    if (nextOccurrence && occurrence.transitionIntent.trim()) {
      const compiled = compileTransition(unit, occurrence, nextOccurrence, unitIndexes[index], nextIndex);
      transitions.push(compiled.audit);
      return compiled.unit;
    }
    if (!nextOccurrence && unit.transition != null) invalid(`units[${occurrence.id}].transition`, 'is not valid on the final Plan occurrence.');
    if (unit.transition != null) invalid(`units[${occurrence.id}].transition`, 'is only valid when the reviewed occurrence has an outgoing transition intent.');
    if (nextOccurrence) {
      if (unit.ending != null) invalid(`units[${occurrence.id}].ending`, 'is only valid on the final Plan occurrence.');
      return unit;
    }
    const compiled = compileEnding(unit, occurrence, context, unitIndexes[index]);
    endings.push(compiled.audit);
    return compiled.unit;
  });

  const stripReceipts = unit => ({
    ...unit,
    ...(unit.transition ? { transition: { ...unit.transition, eventIds: [] } } : {}),
    ...(unit.ending ? { ending: { ...unit.ending, eventIds: [] } } : {})
  });

  return {
    compiledUnits,
    audit: {
      schemaVersion: 1,
      planDocumentSha256: sha256Hex(stableJson(planDocument)),
      originalUnitsSha256,
      compiledUnitsSha256: sha256Hex(stableJson(compiledUnits)),
      units: sourceUnits.map((unit, index) => ({
        occurrenceId: unit.occurrenceId,
        originalSha256: sha256Hex(stableJson(unit)),
        compiledSha256: sha256Hex(stableJson(compiledUnits[index])),
        originalPayloadSha256: sha256Hex(stableJson(stripReceipts(unit))),
        compiledPayloadSha256: sha256Hex(stableJson(stripReceipts(compiledUnits[index])))
      })),
      transitions,
      endings
    }
  };
}

/** Resolve only hash-bound inherited context in an added part's ending receipt.
 * It remains contextual evidence; scoped ending pointers name new authored
 * events. No event, timing, motif, pitch or inherited canonical receipt changes. */
export function resolveAddedPartEndingReferences({unit,planDocument,retainedBoundaryContext,unexpandedTemplateEventIds=[]}={}){
 const hash=value=>sha256Hex(stableJson(value));
 if(!retainedBoundaryContext)return {unit,audit:null};
 const {unit:retained,extensionProof:proof}=retainedBoundaryContext;
 const {sha256,...body}=proof??{};
 if(!proof||!['canonical-retained-extension-v1','canonical-retained-extension-v2'].includes(proof.version)||sha256!==hash(body)
   ||proof.scope?.kind!=='add_occurrence_parts'||proof.authoringPlanSha256!==hash(planDocument)
   ||proof.authorOccurrenceIds?.length!==1||proof.authorOccurrenceIds[0]!==unit.occurrenceId
   ||retained?.occurrenceId!==unit.occurrenceId||!proof.inheritedUnitHashes?.some(x=>x.occurrenceId===unit.occurrenceId&&x.sha256===hash(retained))
   ||planDocument.musicalPlan.occurrences.at(-1)?.id!==unit.occurrenceId)
  invalid('retainedBoundaryContext','must match the exact scoped extension and inherited unit.');
 const path=`units[${unit.occurrenceId}].ending`,ending=object(unit.ending,path),refs=ending.eventIds??[];
 if(!Array.isArray(refs))invalid(`${path}.eventIds`,'must be an array.');
 const local=new Set((unit.events??[]).map(e=>e.id)),inherited=new Map((retained.events??[]).map(e=>[e.id,e]));
 const seen=new Set(),localEventIds=[],inheritedEventIds=[];
 for(const [index,value]of refs.entries()){
  const id=safeId(value,`${path}.eventIds[${index}]`);
  if(seen.has(id))invalid(`${path}.eventIds[${index}]`,'duplicate ending event IDs are not allowed.');seen.add(id);
  if(local.has(id)){localEventIds.push(id);continue;}
  if(unexpandedTemplateEventIds.includes(id))invalid(`${path}.eventIds[${index}]`,'an unexpanded pattern-template reference cannot be reinterpreted as inherited context.');
  const event=inherited.get(id);
  if(!event||proof.authorPartIds.includes(event.partId))invalid(`${path}.eventIds[${index}]`,'must resolve to an authored event in the final occurrence.');
  inheritedEventIds.push(id);
 }
 if(!inheritedEventIds.length)return {unit,audit:null};
 const resolved={...unit,ending:{...ending,eventIds:localEventIds}};
 const payload=value=>({...value,ending:{...value.ending,eventIds:[]}});
 return {unit:resolved,audit:{version:'added-part-ending-reference-resolution-v1',occurrenceId:unit.occurrenceId,
  extensionProofSha256:hash(proof),retainedUnitSha256:hash(retained),originalUnitSha256:hash(unit),resolvedUnitSha256:hash(resolved),
  originalEventIds:[...refs],localEventIds,inheritedEventIds,
  originalPayloadSha256:hash(payload(unit)),resolvedPayloadSha256:hash(payload(resolved))}};
}
