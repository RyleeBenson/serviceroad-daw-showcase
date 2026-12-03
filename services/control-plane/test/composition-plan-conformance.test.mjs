import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompositionPlanConformanceRequest,
  deriveCompositionPlanConformanceRequirements,
  validateCompositionPlanConformanceAssessment,
  validateCompositionPlanConformanceResponse
} from '../src/composition-plan-conformance.mjs';
import { assembleCompositionV3 } from '../src/composition-v3.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = (n, d = 1) => ({ n, d });
const planDocument = {
  schemaVersion: 2,
  title: 'Stone Orchard',
  musicalPlan: {
    style: 'sludge groove metal',
    brief: 'A complete original doom-metal song with a resolved instrumental ending.',
    durationSeconds: 162.857143,
    parts: [
      { id: 'low_tuned_guitar', name: 'Low tuned guitar', role: 'Riff-led low guitar with a deliberate final cadence.', kind: 'pitched', required: true },
      { id: 'drums', name: 'Drums', role: 'Measured kit pulse with one coordinated final crash.', kind: 'percussion', required: true }
    ],
    occurrences: [{
      id: 'resolved_coda', name: 'Resolved coda', startBeat: beat(0), durationBeats: beat(152),
      requiredPartIds: ['low_tuned_guitar', 'drums'],
      harmonicIntent: 'Keep the F5 bed, place the final crash at beat 144 and a guitar A-flat voicing at beat 145.5, then resolve to F minor at beat 150 and hold through beat 152.',
      recurringIdeaIds: ['closing_figure'], transitionIntent: 'Let the final chord and restrained cymbal ring through beat 152, then cut together.'
    }],
    tempoMap: [{ atBeat: beat(0), bpm: 56 }],
    meterMap: [{ atBeat: beat(0), numerator: 6, denominator: 8 }],
    motifs: [{ id: 'closing_figure', description: 'The closing figure places an A-flat guitar voicing at beat 145.5 before the F-minor chord at beat 150.' }],
    lyrics: [],
    ending: { occurrenceId: 'resolved_coda', intent: 'Resolve to F minor at beat 150, hold through beat 152, and cut together.' },
    openChoices: []
  }
};

