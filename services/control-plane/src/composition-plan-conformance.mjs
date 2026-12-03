import {encodeApprovedPlanPrompt} from './approved-plan-prompt-encoding.mjs';
import { encodeCompositionEventTable } from './composition-event-table.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateCompositionV3 } from './composition-v3.mjs';

export const COMPOSITION_PLAN_CONFORMANCE_CONTRACT_VERSION = 1;

const DEPLOYMENT = 'serviceroad-coproducer-luna';
const OUTPUT_TOKENS = 128000;
const SHA256 = /^[a-f0-9]{64}$/;
const hash = value => sha256Hex(stableJson(value));

function invalid(code, message, status = 400) {
  throw new HttpError(status, code, message);
}

function planOf(planDocument) {
  if (!planDocument || typeof planDocument !== 'object' || Array.isArray(planDocument)) {
    invalid('composition_conformance_plan_invalid', 'An approved Plan document is required.');
  }
  const plan = planDocument.musicalPlan ?? planDocument;
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)
    || !Array.isArray(plan.parts) || !Array.isArray(plan.occurrences)
    || (plan.motifs !== undefined && !Array.isArray(plan.motifs)) || !plan.ending) {
    invalid('composition_conformance_plan_invalid', 'The approved Plan must contain parts, ordered occurrences, motifs, and an ending.');
  }
  return plan;
}

function assertCurrentInputs(planDocument, composition) {
  const plan = planOf(planDocument);
  if (!composition || typeof composition !== 'object' || Array.isArray(composition)
    || composition.schemaVersion !== 3 || !composition.provenance?.approvedPlanDocument) {
    invalid('composition_conformance_composition_invalid', 'A complete schema-v3 composition with its approved Plan snapshot is required.');
  }
  try {
    validateCompositionV3(composition);
  } catch (error) {
    invalid('composition_conformance_composition_invalid', `The complete score is not a valid saved composition: ${error.message}`);
  }
  const approvedPlan = composition.provenance.approvedPlanDocument;
  if (stableJson(approvedPlan) !== stableJson(planDocument)) {
    invalid('composition_conformance_stale', 'The supplied Plan does not exactly match the Plan snapshot that authorized this composition.', 409);
  }
  const planSha256 = hash(planDocument);
  const compositionSha256 = hash(composition);
  if (composition.sourceIntegrity?.canonicalDocumentSha256 !== planSha256) {
    invalid('composition_conformance_stale', 'The composition and approved Plan identity do not match.', 409);
  }
  return { plan, planSha256, compositionSha256 };
}

function requirement(path, kind, fields) {
  return { requirementId: path, planPath: path, kind, ...fields };
}

/** Build an exact, read-only ledger of the authored role text for each Plan part. */
export function deriveCompositionAuthoredPartDirectionFacts({ planDocument, composition } = {}) {
  const plan = planOf(planDocument);
  const scoreParts = Array.isArray(composition?.parts) ? composition.parts : [];
  return plan.parts.map((planPart, planIndex) => {
    if (!planPart || typeof planPart.id !== 'string' || typeof planPart.role !== 'string') {
      invalid('composition_conformance_plan_invalid', `musicalPlan.parts[${planIndex}] is missing its stable id or role.`);
    }
    const scorePartMatches = scoreParts.flatMap((part, scoreIndex) => part?.id === planPart.id
      ? [{ part, scoreIndex }] : []);
    const uniqueMatch = scorePartMatches.length === 1 ? scorePartMatches[0] : null;
    const hasRole = Boolean(uniqueMatch && Object.hasOwn(uniqueMatch.part, 'role'));
    const actualRole = hasRole ? uniqueMatch.part.role : undefined;
    const actualRoleIsText = typeof actualRole === 'string';
    return {
      requirementId: `/musicalPlan/parts/${planIndex}/role`,
      partId: planPart.id,
      planPath: `/musicalPlan/parts/${planIndex}/role`,
      scorePartMatchCount: scorePartMatches.length,
      scorePartIndexes: scorePartMatches.map(match => match.scoreIndex),
      scoreRolePaths: scorePartMatches.map(match => `/composition/parts/${match.scoreIndex}/role`),
      scoreRolePath: uniqueMatch ? `/composition/parts/${uniqueMatch.scoreIndex}/role` : null,
      scoreRoleFieldPresent: hasRole,
      scoreRoleType: hasRole ? typeof actualRole : null,
      scoreRoleText: actualRoleIsText ? actualRole : null,
      scoreRoleValueSha256: hasRole && actualRole !== undefined ? hash(actualRole) : null,
      planRoleText: planPart.role,
      planRoleSha256: hash(planPart.role),
      exactTextMatch: Boolean(uniqueMatch && actualRoleIsText && actualRole === planPart.role)
    };
  });
}

