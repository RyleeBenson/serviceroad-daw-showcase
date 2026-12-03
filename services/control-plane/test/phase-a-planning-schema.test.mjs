import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchPhaseARoute } from '../src/phase-a-api.mjs';
import { musicalPlanResponseSchema } from '../src/musical-plan-response-schema.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';

const songId = 'e7e94142-1c1c-497e-96b5-103afc1c440d';
const revisionId = 'fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5';
const beat = n => ({ n, d: 1 });

function validPlan() {
  return {
    schemaVersion: 1,
    brief: 'A complete percussion composition',
    style: 'Open experimental pulse',
    durationSeconds: 8,
    parts: [{ id: 'drums', name: 'Hand drums', role: 'Interlocking pulse', kind: 'percussion', required: true }],
    occurrences: [
      { id: 'opening', name: 'Opening', startBeat: beat(0), durationBeats: beat(8), requiredPartIds: ['drums'], harmonicIntent: 'Unpitched dialogue', recurringIdeaIds: [], transitionIntent: 'Carry the pulse.' },
      { id: 'ending', name: 'Ending', startBeat: beat(8), durationBeats: beat(8), requiredPartIds: ['drums'], harmonicIntent: 'Unpitched dialogue', recurringIdeaIds: [], transitionIntent: '' }
    ],
    tempoMap: [{ atBeat: beat(0), bpm: 120 }],
    meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
    motifs: [],
    vocalTreatment: 'Instrumental',
    lyrics: [],
    referenceUses: [],
    protectedMaterial: [],
    ending: { occurrenceId: 'ending', intent: 'End together.' },
    openChoices: []
  };
}

test('planning API passes the strict complete Plan schema and refuses unrequested lyrics without saving a reference or revision', async () => {
  const sourcePlan = validPlan();
  const document = { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '', musicalPlan: sourcePlan };
  const calls = { provider: [], savedReferences: [], appends: [], notices: [], begin: [] };
  const providerResponse = { musicalPlan: structuredClone(sourcePlan), draftLyrics: 'These lyrics were never requested.' };
  const options = {
    planningEvidenceStore: { append: async () => {}, recover: async () => null },
    song: async () => ({ id: songId }),
    plan: async () => ({ currentRevision: { id: revisionId, document } }),
    repo: {
      listMusicReferences: async () => [],
      saveMusicReference: async input => { calls.savedReferences.push(input); return { id: 'unexpected-reference', ...input.snapshot }; }
    },
    beginPlan: async input => { calls.begin.push(input); return { thread: { id: 'planning-thread' }, message: { id: 'planning-request' } }; },
    invoke: async request => { calls.provider.push(request); return { value: providerResponse, evidence: { status: 'completed', model: 'gpt-6-luna' } }; },
    notice: async input => { calls.notices.push(input); },
    append: async input => { calls.appends.push(input); return { currentRevision: { id: 'new-revision', document: input.document } }; }
  };

  await assert.rejects(dispatchPhaseARoute({
    method: 'POST',
    pathname: `/v1/songs/${songId}/musical-plan`,
    body: { baseRevisionId: revisionId, brief: 'A complete percussion composition', style: 'Open experimental pulse', writeOriginalLyrics: false }
  }, options), error => error.code === 'unrequested_lyrics');

  const request = calls.provider[0];
  assert.ok(request, 'The API should request a plan before validating the response.');
  assert.deepEqual(request.schema, musicalPlanResponseSchema());
  assert.deepEqual(request.schema.properties.musicalPlan.properties.occurrences.items.required,
    ['id', 'name', 'startBeat', 'durationBeats', 'requiredPartIds', 'harmonicIntent', 'recurringIdeaIds', 'transitionIntent', 'sectionDefinitionId', 'sectionOverrides']);
  assert.equal(request.schema.properties.musicalPlan.properties.lyrics.items.properties.origin.enum.includes('supplied'), true);
  assert.equal(request.schema.properties.musicalPlan.properties.lyrics.items.properties.origin.enum.includes('requested_draft'), true);
  assert.deepEqual(request.schema.properties.draftLyrics.type, ['string', 'null']);
  assert.equal(request.input.writeOriginalLyrics, false);
  assert.equal(calls.begin[0].planningInput.writeOriginalLyrics, false);
  assert.equal(calls.begin[0].planningInput.referenceSetSha256, referenceSetHash([]));
  assert.equal(calls.savedReferences.length, 0);
  assert.equal(calls.appends.length, 0);
  assert.equal(calls.notices.some(notice => notice.context.planningStatus === 'failed'), true);
  assert.equal(calls.notices.find(notice => notice.context.planningStatus === 'candidate_received').context.plannerResponse.draftLyrics,
    providerResponse.draftLyrics);
  assert.equal(sourcePlan.lyrics.length, 0);
});