function makeComposition({ corrected = false } = {}) {
  const planSha256 = sha256Hex(stableJson(planDocument));
  const guitarEvents = [
    { id: 'resolved_coda:entry', partId: 'low_tuned_guitar', voiceId: 'resolved_coda:voice:guitar', startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 41, motifId: 'closing_figure' }
  ];
  if (corrected) {
    guitarEvents.push(
      { id: 'resolved_coda:guitar-rest-before-ab', partId: 'low_tuned_guitar', voiceId: 'resolved_coda:voice:guitar', startBeat: beat(1), durationBeats: beat(289, 2), kind: 'rest' },
      { id: 'resolved_coda:ab-voicing', partId: 'low_tuned_guitar', voiceId: 'resolved_coda:voice:guitar', startBeat: beat(291, 2), durationBeats: beat(2), kind: 'chord', pitchesMidi: [56, 63, 68], motifId: 'closing_figure' },
      { id: 'resolved_coda:guitar-rest-before-fm', partId: 'low_tuned_guitar', voiceId: 'resolved_coda:voice:guitar', startBeat: beat(295, 2), durationBeats: beat(5, 2), kind: 'rest' }
    );
  } else {
    guitarEvents.push({ id: 'resolved_coda:guitar-long-rest', partId: 'low_tuned_guitar', voiceId: 'resolved_coda:voice:guitar', startBeat: beat(1), durationBeats: beat(149), kind: 'rest' });
  }
  guitarEvents.push({ id: 'resolved_coda:fm-final', partId: 'low_tuned_guitar', voiceId: 'resolved_coda:voice:guitar', startBeat: beat(150), durationBeats: beat(2), kind: 'chord', pitchesMidi: [53, 56, 60] });

  const drumEvents = [
    { id: 'resolved_coda:drum-entry', partId: 'drums', voiceId: 'resolved_coda:voice:drums', startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'low_tom' }
  ];
  if (corrected) {
    drumEvents.push(
      { id: 'resolved_coda:drum-rest-before-crash', partId: 'drums', voiceId: 'resolved_coda:voice:drums', startBeat: beat(1), durationBeats: beat(143), kind: 'rest' },
      { id: 'resolved_coda:crash-at-144', partId: 'drums', voiceId: 'resolved_coda:voice:drums', startBeat: beat(144), durationBeats: beat(1), kind: 'percussion', hitName: 'crash_cymbal' },
      { id: 'resolved_coda:drum-rest-before-tail', partId: 'drums', voiceId: 'resolved_coda:voice:drums', startBeat: beat(145), durationBeats: beat(5), kind: 'rest' },
      { id: 'resolved_coda:cymbal-tail', partId: 'drums', voiceId: 'resolved_coda:voice:drums', startBeat: beat(150), durationBeats: beat(2), kind: 'percussion', hitName: 'restrained_cymbal' }
    );
  } else {
    drumEvents.push(
      { id: 'resolved_coda:drum-rest-before-crash', partId: 'drums', voiceId: 'resolved_coda:voice:drums', startBeat: beat(1), durationBeats: beat(140), kind: 'rest' },
      { id: 'resolved_coda:crash-at-141', partId: 'drums', voiceId: 'resolved_coda:voice:drums', startBeat: beat(141), durationBeats: beat(1), kind: 'percussion', hitName: 'crash_cymbal' },
      { id: 'resolved_coda:drum-rest-tail', partId: 'drums', voiceId: 'resolved_coda:voice:drums', startBeat: beat(142), durationBeats: beat(10), kind: 'rest' }
    );
  }
  const events = [...guitarEvents, ...drumEvents];
  const motifs = [{ motifId: 'closing_figure', startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['resolved_coda:entry'] }];
  if (corrected) motifs.push({ motifId: 'closing_figure', startBeat: beat(291, 2), durationBeats: beat(2), relation: 'return', eventIds: ['resolved_coda:ab-voicing'] });
  const unit = {
    schemaVersion: 1, runId: 'metal-coda-run', planRevisionId: 'metal-coda-plan-revision', planSha256,
    occurrenceId: 'resolved_coda',
    voices: [
      { id: 'resolved_coda:voice:guitar', partId: 'low_tuned_guitar', name: 'Low guitar', kind: 'pitched' },
      { id: 'resolved_coda:voice:drums', partId: 'drums', name: 'Drums', kind: 'percussion' }
    ],
    events,
    harmony: [{ id: 'resolved_coda:harmony-summary', startBeat: beat(0), durationBeats: beat(152), symbol: 'F5 / Ab / Fm', role: 'approved progression summary', bassMidi: 29, voicingMidi: [41, 48, 53] }],
    motifs,
    grooveMap: [],
    ending: { intent: planDocument.musicalPlan.ending.intent, eventIds: ['resolved_coda:fm-final'] }
  };
  return assembleCompositionV3({ planDocument, planRevisionId: 'metal-coda-plan-revision', planSha256, runId: 'metal-coda-run', planReviewId: 'metal-coda-review', units: [unit] });
}

const hash = value => sha256Hex(stableJson(value));