/** Derive every conformance check from the immutable approved Plan, in Plan order. */
export function deriveCompositionPlanConformanceRequirements({ planDocument } = {}) {
  const plan = planOf(planDocument);
  if (!Array.isArray(plan.parts) || !Array.isArray(plan.occurrences)) {
    invalid('composition_conformance_plan_invalid', 'Plan requirements cannot be derived from incomplete Plan arrays.');
  }
  const motifs = plan.motifs ?? [];
  const requirements = [];
  for (const [partIndex, part] of plan.parts.entries()) {
    if (!part || typeof part.id !== 'string' || typeof part.role !== 'string') {
      invalid('composition_conformance_plan_invalid', `musicalPlan.parts[${partIndex}] is missing its stable id or role.`);
    }
    const defaultRequiredPartIds = plan.parts.filter(item => item.required === true).map(item => item.id);
    const occurrenceIds = plan.occurrences
      .filter(occurrence => (occurrence.requiredPartIds ?? defaultRequiredPartIds).includes(part.id))
      .map(occurrence => occurrence.id);
    requirements.push(requirement(`/musicalPlan/parts/${partIndex}/role`, 'part_role', {
      partId: part.id,
      partName: part.name,
      occurrenceIds,
      intent: part.role
    }));
  }
  for (const [occurrenceIndex, occurrence] of plan.occurrences.entries()) {
    if (!occurrence || typeof occurrence.id !== 'string' || typeof occurrence.harmonicIntent !== 'string') {
      invalid('composition_conformance_plan_invalid', `musicalPlan.occurrences[${occurrenceIndex}] is missing its stable id or harmonic intent.`);
    }
    requirements.push(requirement(`/musicalPlan/occurrences/${occurrenceIndex}/harmonicIntent`, 'occurrence_harmony', {
      occurrenceId: occurrence.id,
      occurrenceIds: [occurrence.id],
      occurrenceName: occurrence.name,
      intent: occurrence.harmonicIntent
    }));
    if (typeof occurrence.transitionIntent === 'string' && occurrence.transitionIntent.trim()) {
      const next = plan.occurrences[occurrenceIndex + 1];
      if (next) {
        requirements.push(requirement(`/musicalPlan/occurrences/${occurrenceIndex}/transitionIntent`, 'occurrence_transition', {
          fromOccurrenceId: occurrence.id,
          toOccurrenceId: next.id,
          occurrenceIds: [occurrence.id, next.id],
          intent: occurrence.transitionIntent
        }));
      } else {
        requirements.push(requirement(`/musicalPlan/occurrences/${occurrenceIndex}/transitionIntent`, 'final_tail_intent', {
          occurrenceId: occurrence.id,
          occurrenceIds: [occurrence.id],
          intent: occurrence.transitionIntent
        }));
      }
    }
  }
  const motifOccurrences = new Map(motifs.map(motif => [motif.id, []]));
  for (const occurrence of plan.occurrences) {
    for (const motifId of occurrence.recurringIdeaIds ?? []) {
      if (!motifOccurrences.has(motifId)) invalid('composition_conformance_plan_invalid', `Occurrence ${occurrence.id} references undeclared motif ${motifId}.`);
      motifOccurrences.get(motifId).push(occurrence.id);
    }
  }
  for (const [motifIndex, motif] of motifs.entries()) {
    if (!motif || typeof motif.id !== 'string' || typeof motif.description !== 'string') {
      invalid('composition_conformance_plan_invalid', `musicalPlan.motifs[${motifIndex}] is missing its stable id or description.`);
    }
    requirements.push(requirement(`/musicalPlan/motifs/${motifIndex}/description`, 'motif_realization', {
      motifId: motif.id,
      occurrenceIds: motifOccurrences.get(motif.id) ?? [],
      intent: motif.description
    }));
  }
  if (typeof plan.ending?.intent !== 'string' || typeof plan.ending.occurrenceId !== 'string') {
    invalid('composition_conformance_plan_invalid', 'musicalPlan.ending must retain its exact intent and final occurrence identity.');
  }
  requirements.push(requirement('/musicalPlan/ending/intent', 'ending_realization', {
    occurrenceId: plan.ending.occurrenceId,
    occurrenceIds: [plan.ending.occurrenceId],
    intent: plan.ending.intent
  }));
  return requirements;
}

function assessmentSchema(requirements) {
  return {
    type: 'object', additionalProperties: false,
    properties: {
      status: { type: 'string', enum: ['pass', 'review_required'] },
      requirementAssessments: {
        type: 'array', minItems: requirements.length, maxItems: requirements.length,
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            requirementId: { type: 'string', enum: requirements.map(item => item.requirementId) },
            status: { type: 'string', enum: ['pass', 'fail', 'uncertain'] },
            eventIds: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 192 } },
            reason: { type: 'string', minLength: 1, maxLength: 4000 }
          },
          required: ['requirementId', 'status', 'eventIds', 'reason']
        }
      },
      issues: { type: 'array', maxItems: 40, items: { type: 'string', minLength: 1, maxLength: 2000 } }
    },
    required: ['status', 'requirementAssessments', 'issues']
  };
}

function buildScoreRepresentation(composition) {
  const score = structuredClone({
    schemaVersion: composition.schemaVersion,
    reviewState: composition.reviewState,
    sourcePlanRevisionId: composition.sourcePlanRevisionId,
    sourceIntegrity: composition.sourceIntegrity,
    title: composition.title,
    durationBeats: composition.durationBeats,
    durationSeconds: composition.durationSeconds,
    parts: composition.parts,
    occurrences: composition.occurrences,
    voices: composition.voices,
    events: composition.events,
    harmony: composition.harmony,
    motifPlacements: composition.motifPlacements,
    transitions: composition.transitions,
    lyrics: composition.lyrics,
    ending: composition.ending,
    tempoMap: composition.tempoMap,
    meterMap: composition.meterMap,
    grooveMap: composition.grooveMap,
    provenance: {
      runId: composition.provenance.runId,
      planReviewId: composition.provenance.planReviewId ?? null,
      referenceSetSha256: composition.provenance.referenceSetSha256 ?? null
    }
  });
  let eventEncoding = { encoding: 'raw_events', eventsSha256: hash(composition.events), eventCount: composition.events.length };
  const packed = encodeCompositionEventTable(composition.events);
  if (packed) {
    delete score.events;
    score.eventTable = packed.eventTable;
    eventEncoding = { encoding: packed.proof.encoding, ...packed.proof };
  }
  return { score, eventEncoding };
}

const reviewInstructions = [
  'You are a separate Plan-to-score conformance reviewer for a completed Service Road composition.',
  'Judge every listed requirement against the complete, exact approved Plan and complete symbolic score supplied below.',
  'The requirement list is mechanically derived from Plan paths. Do not add requirements, drop requirements, or use broad style fit to excuse a missing local musical commitment.',
  'For harmony and transitions, inspect actual written note/chord pitches and exact onsets, durations, and boundary positions. Harmony labels or metadata alone are not sufficient evidence.',
  'For each pass, cite actual saved score event IDs that support the claim. Never cite invented IDs. A role label, motif placement label, or ending label alone does not prove its written realization.',
  'A motif requirement includes every occurrence that the Plan assigns to it. Compare written pitches, rhythms, and transformations in each assigned occurrence; motif labels alone do not prove realization.',
  'If the final occurrence has a non-empty transitionIntent, assess that exact text as a final-tail or ending instruction against its final-occurrence events; do not expect a following section.',
  'The ending must be supported by written final-occurrence events through the exact composition boundary. Explain any missing or misplaced final attack, voicing, rest, or cutoff.',
  'Assess only symbolic composition content. Do not claim to have heard audio or judge rendered tone, mix, performance, or human approval. Text-only performance or timbre directions may be judged as authored instructions, not as audible results.',
  'Return one assessment for every requirement ID exactly once. Any unsupported, missing, contradictory, or unclear plan commitment must be fail or uncertain; return overall pass only when every requirement passes and issues is empty.'
].join('\n');

export const COMPOSITION_PROMPT_V3_DECODING_INSTRUCTIONS = [
  'Prompt v3 score decoding: when composition.eventTable is present, it is an exact_event_table_v1 table. Decode each group by pairing its columns with each row after the leading zero-based global event index; each group supplies the event kind. For columns listed in dictionaries, integer cells index the original strings. For rationalColumns, [numerator, denominator] cells become {n, d}. A null cell means that event property was absent. Restore the complete score event array in global-index order. When composition.events is present instead, it is already the complete event array in global order.',
  'An embedded approvedPlan.composition.events reference with decode score_event_records_v2 contains records in the original embedded Plan event order. Resolve {ref: i} to a copy of decoded full-score event i from composition.eventTable or composition.events; resolve {inline: event} to that exact older embedded Plan event. Preserve order and duplicates; the records may be a subset of the full score. This reconstructed Plan score is historical context only. Assess and cite events from the separately supplied complete composition, and derive requirements from its reviewed musicalPlan. The approvedPlanEncoding hashes are server content pins; do not recompute them.'
].join('\n');

export const COMPOSITION_PROMPT_V4_WRITTEN_DIRECTION_INSTRUCTIONS = [
  'Prompt v4 authored-direction review: inspect the matching composition.parts[].role in the supplied saved score. That field is evidence of the part’s authored written performance or timbre direction. For a part-role requirement, assess whether its text is present and consistent with the Plan; do not treat it as evidence that a particular note, pitch, rhythm, harmony, motif, transition, timing, or other structural score content exists or is correct. Event IDs remain mandatory for any claim that actual written pitches, rhythms, harmony, motifs, transitions, timing, or other structural score content is present and correct. Part-role text does not prove an audible performance, timbre, mix, or recording.',
  'Before making a claim about simultaneity, overlap, duration, or a boundary, compare each cited event’s exact rational startBeat and durationBeats and compute its end as startBeat plus durationBeats. Do not infer an event interval or overlap from event row order, neighboring rows, or the next event onset.'
].join('\n');