function assessmentFor(request, composition, { corrected = false } = {}) {
  const requirementAssessments = request.requirements.map(item => {
    switch (item.kind) {
      case 'part_role':
        return {
          requirementId: item.requirementId, status: 'pass', reason: `Written ${item.partName} events occupy the authored role.`,
          eventIds: item.partId === 'drums'
            ? ['resolved_coda:drum-entry', corrected ? 'resolved_coda:crash-at-144' : 'resolved_coda:crash-at-141']
            : ['resolved_coda:entry', 'resolved_coda:fm-final', ...(corrected ? ['resolved_coda:ab-voicing'] : [])]
        };
      case 'occurrence_harmony':
        return {
          requirementId: item.requirementId, status: corrected ? 'pass' : 'fail',
          reason: corrected
            ? 'The written crash, A-flat voicing, and final F-minor pitches occur at the requested beats.'
            : 'The drum crash occurs at beat 141 rather than beat 144, and no A-flat voicing is written at beat 145.5. The chord summary label does not supply those missing notes.',
          eventIds: corrected
            ? ['resolved_coda:crash-at-144', 'resolved_coda:ab-voicing', 'resolved_coda:fm-final']
            : ['resolved_coda:crash-at-141', 'resolved_coda:fm-final']
        };
      case 'motif_realization':
        return {
          requirementId: item.requirementId, status: corrected ? 'pass' : 'fail',
          reason: corrected ? 'The authored A-flat return leads into the final F-minor event.' : 'The closing figure has no written A-flat return at beat 145.5.',
          eventIds: corrected ? ['resolved_coda:entry', 'resolved_coda:ab-voicing'] : ['resolved_coda:entry']
        };
      case 'final_tail_intent':
        return {
          requirementId: item.requirementId, status: corrected ? 'pass' : 'fail',
          reason: corrected ? 'The restrained cymbal and F-minor chord sustain to the exact shared cutoff.' : 'The score has no restrained cymbal tail with the final chord.',
          eventIds: corrected ? ['resolved_coda:cymbal-tail', 'resolved_coda:fm-final'] : ['resolved_coda:crash-at-141', 'resolved_coda:fm-final']
        };
      case 'ending_realization':
        return {
          requirementId: item.requirementId, status: 'pass', reason: 'The F-minor chord reaches the exact final boundary at beat 152.',
          eventIds: ['resolved_coda:fm-final']
        };
      default:
        throw new Error(`Unexpected fixture requirement kind ${item.kind}`);
    }
  });
  return {
    status: corrected ? 'pass' : 'review_required',
    requirementAssessments,
    issues: []
  };
}

function providerEvidence(request, value, overrides = {}) {
  return {
    correlationId: 'conformance-provider-response',
    requestSha256: request.providerRequestSha256,
    requestedModel: 'gpt-6-luna',
    deployment: 'serviceroad-coproducer-luna',
    reasoningEffort: 'max',
    responseStream: true,
    responseFormat: { type: 'json_schema', name: 'phase_a_music', schema: request.schema, strict: true },
    maxOutputTokens: 128000,
    startedAt: '2026-09-29T12:00:00.000Z',
    dispatchedAt: '2026-09-29T12:00:01.000Z',
    completedAt: '2026-09-29T12:00:02.000Z',
    responseId: 'resp_metal_coda_conformance',
    httpStatus: 200,
    model: 'serviceroad-coproducer-luna',
    resolvedModel: 'gpt-6-luna',
    resolvedModelVersion: '2026-09-22',
    deploymentVerifiedAt: '2026-09-29T12:00:02.000Z',
    status: 'completed',
    input: request.input,
    instructions: request.instructions,
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
    ...overrides
  };
}

test('requirements use stable Plan paths and the request binds the exact complete Plan and score', () => {
  const composition = makeComposition();
  const requirements = deriveCompositionPlanConformanceRequirements({ planDocument });
  assert.deepEqual(requirements.map(item => item.requirementId), [
    '/musicalPlan/parts/0/role', '/musicalPlan/parts/1/role',
    '/musicalPlan/occurrences/0/harmonicIntent', '/musicalPlan/occurrences/0/transitionIntent',
    '/musicalPlan/motifs/0/description', '/musicalPlan/ending/intent'
  ]);
  const request = buildCompositionPlanConformanceRequest({ planDocument, composition });
  assert.equal(request.contractVersion, 1);
  assert.equal(request.planSha256, hash(planDocument));
  assert.equal(request.compositionSha256, hash(composition));
  assert.deepEqual(request.input.approvedPlan, planDocument);
  assert.match(request.instructions, /harmony labels or metadata alone are not sufficient evidence/i);
  assert.equal(request.schema.properties.requirementAssessments.minItems, requirements.length);
  assert.equal(request.schema.properties.requirementAssessments.maxItems, requirements.length);
  if (request.input.composition.eventTable) {
    assert.equal(request.input.eventEncoding.eventsSha256, hash(composition.events));
  } else {
    assert.deepEqual(request.input.composition.events, composition.events);
  }
});

test('Metal coda with broad genre fit still requires review when the crash and Ab voicing miss the approved beats', () => {
  const composition = makeComposition();
  const broadGenreReview = { status: 'pass', note: 'The sludge-metal palette and overall groove fit the requested style.' };
  assert.equal(broadGenreReview.status, 'pass');
  const request = buildCompositionPlanConformanceRequest({ planDocument, composition });
  const value = assessmentFor(request, composition);
  const envelope = validateCompositionPlanConformanceResponse({
    request, planDocument, composition, value,
    evidence: providerEvidence(request, value)
  });
  assert.equal(envelope.status, 'review_required');
  assert.deepEqual(envelope.failedOccurrenceIds, ['resolved_coda']);
  const harmony = envelope.assessment.requirementAssessments.find(item => item.requirementId.endsWith('/harmonicIntent'));
  assert.equal(harmony.status, 'fail');
  assert.match(harmony.reason, /beat 141 rather than beat 144/);
  assert.equal(harmony.eventIds.includes('resolved_coda:ab-voicing'), false);
});

test('the corrected written crash, Ab voicing, motif return, and F-minor ending can pass with exact event citations', () => {
  const composition = makeComposition({ corrected: true });
  const request = buildCompositionPlanConformanceRequest({ planDocument, composition });
  const value = assessmentFor(request, composition, { corrected: true });
  const envelope = validateCompositionPlanConformanceResponse({
    request, planDocument, composition, value,
    evidence: providerEvidence(request, value)
  });
  assert.equal(envelope.status, 'pass');
  assert.deepEqual(envelope.failedOccurrenceIds, []);
  assert.ok(envelope.evidenceSha256.match(/^[a-f0-9]{64}$/));
  assert.equal(envelope.compositionSha256, hash(composition));
});

test('assessment rejects missing, duplicate, unscoped, and score-unsupported passing requirements', () => {
  const composition = makeComposition({ corrected: true });
  const request = buildCompositionPlanConformanceRequest({ planDocument, composition });
  const complete = assessmentFor(request, composition, { corrected: true });
  const missing = structuredClone(complete);
  missing.requirementAssessments.pop();
  assert.throws(() => validateCompositionPlanConformanceAssessment({ request, value: missing, composition }), /exactly one item/);
  const duplicate = structuredClone(complete);
  duplicate.requirementAssessments[1] = structuredClone(duplicate.requirementAssessments[0]);
  assert.throws(() => validateCompositionPlanConformanceAssessment({ request, value: duplicate, composition }), /duplicated/);
  const unknownEvent = structuredClone(complete);
  unknownEvent.requirementAssessments[0].eventIds = ['fictional:event'];
  assert.throws(() => validateCompositionPlanConformanceAssessment({ request, value: unknownEvent, composition }), /not present in the exact composition/);
  const wrongPart = structuredClone(complete);
  wrongPart.requirementAssessments[0].eventIds = ['resolved_coda:crash-at-144'];
  assert.throws(() => validateCompositionPlanConformanceAssessment({ request, value: wrongPart, composition }), /outside its Plan part requirement/);
  const metadataOnly = structuredClone(complete);
  const harmony = metadataOnly.requirementAssessments.find(item => item.requirementId.endsWith('/harmonicIntent'));
  harmony.eventIds = ['resolved_coda:harmony-summary'];
  assert.throws(() => validateCompositionPlanConformanceAssessment({ request, value: metadataOnly, composition }), /not present in the exact composition/);
  const falseOverall = structuredClone(complete);
  falseOverall.requirementAssessments[0].status = 'uncertain';
  assert.throws(() => validateCompositionPlanConformanceAssessment({ request, value: falseOverall, composition }), /Overall status must pass exactly/);
});