export const COMPOSITION_PROMPT_V5_AUTHORED_DIRECTION_LEDGER_INSTRUCTIONS = [
  'Prompt v5 authored-direction facts: input.authoredPartDirectionFacts is a deterministic ledger keyed by each part-role requirementId. Each row gives the exact Plan path and saved-score role path or candidate paths, matching part ID count/indexes, whether the unique score part has its role field, its field type, exact text and value hash, plus the exact reviewed Plan text/hash and exactTextMatch result. Use these facts to assess only whether the authored direction is present in the saved score and matches the reviewed Plan. Do not report a role field as absent when the ledger reports it present; when there is no unique matching score part, the field is absent, its value is not text, or exactTextMatch is false, mark that part-role requirement fail or uncertain with the concrete ledger reason.',
  'This ledger proves only the stored written performance/timbre direction. It does not prove that any notes, pitches, rhythm, harmony, motif, transition, or timing are present or correct, and it does not prove audible tone, performance, mix, or recording. Continue to inspect actual score events and cite their real event IDs for every structural musical claim.'
].join('\n');

const COMPOSITION_PROMPT_V6_EVENT_FACTS_INSTRUCTIONS = [
  'Prompt v6 factual re-review: independently assess this unchanged saved score using input.exactEventFacts, a deterministic ledger derived from the same complete composition. Its composition and event-array hashes pin the current score. This ledger supplies facts, not musical verdicts; do not assume the previous assessment or the requested re-review is correct, and do not force a pass.',
  'Every event fact states the actual kind, isRest, part, voice, occurrence, exact global startBeat, durationBeats and endBeat. Intervals are half-open [startBeat,endBeat): one event ending exactly when the next begins is contiguous, not overlapping. previousInVoice compares exact rational intervals within the same voice; a shared pitch in different voices or parts is not a same-voice timing overlap.',
  'Event IDs, hit-like substrings in IDs, voice names and instrument names are opaque labels, not event-type evidence. kind rest and isRest true mean written silence and no sounding attack, even if the ID contains a percussion or note name. Pitch, hit and velocity facts are supplied only when present on the actual event. Check kind and exact interval before claiming an attack, rest, overlap, cutoff or gap. Do not infer durations from neighboring rows or label names.',
  'The separately supplied composition and exactEventFacts describe the current score being reviewed. Any older events embedded in approvedPlan, including inline records with the same event ID, are historical context only and cannot override the current event kind, pitches or intervals. Derive obligations from the reviewed musicalPlan and assess all requirements against the current score. Preserve uncertainty where musical compliance is not established; these facts do not prove audible tone or an approved musical verdict.'
].join('\n');

/** Exact current-score facts only; this does not judge or change musical compliance. */
function deriveExactEventFacts(composition){
  const previousById=new Map(),voices=new Map();
  for(const event of composition.events){
    const key=stableJson([event.occurrenceId,event.voiceId]);
    const lane=voices.get(key)??[];lane.push(event);voices.set(key,lane);
  }
  for(const lane of voices.values()){
    lane.sort((left,right)=>compareBeat(left.startBeat,right.startBeat)||(left.id<right.id?-1:left.id>right.id?1:0));
    for(let index=1;index<lane.length;index++){
      const previous=lane[index-1],endBeat=beatEnd(previous),comparison=compareBeat(lane[index].startBeat,endBeat);
      if(!endBeat||comparison===null)invalid('composition_conformance_composition_invalid','Exact event intervals cannot be represented safely.');
      previousById.set(lane[index].id,{eventId:previous.id,endBeat,relation:comparison===0?'contiguous':comparison<0?'overlap':'gap'});
    }
  }
  const events=composition.events.map((event,index)=>{
    const endBeat=beatEnd(event);
    if(!endBeat)invalid('composition_conformance_composition_invalid','An exact event end cannot be represented safely.');
    return{index,eventId:event.id,kind:event.kind,isRest:event.kind==='rest',partId:event.partId,voiceId:event.voiceId,
      occurrenceId:event.occurrenceId,startBeat:structuredClone(event.startBeat),durationBeats:structuredClone(event.durationBeats),endBeat,
      ...Object.fromEntries(['midi','pitchesMidi','hitName','hitMidi','velocity','tieGroupId'].filter(key=>Object.hasOwn(event,key)).map(key=>[key,structuredClone(event[key])])),
      previousInVoice:previousById.get(event.id)??null};
  });
  return{schemaVersion:1,compositionSha256:hash(composition),eventsSha256:hash(composition.events),timeBase:'global_beats',intervalConvention:'half_open',events};
}