test('stale Plan or score and mismatched provider output cannot produce a conformance receipt', () => {
  const composition = makeComposition();
  const request = buildCompositionPlanConformanceRequest({ planDocument, composition });
  const value = assessmentFor(request, composition);
  const evidence = providerEvidence(request, value);
  const changedPlan = structuredClone(planDocument);
  changedPlan.musicalPlan.occurrences[0].harmonicIntent += ' Add an extra cymbal fill.';
  assert.throws(() => validateCompositionPlanConformanceResponse({ request, planDocument: changedPlan, composition, value, evidence }), /does not exactly match/);
  const changedComposition = makeComposition({ corrected: true });
  assert.throws(() => validateCompositionPlanConformanceResponse({ request, planDocument, composition: changedComposition, value, evidence }), /no longer matches/);
  const mismatchedOutput = providerEvidence(request, value, {
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify({ ...value, status: 'pass' }) }] }]
  });
  assert.throws(() => validateCompositionPlanConformanceResponse({ request, planDocument, composition, value, evidence: mismatchedOutput }), /does not match the exact retained/);
  const wrongRequest = providerEvidence(request, value, { requestSha256: 'a'.repeat(64) });
  assert.throws(() => validateCompositionPlanConformanceResponse({ request, planDocument, composition, value, evidence: wrongRequest }), /does not prove a completed GPT-6 Luna Max/);
  const incompleteProvider = providerEvidence(request, value, { status: 'incomplete' });
  assert.throws(() => validateCompositionPlanConformanceResponse({ request, planDocument, composition, value, evidence: incompleteProvider }), /does not prove a completed GPT-6 Luna Max/);
});

test('the provider schema excludes unsupported uniqueItems while duplicate citations remain server-validated',()=>{
  const request=buildCompositionPlanConformanceRequest({planDocument,composition:makeComposition({corrected:true})});
  assert.equal(JSON.stringify(request.schema).includes('uniqueItems'),false);
});


test('part-role evidence can cite a planned tacet outside required entries without relaxing occurrence-local scope', () => {
  const doc=structuredClone(planDocument),plan=doc.musicalPlan;
  plan.durationSeconds=4;plan.motifs=[];plan.tempoMap=[{atBeat:beat(0),bpm:120}];plan.meterMap=[{atBeat:beat(0),numerator:4,denominator:4}];
  plan.occurrences=['tacet','entry'].map((id,index)=>({id,name:id,startBeat:beat(index*4),durationBeats:beat(4),requiredPartIds:index?['low_tuned_guitar','drums']:['drums'],harmonicIntent:'Intentional rhythm and silence.',recurringIdeaIds:[],transitionIntent:''}));
  plan.ending={occurrenceId:'entry',intent:'Stop together.'};
  const planSha256=hash(doc);
  const units=plan.occurrences.map((o,index)=>({schemaVersion:1,runId:'run',planRevisionId:'revision',planSha256,occurrenceId:o.id,
    voices:plan.parts.map(p=>({id:o.id+':voice:'+p.id,partId:p.id,name:p.name,kind:p.kind})),
    events:plan.parts.map((p,i)=>({id:o.id+':'+(i?'drums':'entry'),partId:p.id,voiceId:o.id+':voice:'+p.id,startBeat:beat(0),durationBeats:beat(4),kind:'rest'})),
    harmony:[],motifs:[],grooveMap:[],...(index?{ending:{intent:'Stop together.',eventIds:['entry:entry','entry:drums']}}:{})}));
  const composition=assembleCompositionV3({planDocument:doc,planRevisionId:'revision',planSha256,runId:'run',planReviewId:'review',units});
  const request=buildCompositionPlanConformanceRequest({planDocument:doc,composition});
  const value={status:'pass',issues:[],requirementAssessments:request.requirements.map(r=>({requirementId:r.requirementId,status:'pass',reason:'The exact written rest is intentional.',eventIds:[r.kind==='part_role'?(r.partId==='drums'?'tacet:drums':'tacet:entry'):r.kind==='ending_realization'?'entry:entry':r.occurrenceId+':entry']}))};
  assert.doesNotThrow(()=>validateCompositionPlanConformanceAssessment({request,value,composition}));
  value.requirementAssessments.find(r=>r.requirementId==='/musicalPlan/occurrences/1/harmonicIntent').eventIds=['tacet:entry'];
  assert.throws(()=>validateCompositionPlanConformanceAssessment({request,value,composition}), /outside the occurrence/);
});