export const SEMANTIC_PROMPT_V3_DECODING_INSTRUCTIONS = [
  'Prompt v3 score decoding: in a semantic-repair request the complete score is wholeScore. When wholeScore.eventTable is present, it is an exact_event_table_v1 table. Decode each group by pairing its columns with each row after the leading zero-based global event index; each group supplies the event kind. For columns listed in dictionaries, integer cells index the original strings. For rationalColumns, [numerator, denominator] cells become {n, d}. A null cell means that event property was absent. Restore the complete score event array in global-index order. When wholeScore.events is present instead, it is already the complete event array in global order.',
  'An embedded approvedPlan.composition.events reference with decode score_event_records_v2 contains records in the original embedded Plan event order. Resolve {ref: i} to a copy of decoded full-score event i from wholeScore.eventTable or wholeScore.events; resolve {inline: event} to that exact older embedded Plan event. Preserve order and duplicates; the records may be a subset of the full score. This reconstructed Plan score is historical context only. Assess and cite events from wholeScore, and derive requirements from its reviewed musicalPlan. The approvedPlanEncoding hashes are server content pins; do not recompute them.'
].join('\n');

function providerRequestPayload(request) {
  return {
    model: DEPLOYMENT,
    instructions: `${request.instructions}\nReturn one JSON object only.`,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Return JSON for this musical task.\n${stableJson(request.input)}` }] }],
    reasoning: { effort: 'max' },
    max_output_tokens: OUTPUT_TOKENS,
    store: false,
    stream: true,
    text: { format: { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true } }
  };
}

/** Build a content-pinned, structured review request. This helper never calls a provider. */
export function buildCompositionPlanConformanceRequest({ planDocument, composition, promptEncodingVersion = 1 } = {}) {
  if(![1,2,3,4,5,6].includes(promptEncodingVersion))invalid('composition_conformance_stale','The Plan-to-score prompt encoding version is unsupported.',409);
  const { planSha256, compositionSha256 } = assertCurrentInputs(planDocument, composition);
  const requirements = deriveCompositionPlanConformanceRequirements({ planDocument });
  const { score, eventEncoding } = buildScoreRepresentation(composition);
  const encoded=promptEncodingVersion>=2?encodeApprovedPlanPrompt({planDocument,score,eventEncoding,encodingVersion:promptEncodingVersion>=3?2:1}):null;
  const instructions=promptEncodingVersion>=5
    ?`${reviewInstructions}\n${COMPOSITION_PROMPT_V3_DECODING_INSTRUCTIONS}\n${COMPOSITION_PROMPT_V4_WRITTEN_DIRECTION_INSTRUCTIONS}\n${COMPOSITION_PROMPT_V5_AUTHORED_DIRECTION_LEDGER_INSTRUCTIONS}${promptEncodingVersion===6?`\n${COMPOSITION_PROMPT_V6_EVENT_FACTS_INSTRUCTIONS}`:''}`
    :promptEncodingVersion>=3
      ?`${reviewInstructions}\n${COMPOSITION_PROMPT_V3_DECODING_INSTRUCTIONS}${promptEncodingVersion===4?`\n${COMPOSITION_PROMPT_V4_WRITTEN_DIRECTION_INSTRUCTIONS}`:''}`
      :reviewInstructions;
  const authoredPartDirectionFacts=promptEncodingVersion>=5
    ?deriveCompositionAuthoredPartDirectionFacts({planDocument,composition})
    :null;
  const exactEventFacts=promptEncodingVersion===6?deriveExactEventFacts(composition):null;
  const request = {
    contractVersion: COMPOSITION_PLAN_CONFORMANCE_CONTRACT_VERSION,
    planSha256,
    compositionSha256,
    requirements,
    instructions: instructions+(encoded?'\nThe approvedPlanEncoding references in approvedPlan resolve to the complete composition and eventEncoding supplied here. Decode each referenced value according to its retained property, index order and hash; these references preserve existing music and do not replace or remove any approved Plan decision.':''),
    schema: assessmentSchema(requirements),
    input: {
      contractVersion: COMPOSITION_PLAN_CONFORMANCE_CONTRACT_VERSION,
      approvedPlan: encoded?encoded.approvedPlan:structuredClone(planDocument),
      ...(encoded?{promptEncodingVersion,approvedPlanEncoding:encoded.approvedPlanEncoding}:{}),
      planSha256,
      compositionSha256,
      composition: score,
      eventEncoding,
      ...(authoredPartDirectionFacts?{
        authoredPartDirectionFacts,
        authoredPartDirectionFactsSha256:hash(authoredPartDirectionFacts)
      }:{}),
      ...(exactEventFacts?{
        reviewPurpose:'factual_reassessment_of_unchanged_score',
        exactEventFacts,
        exactEventFactsSha256:hash(exactEventFacts)
      }:{})
    },
    stream: true,
    ...(encoded?{promptEncodingVersion,authoritativePlanDocument:structuredClone(planDocument)}:{})
  };
  request.providerRequestSha256 = hash(providerRequestPayload(request));
  return request;
}

function assertRequestBindsCurrent({ request, planDocument, composition }) {
  const current = buildCompositionPlanConformanceRequest({ planDocument, composition, promptEncodingVersion:request?.promptEncodingVersion??1 });
  if (!request || request.contractVersion !== COMPOSITION_PLAN_CONFORMANCE_CONTRACT_VERSION
    || stableJson(request) !== stableJson(current)) {
    invalid('composition_conformance_stale', 'The conformance request no longer matches the approved Plan and complete composition.', 409);
  }
  return current;
}

function compareBeat(a, b) {
  if (!a || !b || !Number.isSafeInteger(a.n) || !Number.isSafeInteger(a.d) || a.d < 1
    || !Number.isSafeInteger(b.n) || !Number.isSafeInteger(b.d) || b.d < 1) return null;
  const left = BigInt(a.n) * BigInt(b.d);
  const right = BigInt(b.n) * BigInt(a.d);
  return left < right ? -1 : left > right ? 1 : 0;
}

function equalBeat(a, b) { return compareBeat(a, b) === 0; }
function beatEnd(event) {
  if (!event?.startBeat || !event?.durationBeats) return null;
  const n = BigInt(event.startBeat.n) * BigInt(event.durationBeats.d) + BigInt(event.durationBeats.n) * BigInt(event.startBeat.d);
  const d = BigInt(event.startBeat.d) * BigInt(event.durationBeats.d);
  const gcd = (x, y) => { x = x < 0n ? -x : x; while (y) [x, y] = [y, x % y]; return x || 1n; };
  const divisor = gcd(n, d);
  const numerator = n / divisor, denominator = d / divisor;
  if (numerator < BigInt(Number.MIN_SAFE_INTEGER) || numerator > BigInt(Number.MAX_SAFE_INTEGER) || denominator > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { n: Number(numerator), d: Number(denominator) };
}

function eventsById(composition) {
  return new Map(composition.events.map(event => [event.id, event]));
}

function assertEventScope(requirementValue, events, ids) {
  const allowedOccurrences = new Set(requirementValue.occurrenceIds ?? []);
  for (const id of ids) {
    const event = events.get(id);
    if (!event) invalid('composition_conformance_assessment_invalid', `Assessment cited event ${id} that is not present in the exact composition score.`);
    if (requirementValue.partId && event.partId !== requirementValue.partId) {
      invalid('composition_conformance_assessment_invalid', `Assessment cited event ${id} outside its Plan part requirement.`);
    }
    // A part's role includes its planned tacet sections as well as required entries.
    // The part ID still binds every citation; occurrence-local requirements remain scoped.
    if (requirementValue.kind !== 'part_role' && allowedOccurrences.size && !allowedOccurrences.has(event.occurrenceId)) {
      invalid('composition_conformance_assessment_invalid', `Assessment cited event ${id} outside the occurrence(s) named by its Plan requirement.`);
    }
  }
}

function assertPassHasRequiredScoreEvidence(requirementValue, ids, events, composition) {
  if (!ids.length) invalid('composition_conformance_assessment_invalid', `Passing requirement ${requirementValue.requirementId} must cite written score events.`);
  const cited = ids.map(id => events.get(id));
  switch (requirementValue.kind) {
    case 'part_role':
      if (!cited.some(event => event.partId === requirementValue.partId)) {
        invalid('composition_conformance_assessment_invalid', `Passing role requirement ${requirementValue.requirementId} must cite written events from the declared part.`);
      }
      break;
    case 'occurrence_harmony':
      if (!cited.some(event => requirementValue.occurrenceIds.includes(event.occurrenceId))) {
        invalid('composition_conformance_assessment_invalid', `Passing harmonic requirement ${requirementValue.requirementId} must cite written score events from its occurrence; harmony metadata alone is insufficient.`);
      }
      break;
    case 'occurrence_transition': {
      const from = composition.occurrences.find(item => item.id === requirementValue.fromOccurrenceId);
      const to = composition.occurrences.find(item => item.id === requirementValue.toOccurrenceId);
      const fromEnd = from && beatEnd(from);
      const hasOutgoingBoundary = cited.some(event => event.occurrenceId === requirementValue.fromOccurrenceId && equalBeat(beatEnd(event), fromEnd));
      const hasIncomingBoundary = cited.some(event => event.occurrenceId === requirementValue.toOccurrenceId && equalBeat(event.startBeat, to?.startBeat));
      if (!hasOutgoingBoundary || !hasIncomingBoundary) {
        invalid('composition_conformance_assessment_invalid', `Passing transition requirement ${requirementValue.requirementId} must cite written events meeting at both sides of the occurrence boundary.`);
      }
      break;
    }
    case 'final_tail_intent':
      if (!cited.some(event => event.occurrenceId === requirementValue.occurrenceId)) {
        invalid('composition_conformance_assessment_invalid', `Passing final-tail requirement ${requirementValue.requirementId} must cite written events from the final occurrence.`);
      }
      break;
    case 'motif_realization':
      if (!requirementValue.occurrenceIds.length) {
        invalid('composition_conformance_assessment_invalid', `An unscheduled motif cannot be reported as realized: ${requirementValue.requirementId}.`);
      }
      for (const occurrenceId of requirementValue.occurrenceIds) {
        if (!cited.some(event => event.occurrenceId === occurrenceId)) {
          invalid('composition_conformance_assessment_invalid', `Passing motif requirement ${requirementValue.requirementId} must cite written events in every assigned occurrence.`);
        }
      }
      break;
    case 'ending_realization': {
      const endingIds = new Set(composition.ending.eventIds);
      const hasExactEnd = cited.some(event => endingIds.has(event.id) && equalBeat(beatEnd(event), composition.durationBeats));
      if (!hasExactEnd) invalid('composition_conformance_assessment_invalid', `Passing ending requirement ${requirementValue.requirementId} must cite an ending event that reaches the exact composition boundary.`);
      break;
    }
    default:
      invalid('composition_conformance_assessment_invalid', `Unknown conformance requirement kind ${requirementValue.kind}.`);
  }
}

/** Strictly validate the JSON assessment and its references to written score events. */
export function validateCompositionPlanConformanceAssessment({ request, value, composition } = {}) {
  const planDocument = request?.authoritativePlanDocument??request?.input?.approvedPlan;
  assertRequestBindsCurrent({ request, planDocument, composition });
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'issues,requirementAssessments,status'
    || !['pass', 'review_required'].includes(value.status)
    || !Array.isArray(value.requirementAssessments) || !Array.isArray(value.issues)) {
    invalid('composition_conformance_assessment_invalid', 'The assessment must have exactly status, requirementAssessments, and issues.');
  }
  if (value.requirementAssessments.length !== request.requirements.length) {
    invalid('composition_conformance_assessment_invalid', 'The assessment must contain exactly one item for every approved Plan requirement.');
  }
  if (value.issues.length > 40 || value.issues.some(issue => typeof issue !== 'string' || !issue.trim() || issue.length > 2000)) {
    invalid('composition_conformance_assessment_invalid', 'Assessment issues must be non-empty strings of at most 2000 characters.');
  }
  const expected = new Map(request.requirements.map(item => [item.requirementId, item]));
  const seen = new Set();
  const eventMap = eventsById(composition);
  for (const assessment of value.requirementAssessments) {
    if (!assessment || typeof assessment !== 'object' || Array.isArray(assessment)
      || Object.keys(assessment).sort().join(',') !== 'eventIds,reason,requirementId,status'
      || typeof assessment.requirementId !== 'string' || !expected.has(assessment.requirementId)
      || !['pass', 'fail', 'uncertain'].includes(assessment.status)
      || typeof assessment.reason !== 'string' || !assessment.reason.trim() || assessment.reason.length > 4000
      || !Array.isArray(assessment.eventIds) || assessment.eventIds.length > 100000
      || assessment.eventIds.some(id => typeof id !== 'string' || !id.length || id.length > 192)) {
      invalid('composition_conformance_assessment_invalid', 'A requirement assessment has malformed fields or an unknown requirement ID.');
    }
    if (seen.has(assessment.requirementId)) invalid('composition_conformance_assessment_invalid', `Requirement ${assessment.requirementId} is duplicated.`);
    seen.add(assessment.requirementId);
    if (new Set(assessment.eventIds).size !== assessment.eventIds.length) invalid('composition_conformance_assessment_invalid', `Requirement ${assessment.requirementId} repeats an event ID.`);
    const requirementValue = expected.get(assessment.requirementId);
    assertEventScope(requirementValue, eventMap, assessment.eventIds);
    if (assessment.status === 'pass') assertPassHasRequiredScoreEvidence(requirementValue, assessment.eventIds, eventMap, composition);
  }
  if (seen.size !== expected.size) invalid('composition_conformance_assessment_invalid', 'At least one approved Plan requirement is missing from the assessment.');
  const shouldPass = value.requirementAssessments.every(item => item.status === 'pass') && value.issues.length === 0;
  if ((value.status === 'pass') !== shouldPass) {
    invalid('composition_conformance_assessment_invalid', 'Overall status must pass exactly when every Plan requirement passes and issues is empty.');
  }
  return {
    status: value.status,
    requirementAssessments: value.requirementAssessments.map(item => ({
      requirementId: item.requirementId,
      status: item.status,
      eventIds: [...item.eventIds],
      reason: item.reason
    })),
    issues: [...value.issues]
  };
}

function outputText(evidence) {
  if (!Array.isArray(evidence.output)) return null;
  const chunks = evidence.output.flatMap(item => Array.isArray(item?.content) ? item.content : [])
    .filter(content => content?.type === 'output_text' && typeof content.text === 'string')
    .map(content => content.text);
  return chunks.length ? chunks.join('') : null;
}

function evidenceProvesRequest(evidence, request) {
  if (!evidence || typeof evidence !== 'object' || evidence.httpStatus !== 200 || evidence.status !== 'completed'
    || typeof evidence.responseId !== 'string' || !evidence.responseId.trim()
    || typeof evidence.completedAt !== 'string' || !Number.isFinite(Date.parse(evidence.completedAt))
    || evidence.requestedModel !== 'gpt-6-luna' || evidence.reasoningEffort !== 'max'
    || evidence.deployment !== DEPLOYMENT || evidence.maxOutputTokens !== OUTPUT_TOKENS
    || evidence.responseStream !== true || !SHA256.test(evidence.requestSha256 ?? '')
    || evidence.requestSha256 !== request.providerRequestSha256
    || evidence.input === undefined || stableJson(evidence.input) !== stableJson(request.input)
    || evidence.instructions !== request.instructions
    || !evidence.output?.some(item => item?.type === 'message' && item?.status === 'completed')
    || stableJson(evidence.responseFormat) !== stableJson({ type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true })) return false;
  const directModel = evidence.model !== evidence.deployment
    && /^gpt-6-luna(?:-|$)/.test(String(evidence.model ?? ''))
    && /^gpt-6-luna(?:-|$)/.test(String(evidence.resolvedModel ?? ''));
  const verifiedDeploymentAlias = evidence.model === evidence.deployment
    && evidence.resolvedModel === 'gpt-6-luna'
    && typeof evidence.resolvedModelVersion === 'string' && evidence.resolvedModelVersion.trim().length > 0
    && typeof evidence.deploymentVerifiedAt === 'string' && Number.isFinite(Date.parse(evidence.deploymentVerifiedAt));
  return directModel || verifiedDeploymentAlias;
}

/**
 * Authenticate the raw completed source response and its exact request pins without
 * asserting that the returned assessment is semantically acceptable. Callers that
 * use this for a bounded repair must still run the normal assessment validator on
 * the repaired value before treating it as a conformance result.
 */
export function attestCompositionPlanConformanceSource({ request, planDocument, composition, value, evidence } = {}) {
  const current = assertRequestBindsCurrent({ request, planDocument, composition });
  if (!evidenceProvesRequest(evidence, current)) {
    invalid('composition_conformance_evidence_invalid', 'Provider evidence does not prove a completed GPT-6 Luna Max response for this exact Plan-to-score request.');
  }
  const raw = outputText(evidence);
  if (raw === null) invalid('composition_conformance_evidence_invalid', 'Completed provider evidence has no retained output_text payload.');
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { invalid('composition_conformance_evidence_invalid', 'Retained provider output_text is not valid JSON.'); }
  if (stableJson(parsed) !== stableJson(value)) {
    invalid('composition_conformance_evidence_invalid', 'Parsed assessment does not match the exact retained provider output_text.');
  }
  return {
    planSha256: current.planSha256,
    compositionSha256: current.compositionSha256,
    requestSha256: current.providerRequestSha256,
    evidenceSha256: hash(evidence),
    outputTextSha256: sha256Hex(raw),
    assessmentSha256: hash(parsed),
    responseId: evidence.responseId
  };
}

/** Validate assessment, exact current content pins, and completed GPT-6 Luna Max evidence. */
export function validateCompositionPlanConformanceResponse({ request, planDocument, composition, value, evidence } = {}) {
  const current = assertRequestBindsCurrent({ request, planDocument, composition });
  const assessment = validateCompositionPlanConformanceAssessment({ request: current, value, composition });
  if (!evidenceProvesRequest(evidence, current)) {
    invalid('composition_conformance_evidence_invalid', 'Provider evidence does not prove a completed GPT-6 Luna Max response for this exact Plan-to-score request.');
  }
  const raw = outputText(evidence);
  if (raw === null) invalid('composition_conformance_evidence_invalid', 'Completed provider evidence has no retained output_text payload.');
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { invalid('composition_conformance_evidence_invalid', 'Retained provider output_text is not valid JSON.'); }
  if (stableJson(parsed) !== stableJson(value)) {
    invalid('composition_conformance_evidence_invalid', 'Parsed assessment does not match the exact retained provider output_text.');
  }
  const failedOccurrenceIds = new Set();
  const requirementsById = new Map(current.requirements.map(item => [item.requirementId, item]));
  for (const item of assessment.requirementAssessments) {
    if (item.status === 'pass') continue;
    for (const occurrenceId of requirementsById.get(item.requirementId)?.occurrenceIds ?? []) failedOccurrenceIds.add(occurrenceId);
  }
  const planOrder = planOf(planDocument).occurrences.map(item => item.id);
  const orderedFailures = planOrder.filter(id => failedOccurrenceIds.has(id));
  const envelope = {
    contractVersion: COMPOSITION_PLAN_CONFORMANCE_CONTRACT_VERSION,
    ...(current.promptEncodingVersion>=2?{promptEncodingVersion:current.promptEncodingVersion}:{}),
    status: assessment.status,
    planSha256: current.planSha256,
    compositionSha256: current.compositionSha256,
    evidenceSha256: hash(evidence),
    requirements: current.requirements,
    assessment,
    failedOccurrenceIds: orderedFailures
  };
  return envelope;
}
