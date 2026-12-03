import { capability as arrangementRecordingCapability } from '../fixtures/arrangement-recording-protection.mjs';
import {compileCompositionProjection} from '../../../../services/control-plane/src/composition-projection.mjs';
import {assignPartPerformer} from '../../../../services/control-plane/src/performer-assignment.mjs';
import {publicPerformanceCatalog} from '../../../../services/control-plane/src/performance-catalog.mjs';
import {compileRationalCompositionEdit,validateStoredRationalEdit} from '../../../../services/control-plane/src/rational-composition-proposal.mjs';
import {compileRationalAlternatives,chooseRationalAlternative} from '../../../../services/control-plane/src/rational-composition-alternatives.mjs';
import {assertCompositionConstraints} from '../../../../services/control-plane/src/composition-constraints.mjs';
// REAL CHROMIUM, OFFLINE MOCK API. This is not Azure/GPU or live product acceptance.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { rationalFixture } from '../../../../services/control-plane/test/fixtures/rational-commit-fixture.mjs';
import { assembleCompositionV3 } from '../../../../services/control-plane/src/composition-v3.mjs';
import { validateSongPlanDocument } from '../../../../services/control-plane/src/song-plan.mjs';
import { assertArrangementRevisionLocks } from '../../../../services/control-plane/src/arrangement.mjs';
import { validateCompositionSourceLocks } from '../../../../services/control-plane/src/composition-source-locks.mjs';
import { createSongProtection, songProtectionCapabilities } from '../../../../services/control-plane/src/song-protections.mjs';
import { sha256Hex, stableJson } from '../../../../services/control-plane/src/domain.mjs';
const require = createRequire(import.meta.url);
const serveOnly = process.env.SERVICE_ROAD_BROWSER_SERVE_ONLY === '1';
const validateOnly = process.env.SERVICE_ROAD_BROWSER_VALIDATE_ONLY === '1';
let performerCatalogConfigured=serveOnly;
const assignmentProfile={id:'offline.guitar',name:'Offline qualified guitar fixture',profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineId:'sfizz',engineVersion:'1.2.3',available:true,sampleRates:[48000],qualification:{state:'passed',maxIsolatedLanes:2,profileSha256:'a'.repeat(64),sampleManifestSha256:'b'.repeat(64),engineVersion:'1.2.3'}};
const web = fileURLToPath(new URL('../../', import.meta.url));
const output = process.env.SERVICE_ROAD_BROWSER_OUTPUT || path.join(web, '.browser-test-output');
const songA = '10000000-0000-4000-8000-000000000001', songB = '10000000-0000-4000-8000-000000000002';
const songArrange = '10000000-0000-4000-8000-000000000003';
const arrangeRevisionId = '40000000-0000-4000-8000-000000000100';
const projectId = '20000000-0000-4000-8000-000000000001';
const rawId = '30000000-0000-4000-8000-000000000001';
const revisionId = '40000000-0000-4000-8000-000000000001';
const hash = 'a'.repeat(64);
const date = '2026-10-01T00:00:00Z';
const songs = [{ id: songA, projectId, name: 'Offline Song Alpha', createdAt: date }, { id: songB, projectId, name: 'Offline Song Beta', createdAt: date }, { id: songArrange, projectId, name: 'Offline V3 Arrange Song', createdAt: date }];
const fixture = rationalFixture();
fixture.planRevisionId = revisionId;
fixture.planDocument = { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '', musicalPlan: { schemaVersion: 1, referenceUses: [], protectedMaterial: [], vocalTreatment: 'Reviewed lead', ...fixture.planDocument.musicalPlan } };
// The assembly fixture permits an empty final transition; a saved musical Plan does not.
fixture.planDocument.musicalPlan.occurrences.at(-1).transitionIntent = 'Stop after the held final chord.';
fixture.planSha256 = sha256Hex(stableJson(fixture.planDocument));
for (const unit of fixture.units) { unit.planRevisionId = revisionId; unit.planSha256 = fixture.planSha256; }
const composition = assembleCompositionV3(fixture);
const heldRunId='50000000-0000-4000-8000-000000000001';
const heldState={baseRevisionId:revisionId,planDocument:structuredClone(fixture.planDocument),units:fixture.units.map(unit=>({occurrenceId:unit.occurrenceId})),attempts:[],compositionSha256:sha256Hex(stableJson(composition))};
const heldRun={id:heldRunId,status:'review_required',proposalId:null,state:heldState,stateSha256:sha256Hex(stableJson(heldState))};
let revisionNumber = 1;
const musicalProposals=[],musicalMessages=[];
let abortAlternativeApply=true,composerInferenceEnabled=true;
const makePlan = id => ({ songId: id, songPlanId: `plan-${id}`, currentRevision: { id: revisionId, songPlanId: `plan-${id}`, parentRevisionId: null, revisionNumber: 1, origin: 'user_edit', summary: 'Offline browser fixture', createdAt: date, document: { ...structuredClone(fixture.planDocument), schemaVersion: 2, composition: structuredClone(composition) } }, undoTarget: null });
const plans = new Map(songs.map(song => [song.id, makePlan(song.id)]));
// A separate fresh v3 Song leaves the existing Score/Undo/Commit fixture unchanged.
const arrangeFixture = structuredClone(fixture);
arrangeFixture.planRevisionId = arrangeRevisionId;
arrangeFixture.planDocument.musicalPlan.tempoMap[0].bpm = 137.5;
arrangeFixture.planDocument.musicalPlan.meterMap[0] = { atBeat: { n: 0, d: 1 }, numerator: 2, denominator: 4 };
arrangeFixture.planDocument.musicalPlan.durationSeconds = 4 * 60 / 137.5 + 3 * 60 / 90;
arrangeFixture.planSha256 = sha256Hex(stableJson(arrangeFixture.planDocument));
for (const unit of arrangeFixture.units) { unit.planRevisionId = arrangeRevisionId; unit.planSha256 = arrangeFixture.planSha256; }
plans.get(songArrange).currentRevision = { ...plans.get(songArrange).currentRevision, id: arrangeRevisionId, document: { ...structuredClone(arrangeFixture.planDocument), schemaVersion: 2, composition: assembleCompositionV3(arrangeFixture) } };
const takeFor = (suffix, name) => ({
  id: `50000000-0000-4000-8000-${suffix}`, generationId: `60000000-0000-4000-8000-${suffix}`, name,
  createdAt: date, createdAtSource: 'renderer_completed',
  generation: { status: 'succeeded', submittedAt: date, startedAt: date, completedAt: date, wallMs: 1000, audioDurationMs: 2000, rtf: 0.5 },
  audio: { id: `70000000-0000-4000-8000-${suffix}`, sha256: hash, contentType: 'audio/wav', byteCount: 192044, contentUrl: `/control/v1/assets/70000000-0000-4000-8000-${suffix}/content`, sampleRateHz: 48000, decodedSampleCount: 96000, durationMs: 2000, channels: 1 },
  score: null,
  receipt: { id: `80000000-0000-4000-8000-${suffix}`, sha256: hash, contentType: 'application/json', byteCount: 2, contentUrl: `/control/v1/assets/80000000-0000-4000-8000-${suffix}/content` }
});
const arrangeTake = takeFor('000000000003', 'Offline V3 same-Song Take');
const betaTake = takeFor('000000000002', 'Offline Beta same-Song Take');
const takes = new Map([[songA, []], [songB, [betaTake]], [songArrange, [arrangeTake]]]);
let failTakeList = false;
const expectedArrangeGrid = { sourceCompositionRevisionId: arrangeRevisionId, ticksPerQuarter: 960, tempoMap: [{ tick: 0, bpm: 137.5 }, { tick: 3840, bpm: 90 }], meterMap: [{ tick: 0, numerator: 2, denominator: 4 }, { tick: 3840, numerator: 3, denominator: 4 }], alignmentState: 'planned' };
const betaArrangement = {
  schemaVersion: 1, id: '90000000-0000-4000-8000-000000000001', renderSampleRateHz: 48000,
  // Deliberately different from the composition: opening an existing grid must not reproject it.
  grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 480, tempoMap: [{ tick: 0, bpm: 77 }], meterMap: [{ tick: 0, numerator: 5, denominator: 8 }], alignmentState: 'planned' },
  tracks: [{ id: '90000000-0000-4000-8000-000000000002', name: 'Retained Beta lane', kind: 'native_track', role: null, muted: false, solo: false, gainDb: -3, pan: 0.2, locks: ['name'] }],
  clips: [{ id: '90000000-0000-4000-8000-000000000003', trackId: '90000000-0000-4000-8000-000000000002', source: { assetId: betaTake.audio.id, sha256: hash, sampleRateHz: 48000, startSample: 1200, endSample: 48000, takeId: betaTake.id }, timelineStartFrame: 4800, muted: false, gainDb: -2, pan: 0, fadeInFrames: 100, fadeOutFrames: 200, playbackRate: 1, locks: ['source'] }]
};
plans.get(songB).currentRevision.document.arrangement = structuredClone(betaArrangement);
for (const plan of plans.values()) validateSongPlanDocument(plan.currentRevision.document);
const references = new Map(songs.map(song => [song.id, []]));
const harmonyEvidence = []; // Pure compiler reports on synthetic saved Song inputs only.
// Binary upload and all derivatives are synthetic fixtures, retained only in this isolated mock.
const sourceAssetId = '70000000-0000-4000-8000-000000000101';
const literalRegionId = '91000000-0000-4000-8000-000000000101';
const flipRegionId = '91000000-0000-4000-8000-000000000102';
const flipSetId = '92000000-0000-4000-8000-000000000101';
const sourceFileName = 'offline-original-source.wav';
const syntheticWav = (frames = 96000, amplitude = 0) => {
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(96000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  for (let frame = 0; frame < frames; frame++) bytes.writeInt16LE(frame % 2 ? amplitude : -amplitude, 44 + frame * 2);
  return bytes;
};
const sourceBytes = syntheticWav();
const audioAsset = (id, bytes, sampleCount) => ({ id, sha256: sha256Hex(bytes), contentType: 'audio/wav', byteCount: bytes.length, contentUrl: `/control/v1/assets/${id}/content`, sampleRateHz: 48000, decodedSampleCount: sampleCount, durationMs: sampleCount / 48, channels: 1 });
const uploadedSource = { songId: songArrange, asset: audioAsset(sourceAssetId, sourceBytes, 96000), fileName: sourceFileName, role: 'source', decodeSampleRateHz: 48000, sampleCount: 96000, waveformLevels: [{ samplesPerBin: 48000, minMax: [0, 0, 0, 0] }] };
const workbenches = new Map(songs.map(song => [song.id, { assets: [], regions: [] }]));
let rejectNextRegionSave = false;

const requests = [], blocked = [], pageErrors = [], mockErrors = [], themeEvidence = [];
const arrangementEvidence = [];
let origin = 'http://offline.invalid';
let rawGeneration = null, commit = null, abortCommit = true, abortRaw = true, songBForbidden = false;
const mockRoute = async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) { if (['blob:', 'data:'].includes(url.protocol)) return route.continue(); blocked.push(request.url()); return route.abort(); }
    if (url.pathname === '/health' || url.pathname.startsWith('/v1/')) { blocked.push(url.pathname); return route.abort(); }
    if (!url.pathname.startsWith('/control/')) return route.continue();
    const method = request.method(), headers = request.headers();
    const isAudioUpload = method === 'POST' && /\/audio-sources$/.test(url.pathname);
    const uploadBytes = isAudioUpload ? request.postDataBuffer() : null;
    // Real uploadAudioSource sends original bytes, not JSON or multipart data.
    const body = isAudioUpload ? { fileName: headers['x-file-name'], contentType: headers['content-type'], originalByteCount: uploadBytes.length, originalSha256: sha256Hex(uploadBytes) } : request.postDataJSON();
    requests.push({ method, path: url.pathname, body, idempotencyKey: request.headers()['idempotency-key'] ?? null });
    const send = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    const p = url.pathname.slice('/control'.length);
    if (p === '/healthz') return send({ status: 'ok', service: 'OFFLINE MOCK' });
    if (p === '/v1/audio-transform-capability' && method === 'GET') return send({ available: false, diagnostic: 'Offline navigation fixture; transform processing is disabled.' });
    if (p === '/v1/waveform-capabilities' && method === 'GET') return send({ engine: 'yue2-waveform-v1', enabled: false, maxSourceSeconds: 60, modes: { reconstruction: { supported: true }, style_variation: { supported: false }, continuation: { supported: false } } });
    if (p === '/v1/stem-separation/capability' && method === 'GET') return send({ available: false, state: 'unavailable', execution: 'local', automaticDownloads: false, estimated: true, stemNames: ['drums', 'bass', 'other', 'vocals'], diagnostic: 'Offline fixture; no model or provider is invoked.' });
    if (p === '/v1/projects') return send({ projects: [{ id: projectId, name: 'Offline fixtures', createdAt: date }] });
    if (p === '/v1/songs' || p === `/v1/projects/${projectId}/songs`) return send({ songs });
    if (p === `/v1/generations/${rawId}`) return rawGeneration ? send({ generation: rawGeneration }) : send({ error: { code: 'not_found', message: 'Offline pending admission not observed' } }, 404);
    if (p === '/v1/generations' && method === 'POST') { rawGeneration = { id: rawId, status: 'running', submittedAt: date, submittedSettings: {} }; if (abortRaw) { abortRaw = false; return route.abort('failed'); } return send({ generation: rawGeneration }); }
    if (p.startsWith('/v1/commits/')) return commit && p === `/v1/commits/${commit.commit.id}` ? send(commit) : send({ error: { code: 'not_found' } }, 404);
    const decision=p.match(/^\/v1\/coproducer\/proposals\/([^/]+)\/(apply|dismiss)$/);
    if(decision&&method==='POST'){
      const proposal=musicalProposals.find(item=>item.id===decision[1]);assert.ok(proposal);
      const plan=plans.get(proposal.songId);
      if(decision[2]==='dismiss'){proposal.status='dismissed';return send({proposal,message:{content:'Dismissed offline suggestion'}});}
      if(body.baseRevisionId!==plan.currentRevision.id||proposal.baseRevisionId!==plan.currentRevision.id)return send({error:{code:'stale_plan_revision',message:'Offline proposal is stale.'}},409);
      const group=proposal.operations[0].type==='rational_composition_alternatives';
      const after=group?chooseRationalAlternative({...proposal,slot:body.alternativeSlot}):(validateStoredRationalEdit(proposal),proposal.afterDocument);
      assertCompositionConstraints(plan.currentRevision.document,after);
      const previous=structuredClone(plan.currentRevision);
      plan.currentRevision={...previous,id:`40000000-0000-4000-8000-${String(++revisionNumber).padStart(12,'0')}`,revisionNumber,document:structuredClone(after)};
      plan.undoTarget={id:previous.id,revisionNumber:previous.revisionNumber,document:previous.document};proposal.status='applied';
      proposal.appliedRevisionId=plan.currentRevision.id;
      if(group){const operation=proposal.operations[0],variant=operation.variants.find(item=>item.slot===body.alternativeSlot);musicalMessages.push({proposalId:proposal.id,content:'Applied alternative',context:{alternativeDecision:{slot:body.alternativeSlot,sourcePlanRevisionId:proposal.baseRevisionId,sourceCompositionSha256:operation.baseCompositionSha256,chosenCompositionSha256:variant.compositionSha256}}});if(abortAlternativeApply){abortAlternativeApply=false;return route.abort('failed');}}
      return send({proposal,plan,message:{content:'Applied offline suggestion'}});
    }
    if(p==='/v1/performers')return send(performerCatalogConfigured?publicPerformanceCatalog({enabled:false,profiles:[assignmentProfile],reason:'Offline fixture: instrument assignment enabled; rendering disabled.'}):{enabled:false,profiles:[],reason:'Sampled performers have not been configured on this runtime.'});
    const match = p.match(/^\/v1\/songs\/([^/]+)(?:\/(.*))?$/);
    if (!match) throw new Error(`Unexpected offline API path: ${method} ${p}`);
    const [, id, resource = ''] = match;
    if (id === songB && songBForbidden) return send({ error: { code: 'forbidden', message: 'Offline permission interruption' } }, 403);
    const plan = plans.get(id);
    if (!resource) return send({ song: songs.find(song => song.id === id) });
    if (resource === 'plan') return send({ plan });
    if (resource === 'protections' && method === 'GET') return send({ planRevisionId: plan.currentRevision.id, protections: plan.currentRevision.document.protections ?? { schemaVersion: 1, entries: [] }, capabilities: songProtectionCapabilities });
    if (resource === 'performances') return send({performances:[]});
    if(resource==='performer-assignments'&&method==='POST'){
      if(body.revisionId!==plan.currentRevision.id)return send({error:{code:'stale_plan_revision',message:'Offline instrument assignment is stale.'}},409);
      const {afterDocument}=assignPartPerformer(plan.currentRevision.document,{type:'assign_part_performer',partId:body.partId,profileId:body.profileId,profileSha256:body.profileSha256,explanation:'Assigned instrument in offline browser fixture.'},[assignmentProfile]);
      validateSongPlanDocument(afterDocument);
      const previous=structuredClone(plan.currentRevision);
      plan.currentRevision={...previous,id:`40000000-0000-4000-8000-${String(++revisionNumber).padStart(12,'0')}`,parentRevisionId:previous.id,revisionNumber,document:afterDocument,origin:'user_edit'};
      plan.undoTarget={id:previous.id,revisionNumber:previous.revisionNumber,document:previous.document};
      return send({plan});
    }

    if (resource === 'takes') return failTakeList ? send({ error: { message: 'Synthetic recordings read interruption' } }, 503) : send({ takes: takes.get(id) });
    if (resource === 'production-decisions/history' && method === 'GET') return send({ attempts: [], cursor: null, partial: false, activeAttemptId: null });
    if (resource === 'recordings' && method === 'GET') return send({ recordings: [], cursor: null });
    if (resource === 'audio-transforms' && method === 'GET') return send({ jobs: [] });
    if (resource === 'audio-workbench' && method === 'GET') return send(workbenches.get(id));
    if (resource === 'waveform-jobs' && method === 'GET') return send({ jobs: [] });
    if (resource === 'audio-sources' && method === 'POST') {
      assert.equal(id, songArrange, 'synthetic source belongs only to the Arrange fixture Song');
      assert.equal(body.fileName, sourceFileName);
      assert.equal(body.contentType, 'audio/wav');
      assert.ok(uploadBytes.equals(sourceBytes), 'original uploaded WAV bytes are unchanged');
      const workbench = workbenches.get(id);
      const deduplicated = workbench.assets.some(item => item.asset.id === sourceAssetId);
      if (!deduplicated) workbench.assets.push(structuredClone(uploadedSource));
      return send({ asset: uploadedSource, deduplicated }, 201);
    }
    if ((resource === 'audio-regions' && method === 'POST') || (/^audio-regions\/[^/]+$/.test(resource) && method === 'PATCH')) {
      if (rejectNextRegionSave) { rejectNextRegionSave = false; return send({ error: { code: 'offline_rejected_save', message: 'Synthetic region save rejected; stored sources unchanged.' } }, 503); }
      const workbench = workbenches.get(id);
      const source = workbench.assets.find(item => item.asset.id === body.sourceAssetId);
      assert.ok(source, 'region uses an existing same-Song source');
      assert.equal(body.sampleRateHz, source.decodeSampleRateHz);
      assert.ok(Number.isInteger(body.startSample) && Number.isInteger(body.endSample) && body.startSample >= 0 && body.startSample < body.endSample && body.endSample <= source.sampleCount);
      const regionId = method === 'PATCH' ? resource.split('/')[1] : body.intent === 'flip' ? flipRegionId : literalRegionId;
      const previous = workbench.regions.find(region => region.id === regionId);
      if (method === 'PATCH') assert.ok(previous, 'PATCH requires an existing region');
      else assert.equal(previous, undefined, 'fixture region creation is not silently duplicated');
      const region = { id: regionId, songId: id, sourceRole: 'source', inspirationRole: null, sectionId: null, sectionInstanceId: null, planRevisionId: null, flipSets: [], ...previous, ...body, startSeconds: body.startSample / body.sampleRateHz, endSeconds: body.endSample / body.sampleRateHz };
      if (previous) workbench.regions[workbench.regions.indexOf(previous)] = region;
      else workbench.regions.push(region);
      return send({ region }, method === 'POST' ? 201 : 200);
    }
    if (resource === `audio-regions/${flipRegionId}/flips` && method === 'POST') {
      const workbench = workbenches.get(id), region = workbench.regions.find(item => item.id === flipRegionId);
      assert.equal(region?.intent, 'flip');
      const sampleCount = region.endSample - region.startSample;
      const candidates = ['A', 'B', 'C'].map((slot, index) => ({ id: `93000000-0000-4000-8000-00000000010${index + 1}`, slot, asset: audioAsset(`70000000-0000-4000-8000-00000000020${index + 1}`, syntheticWav(sampleCount, index + 1), sampleCount), recipe: { offlineFixture: true, variant: slot, sourceAssetId: region.sourceAssetId } }));
      const flipSet = { id: flipSetId, algorithmVersion: 'offline-synthetic-v1', candidates, selectedSlot: null, keptCandidateId: null };
      region.flipSets.push(flipSet);
      for (const candidate of candidates) workbench.assets.push({ songId: id, asset: candidate.asset, fileName: `offline-flip-${candidate.slot}.wav`, role: 'flip_candidate', variant: candidate.slot, sourceAssetId: region.sourceAssetId, decodeSampleRateHz: 48000, sampleCount, waveformLevels: [] });
      return send({ flipSet }, 201);
    }
    if (resource === `audio-flip-sets/${flipSetId}/decision` && method === 'POST') {
      const flipSet = workbenches.get(id).regions.find(region => region.id === flipRegionId).flipSets.find(set => set.id === flipSetId);
      assert.ok(['A', 'B', 'C', 'none'].includes(body.choice));
      flipSet.selectedSlot = body.choice;
      if (body.keep) flipSet.keptCandidateId = flipSet.candidates.find(candidate => candidate.slot === body.choice)?.id ?? null;
      return send({ flipSet });
    }
    if (resource === 'preview-sets' && method === 'GET') return send({ previewSets: [] });
    // Canonical alternatives independently reopen their saved generated auditions.
    if (resource === 'canonical-preview-sets' && method === 'GET') return send({ previewSets: [] });
    if (resource === 'arrangement/capabilities' && method === 'GET') return send({ recordingProtection: arrangementRecordingCapability });
    if (resource === 'arrangement/renders' && method === 'GET') return send({ renders: [] });
    if (resource === 'arrangement/render-jobs' && method === 'GET') return send({ jobs: [], cursor: null, partial: false });
    if (resource === 'stem-separations' && method === 'GET') return send({ jobs: [] });
    if (resource === 'coproducer/history') return send({ thread: null, messages: musicalMessages, proposals: musicalProposals.filter(item=>item.songId===id).toReversed() });
    if(resource==='coproducer/proposals'&&method==='POST'){
      assert.equal(body.baseRevisionId,plan.currentRevision.id);
      const selection=body.context.rationalSelection;
      const event=plan.currentRevision.document.composition.events.find(item=>item.occurrenceId===selection.occurrenceId&&item.partId===selection.partId&&item.kind==='note');assert.ok(event);
      const operation={type:'edit_rational_composition',occurrenceId:selection.occurrenceId,partId:selection.partId,changes:[{eventId:event.id,midi:event.midi<127?event.midi+1:event.midi-1}]};
      const group={type:'rational_composition_alternatives',occurrenceId:selection.occurrenceId,partId:selection.partId,variants:['A','B','C'].map((slot,index)=>({slot,label:`Pitch option ${slot}`,changes:[{eventId:event.id,midi:event.midi+index+1}]}))};
      const result=(selection.alternatives?compileRationalAlternatives:compileRationalCompositionEdit)({document:plan.currentRevision.document,operation:selection.alternatives?group:operation,selection,baseRevisionId:body.baseRevisionId});
      const proposal={id:`60000000-0000-4000-8000-${String(musicalProposals.length+1).padStart(12,'0')}`,songId:id,status:'proposed',baseRevisionId:body.baseRevisionId,beforeDocument:structuredClone(plan.currentRevision.document),afterDocument:result.afterDocument,operations:[result.operation],summary:'Offline pitch suggestion',rationale:'One selected note is raised by a semitone; this is a synthetic fixture.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[]};
      musicalProposals.push(proposal);return send({thread:null,messages:[],proposal},201);
    }
    if (resource === 'references') return send({ references: references.get(id) });
    if (resource === 'plan-review') return send({ baseRevisionId: plan.currentRevision.id, contentHash: hash, referenceSetSha256: hash, review: null });
    if(resource===`composition-runs/${heldRunId}/score`&&method==='GET')return send({runId:heldRunId,status:'review_required',baseRevisionId:revisionId,compositionSha256:heldState.compositionSha256,stateSha256:heldRun.stateSha256,composition});
    if (resource === 'composition-runs') return send({ runs: id===songA?[heldRun]:[], capabilities: {savedCompositionScore:true,composerInferenceEnabled} });
    if (resource === 'commits' && method === 'GET') return send({ commits: [] });
    if (resource === 'plan/revisions' && method === 'POST') {
      let document;
      try {
        // Real pure backend validators; this mock does not exercise SQL ownership/transactions.
        document = validateSongPlanDocument(body.document);
        if (body.baseRevisionId.toLowerCase() !== plan.currentRevision.id.toLowerCase()) return send({ error: { code: 'stale_plan_revision', message: 'The Song Plan changed after this edit was based on it.', details: { baseRevisionId: body.baseRevisionId, currentRevision: plan.currentRevision } } }, 409);
        if (!(body.origin === 'restore' && body.restoreFromRevisionId)) {assertArrangementRevisionLocks(plan.currentRevision.document, document);assertCompositionConstraints(plan.currentRevision.document,document);}
        if (document.composition?.schemaVersion === 3) validateCompositionSourceLocks(document.composition, document.musicalPlan, references.get(id));
      } catch (error) {
        if (error.status) return send({ error: { code: error.code, message: error.message, details: error.details } }, error.status);
        throw error;
      }
      const previous = structuredClone(plan.currentRevision);
      plan.currentRevision = { ...previous, id: `40000000-0000-4000-8000-${String(++revisionNumber).padStart(12, '0')}`, parentRevisionId: previous.id, revisionNumber, document, origin: body.origin };
      plan.undoTarget = { id: previous.id, revisionNumber: previous.revisionNumber, document: previous.document };
      return send({ plan }, 201);
    }
    if (resource === 'commits/preflight') {
      // Pure production score projection; admission/storage/provider remain synthetic.
      const projection=body.settings?.useCompositionProjection?compileCompositionProjection(plan.currentRevision.document.composition,body.planRevisionId,{selected:true,cot:body.settings.cot,selectedPartIds:body.settings.compositionProjectionPartIds,mode:body.settings.compositionProjectionMode,...(body.settings.compositionProjectionHarmony?{harmony:body.settings.compositionProjectionHarmony}:{})}):null;
      const ready=!projection||projection.report.includedInRendererRequest;
      if(body.settings?.compositionProjectionHarmony)harmonyEvidence.push({songId:id,planRevisionId:body.planRevisionId,selection:structuredClone(body.settings.compositionProjectionHarmony),report:structuredClone(projection?.report??null),submittedAbc:projection?.report.includedInRendererRequest?projection.candidateAbc:null});
      return send({ preflight: { commitId: body.commitId, generationId: body.clientGenerationId, planId: plan.songPlanId, planRevisionId: body.planRevisionId, revisionNumber: plan.currentRevision.revisionNumber, manifest: { offlineFixture: true, sections: [] }, compositionProjection:projection?.report, manifestSha256: hash, requestHash: hash, rendererRequest: { offlineFixture: true,...(projection?.report.includedInRendererRequest?{request:{options:{abc:projection.candidateAbc}}}:{}) }, readiness: { ready, items: ready?[]:[{classification:'blocking',label:'Native conditioning',detail:projection.report.reason}] }, renderer: { model: 'OFFLINE MOCK', backend: 'none', revision: 'offline', imageDigest: null, configured: true, readinessProbed: false, gpuAction: 'none' } } });
    }
    if (resource === 'commits' && method === 'POST') {
      commit = { commit: { id: body.commitId, commitId: body.commitId, songId: id, revisionNumber: plan.currentRevision.revisionNumber, planRevisionId: body.planRevisionId, manifestSha256: body.manifestSha256 }, generation: { id: body.clientGenerationId, status: 'running' }, job: { id: 'offline-job', status: 'running' } };
      if (abortCommit) { abortCommit = false; return route.abort('failed'); }
      return send(commit);
    }
    throw new Error(`Unexpected offline API resource: ${method} ${p}`);
};

// Safe local contract check: exits before any server, browser, network, or file-output work.
if (validateOnly) {
  const post = async (id, body) => {
    let response;
    await mockRoute({ request: () => ({ url: () => `${origin}/control/v1/songs/${id}/plan/revisions`, method: () => 'POST', postDataJSON: () => body, headers: () => ({}) }), fulfill: value => { response = { status: value.status, body: JSON.parse(value.body) }; } });
    return response;
  };
  const initial = structuredClone(plans.get(songArrange));
  const readProtection = async (method = 'GET', resource = 'protections') => {
    let response;
    await mockRoute({ request: () => ({ url: () => `${origin}/control/v1/songs/${songArrange}/${resource}`, method: () => method, postDataJSON: () => null, headers: () => ({}) }), fulfill: value => { response = { status: value.status, body: JSON.parse(value.body) }; } });
    return response;
  };
  assert.deepEqual(await readProtection(), { status: 200, body: { planRevisionId: initial.currentRevision.id, protections: { schemaVersion: 1, entries: [] }, capabilities: songProtectionCapabilities } }, 'the newly mounted protection panel reads the exact current fixture revision and real capability limits');
  const protection = createSongProtection(initial.currentRevision.document, { id: 'aaaaaaaa-1111-4111-8111-111111111111', class: 'symbolic', scope: { occurrenceId: 'verse-a', partId: 'guitar' } });
  plans.get(songArrange).currentRevision.document.protections = { schemaVersion: 1, entries: [protection] };
  assert.deepEqual((await readProtection()).body.protections.entries, [protection], 'a saved synthetic baseline is returned instead of silently discarded');
  plans.set(songArrange, structuredClone(initial));
  await assert.rejects(readProtection('POST'), /Unexpected offline API resource/, 'unsupported protection writes remain explicit fixture failures');
  await assert.rejects(readProtection('GET', 'unmapped-component-read'), /Unexpected offline API resource/, 'unknown component reads remain explicit fixture failures');
  const input = { baseRevisionId: initial.currentRevision.id, origin: 'user_edit', document: structuredClone(initial.currentRevision.document) };
  input.document.arrangement = structuredClone(betaArrangement);
  input.document.arrangement.grid = structuredClone(expectedArrangeGrid);
  input.document.arrangement.clips[0].source = { assetId: arrangeTake.audio.id, sha256: hash, sampleRateHz: 48000, startSample: 0, endSample: 96000, takeId: arrangeTake.id };
  const incomplete = structuredClone(input); delete incomplete.document.composition;
  const rejected = await post(songArrange, incomplete);
  assert.equal(rejected.status, 400, 'real validator rejects a schema-v2 save that drops the composition');
  assert.equal(rejected.body.error.code, 'invalid_plan');
  assert.deepEqual(plans.get(songArrange), initial, 'rejected document leaves the mock saved Plan unchanged');
  assert.equal((await post(songArrange, input)).status, 201);
  const after = structuredClone(plans.get(songArrange));
  assert.equal((await readProtection()).body.planRevisionId, after.currentRevision.id, 'protection reads follow a newly appended saved revision');
  assert.deepEqual(after.currentRevision.document, input.document, 'valid arrangement append retains the entire composition, musical Plan, maps, and clip');
  assert.equal((await post(songArrange, input)).status, 409, 'stale base revision has the real API conflict status');
  assert.deepEqual(plans.get(songArrange), after, 'stale revision does not append or mutate the saved Plan');
  const locked = structuredClone(plans.get(songB).currentRevision.document); locked.arrangement.tracks[0].name = 'Forbidden rename';
  assert.equal((await post(songB, { ...input, baseRevisionId: plans.get(songB).currentRevision.id, document: locked })).status, 409, 'real arrangement lock validator rejects a protected edit');
  const audioRequest = async (resource, method = 'GET', body = null) => {
    let response;
    await mockRoute({ request: () => ({ url: () => `${origin}/control/v1/songs/${songArrange}/${resource}`, method: () => method, postDataJSON: () => body, postDataBuffer: () => sourceBytes, headers: () => ({ 'content-type': resource === 'audio-sources' ? 'audio/wav' : 'application/json', 'x-file-name': sourceFileName }) }), fulfill: value => { response = { status: value.status, body: JSON.parse(value.body) }; } });
    return response;
  };
  assert.deepEqual((await audioRequest('audio-workbench')).body, { assets: [], regions: [] });
  assert.deepEqual((await audioRequest('waveform-jobs')).body, { jobs: [] });
  assert.equal((await audioRequest('audio-sources', 'POST')).body.deduplicated, false);
  assert.equal((await audioRequest('audio-sources', 'POST')).body.deduplicated, true);
  const regionInput = { sourceAssetId, startSample: 1600, endSample: 32000, sampleRateHz: 48000, label: 'Contract literal sample', intent: 'literal_sample', sampleType: 'loop', tempoBpm: 123.45, musicalKey: 'F# minor', inspirationRole: null };
  const savedRegion = (await audioRequest('audio-regions', 'POST', regionInput)).body.region;
  assert.equal(savedRegion.id, literalRegionId);
  assert.equal(savedRegion.startSeconds, 1600 / 48000);
  const editedRegion = (await audioRequest(`audio-regions/${literalRegionId}`, 'PATCH', { ...regionInput, label: 'Updated contract literal sample', startSample: 2400, endSample: 36000, sampleType: 'one_shot' })).body.region;
  assert.equal(editedRegion.id, savedRegion.id);
  assert.equal(editedRegion.endSeconds, 36000 / 48000);
  rejectNextRegionSave = true;
  assert.equal((await audioRequest(`audio-regions/${literalRegionId}`, 'PATCH', { ...regionInput, label: 'Rejected' })).status, 503);
  assert.deepEqual((await audioRequest('audio-workbench')).body.regions, [editedRegion]);
  await audioRequest('audio-regions', 'POST', { ...regionInput, label: 'Contract Flip range', intent: 'flip', startSample: 12000, endSample: 48000, sampleType: null, tempoBpm: null, musicalKey: null });
  const generatedSet = (await audioRequest(`audio-regions/${flipRegionId}/flips`, 'POST', {})).body.flipSet;
  assert.equal(generatedSet.candidates.length, 3);
  const keptSet = (await audioRequest(`audio-flip-sets/${flipSetId}/decision`, 'POST', { choice: 'B', keep: true })).body.flipSet;
  assert.equal(keptSet.keptCandidateId, generatedSet.candidates[1].id);
  const audio = (await audioRequest('audio-workbench')).body;
  assert.equal(audio.assets.length, 4, 'one immutable source plus all three independent candidates');
  assert.deepEqual(audio.assets[0], uploadedSource);
  assert.deepEqual(audio.regions[1].flipSets[0], keptSet);
  const projectionPreflight=async(mode,harmony)=>{
    let response;const body={planRevisionId:plans.get(songA).currentRevision.id,commitId:'offline-preflight',settings:{useCompositionProjection:true,cot:'full',compositionProjectionMode:mode,compositionProjectionPartIds:mode==='selected_parts'?['vocal']:plans.get(songA).currentRevision.document.composition.parts.map(part=>part.id),...(harmony?{compositionProjectionHarmony:harmony}:{})}};
    await mockRoute({request:()=>({url:()=>`${origin}/control/v1/songs/${songA}/commits/preflight`,method:()=> 'POST',postDataJSON:()=>body,headers:()=>({})}),fulfill:value=>{response=JSON.parse(value.body).preflight;}});return response;
  };
  const nativePreflight=await projectionPreflight('selected_parts');assert.equal(nativePreflight.readiness.ready,true);assert.equal(nativePreflight.compositionProjection.version,'rational-composition-to-native-yue2-abc-v2');assert.match(nativePreflight.rendererRequest.request.options.abc,/V:\s*Vocal/);assert.match(nativePreflight.rendererRequest.request.options.abc,/V:\s*Ins/);
  const exportPreflight=await projectionPreflight('complete_score_experimental');assert.equal(exportPreflight.readiness.ready,false);assert.equal(exportPreflight.compositionProjection.version,'rational-composition-full-score-export-v2');assert.equal(exportPreflight.rendererRequest.request,undefined);
  const harmonyIds=plans.get(songA).currentRevision.document.composition.harmony.map(event=>event.id);
  const unsupportedHarmony=await projectionPreflight('selected_parts',{mode:'canonical',eventIds:harmonyIds});assert.equal(unsupportedHarmony.readiness.ready,false);assert.equal(unsupportedHarmony.rendererRequest.request,undefined);
  const omittedHarmony=await projectionPreflight('selected_parts',{mode:'none',eventIds:[]});assert.equal(omittedHarmony.readiness.ready,true);assert.equal(omittedHarmony.compositionProjection.version,'rational-composition-to-native-yue2-abc-v3');assert.equal(omittedHarmony.compositionProjection.harmonySelection.mode,'none');
  plans.get(songA).currentRevision.document.composition.harmony[0].symbol='Am';
  const includedHarmony=await projectionPreflight('selected_parts',{mode:'canonical',eventIds:harmonyIds});assert.equal(includedHarmony.readiness.ready,true);assert.deepEqual(includedHarmony.compositionProjection.harmonySelection.eventIds,harmonyIds);assert.match(includedHarmony.rendererRequest.request.options.abc,/"Am"/);

  console.log('PASS offline fixture contracts only: exact saved protection reads, unsupported-route rejection, v3 arrangement append, schema-v2 preservation, stale 409, locks, original binary upload, literal create/edit/rejection, Flip generation/Keep, native full-Song melody preflight, export-only non-native blocking, explicit harmony unsupported/omitted/included outcomes. Browser, server, SQL, DSP, and provider not run.');
  process.exit(0);
}

const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/__offline/setup') { response.writeHead(200, { 'content-type': 'text/html' }); return response.end(setupHtml); }
    if (pathname === '/__offline/evidence') { response.writeHead(200, { 'content-type': 'application/json' }); return response.end(JSON.stringify({ requests, blocked, revisionNumber, rawGeneration, commit })); }
    if (pathname.startsWith('/control/') || pathname === '/health' || pathname.startsWith('/v1/')) {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const body = request.headers['content-type']?.includes('application/json') && bytes.length ? JSON.parse(bytes.toString()) : null;
      return await mockRoute({ request: () => ({ url: () => `${origin}${request.url}`, method: () => request.method, postDataJSON: () => body, postDataBuffer: () => bytes, headers: () => request.headers }), fulfill: ({ status = 200, contentType, body }) => { response.writeHead(status, { 'content-type': contentType }); response.end(body); }, abort: () => response.destroy(), continue: () => { throw new Error('Unexpected fixture continue'); } });
    }
    let file = path.resolve(web, 'dist', `.${decodeURIComponent(pathname)}`);
    const root = path.resolve(web, 'dist');
    if (file !== root && !file.startsWith(`${root}${path.sep}`)) { response.writeHead(403); return response.end(); }
    if (!(await stat(file).catch(() => null))?.isFile()) file = path.join(root, 'index.html');
    const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    response.writeHead(200, { 'content-type': mime }); response.end(await readFile(file));
  } catch (error) { mockErrors.push(String(error)); response.writeHead(500); response.end('Offline fixture server failure'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
origin = `http://127.0.0.1:${server.address().port}`;
const seed = ({ songA, rawId, projectId }) => {
    if (localStorage.getItem('offline-browser-seeded')) { location.assign('/'); return; }
    localStorage.setItem('offline-browser-seeded', '1');
    localStorage.setItem('service-road-song-navigation-v1', JSON.stringify({ lastSongId: songA }));
    localStorage.setItem('service-road-score-abc', 'X:77\nM:4/4\nL:1/4\nK:C\nC4|');
    localStorage.setItem('service-road-control-pending-generation-v1', JSON.stringify({ clientGenerationId: rawId, idempotencyKey: 'original-raw-idempotency-key', payload: { projectId, songId: songA, clientGenerationId: rawId, request: { lyrics: 'Original pending lyrics', seed: 0, options: { style: 'Original style' } } }, savedAt: '2026-10-01T00:00:00Z' }));
    const opening = indexedDB.open('service-road-library', 2);
    opening.onupgradeneeded = () => { const db = opening.result; db.createObjectStore('tracks', { keyPath: 'id' }); db.createObjectStore('lyrics', { keyPath: 'id' }); };
    opening.onsuccess = () => { const db = opening.result; const tx = db.transaction(['tracks', 'lyrics'], 'readwrite'); tx.objectStore('tracks').put({ id: 'archive-one', title: 'Offline original recording', style: 'exact original', lyrics: 'Original archive lyric', modelId: 'yue2', createdAt: '2026-01-01T00:00:00Z', audio: new Blob(['original bytes'], { type: 'audio/wav' }), metadata: { clientGenerationId: 'historical-source-id' } }); tx.objectStore('lyrics').put({ id: 'lyric-one', title: 'Original saved lyric', text: 'Do not replace these words', createdAt: '2026-01-01', updatedAt: '2026-01-01' }); tx.oncomplete = () => { db.close(); location.assign('/'); }; };
  };
const setupHtml = `<!doctype html><title>Offline browser test setup</title><h1>Offline browser test fixture</h1><p>This seeds isolated synthetic songs and browser archive data. No Azure, provider, or GPU services are contacted.</p><button id=seed>Initialize offline fixture</button><script>document.getElementById('seed').onclick=()=>(${seed})(${JSON.stringify({ songA, rawId, projectId })});</script>`;
let browser, testPage;
let completed = false;
if (serveOnly) {
  console.log(`OFFLINE_FIXTURE_ORIGIN=${origin} setup=${origin}/__offline/setup`);
  await new Promise(resolve => { process.once('SIGTERM', resolve); process.once('SIGINT', resolve); });
  await new Promise(resolve => server.close(resolve));
} else try {
  const { chromium } = require(process.env.SERVICE_ROAD_PLAYWRIGHT_MODULE || 'playwright');
  browser = await chromium.launch({ headless: true, executablePath: process.env.SERVICE_ROAD_CHROMIUM || undefined });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin && !['blob:', 'data:'].includes(url.protocol)) { blocked.push(url.href); return route.abort(); }
    // Browser-level failure injection avoids HTTP socket retries acknowledging a saved request.
    if (url.pathname.startsWith('/control/') || url.pathname === '/health' || url.pathname.startsWith('/v1/')) {
      return mockRoute(route).catch(error => {
        mockErrors.push(String(error));
        return route.fulfill({ status: 500, contentType: 'text/plain', body: 'Offline fixture failure' });
      });
    }
    return route.continue();
  });
  await context.addInitScript(({ songA, rawId, projectId }) => {
    if (localStorage.getItem('offline-browser-seeded')) return;
    localStorage.setItem('offline-browser-seeded', '1');
    localStorage.setItem('service-road-song-navigation-v1', JSON.stringify({ lastSongId: songA }));
    localStorage.setItem('service-road-score-abc', 'X:77\nM:4/4\nL:1/4\nK:C\nC4|');
    localStorage.setItem('service-road-control-pending-generation-v1', JSON.stringify({ clientGenerationId: rawId, idempotencyKey: 'original-raw-idempotency-key', payload: { projectId, songId: songA, clientGenerationId: rawId, request: { lyrics: 'Original pending lyrics', seed: 0, options: { style: 'Original style' } } }, savedAt: '2026-10-01T00:00:00Z' }));
    const opening = indexedDB.open('service-road-library', 2);
    opening.onupgradeneeded = () => { const db = opening.result; db.createObjectStore('tracks', { keyPath: 'id' }); db.createObjectStore('lyrics', { keyPath: 'id' }); };
    opening.onsuccess = () => { const db = opening.result; const tx = db.transaction(['tracks', 'lyrics'], 'readwrite'); tx.objectStore('tracks').put({ id: 'archive-one', title: 'Offline original recording', style: 'exact original', lyrics: 'Original archive lyric', modelId: 'yue2', createdAt: '2026-01-01T00:00:00Z', audio: new Blob(['original bytes'], { type: 'audio/wav' }), metadata: { clientGenerationId: 'historical-source-id' } }); tx.objectStore('lyrics').put({ id: 'lyric-one', title: 'Original saved lyric', text: 'Do not replace these words', createdAt: '2026-01-01', updatedAt: '2026-01-01' }); tx.oncomplete = () => db.close(); };
  }, { songA, rawId, projectId });
  const page = await context.newPage(); testPage = page; page.on('pageerror', error => pageErrors.push(String(error)));
  await page.goto(origin); await page.getByText('Selected Song: Offline Song Alpha').waitFor();
  await page.getByRole('region', { name: 'Editable composition' }).waitFor();
  const nav = page.getByRole('navigation', { name: 'Primary navigation' });
  const clickNav = name => nav.getByRole('button', { name, exact: true }).click();
  await clickNav('Create'); await page.getByRole('button', { name: 'Advanced', exact: true }).click(); await page.getByRole('button', { name: 'Simple', exact: true }).click();
  assert.equal(await page.getByRole('region', { name: 'Editable composition' }).count(), 1);
  // A recording imported by another authorized process must appear without reopening the Song.
  const savedHistory = page.locator('.human-song details.history');
  await savedHistory.getByText('History & recordings', { exact: true }).click();
  const refreshedTake = takeFor('000000000099', 'Externally saved waveform audition');
  takes.set(songA, [refreshedTake]);
  const historyWrites = requests.filter(request => request.method !== 'GET').length;
  await savedHistory.getByRole('button', { name: 'Refresh saved history', exact: true }).click();
  await savedHistory.getByText(refreshedTake.name, { exact: true }).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('.human-song details.history button')].some(button => button.textContent === 'Refresh saved history' && !button.disabled));
  failTakeList = true;
  await savedHistory.getByRole('button', { name: 'Refresh saved history', exact: true }).click();
  await savedHistory.getByText(/Recordings could not be read: Synthetic recordings read interruption/).waitFor();
  assert.equal(await savedHistory.getByText(refreshedTake.name, { exact: true }).count(), 1, 'A failed refresh preserves saved recording controls');
  failTakeList = false; takes.set(songA, []);
  await savedHistory.getByRole('button', { name: 'Refresh saved history', exact: true }).click();
  await savedHistory.getByText('No recordings are saved with this Song.', { exact: true }).waitFor();
  assert.equal(requests.filter(request => request.method !== 'GET').length, historyWrites, 'History refresh never submits inference or edits');
  await savedHistory.getByText('History & recordings', { exact: true }).click();
  console.log('PASS offline Chromium: saved history refresh fetches new Takes, preserves them on read failure, and recovers without writes');
  await clickNav('Score');
  await page.getByText('Saved composition and source references', { exact: true }).waitFor();
  // Inspect the real cascade in both existing themes; source-token tests alone cannot detect overrides.
  const originalTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  await mkdir(output, { recursive: true });
  const performersPanel=page.locator('details.performances');
  await performersPanel.getByText('Instruments and recordings',{exact:true}).click();
  await performersPanel.getByText('Sampled performers have not been configured on this runtime.',{exact:true}).waitFor();
  assert.equal(await performersPanel.getByRole('button',{name:'Render part',exact:true}).count(),0,'unconfigured instruments must not imply render availability');
  await performersPanel.screenshot({path:path.join(output,'song-performer-readiness.png')});
  await performersPanel.getByText('Instruments and recordings',{exact:true}).click();
  {
    performerCatalogConfigured=true;
    const original=structuredClone(plans.get(songA).currentRevision.document);
    await page.reload();await page.getByText('Selected Song: Offline Song Alpha').waitFor();await clickNav('Score');
    await performersPanel.getByText('Instruments and recordings',{exact:true}).click();
    await performersPanel.getByText('Offline fixture: instrument assignment enabled; rendering disabled.',{exact:true}).waitFor();
    const guitar=performersPanel.locator('[data-part-id="guitar"]');
    await guitar.getByRole('combobox').selectOption('offline.guitar');
    assert.equal(await guitar.getByRole('button',{name:'Render part',exact:true}).isDisabled(),true);
    const saved=page.waitForResponse(response=>response.url().endsWith(`/songs/${songA}/performer-assignments`)&&response.request().method()==='POST');
    await guitar.getByRole('button',{name:'Save instrument',exact:true}).click();assert.equal((await saved).status(),200);
    assert.deepEqual(plans.get(songA).currentRevision.document.composition,original.composition);
    assert.equal(plans.get(songA).currentRevision.document.performance.partBindings[0].profileId,'offline.guitar');
    await page.reload();await page.getByText('Selected Song: Offline Song Alpha').waitFor();await clickNav('Score');
    await performersPanel.getByText('Instruments and recordings',{exact:true}).click();
    assert.equal(await guitar.getByRole('combobox').inputValue(),'offline.guitar');
    assert.equal(await guitar.getByRole('button',{name:'Render part',exact:true}).isDisabled(),true);
    await performersPanel.screenshot({path:path.join(output,'song-instrument-assignment.png')});
    await page.getByRole('button',{name:'Undo saved edit',exact:true}).click();
    await page.getByText('The previous immutable Plan revision is now current.',{exact:true}).waitFor();
    assert.deepEqual(plans.get(songA).currentRevision.document,original);
    assert.equal(requests.some(request=>request.method==='POST'&&request.path.endsWith('/performances')),false);
    await performersPanel.getByText('Instruments and recordings',{exact:true}).click();
    console.log('PASS offline Chromium: server-resolved instrument assignment, disabled render, whole-root preservation, reopen and Undo');
  }
  for (const theme of ['light', 'dark']) {
    const samples = await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      const editor = document.querySelector('.rational-composition');
      const nodes = [editor.querySelector('.composition-header h2'), ...editor.querySelectorAll('input:not(:disabled), select:not(:disabled), .metadata-fields label, .sound-field')];
      return nodes.map(element => {
        let backdrop = element;
        while (backdrop && getComputedStyle(backdrop).backgroundColor === 'rgba(0, 0, 0, 0)') backdrop = backdrop.parentElement;
        return { label: element.getAttribute('aria-label') || element.textContent.trim(), color: getComputedStyle(element).color, background: getComputedStyle(backdrop).backgroundColor };
      });
    }, theme);
    const luminance = color => {
      const rgb = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
      return rgb.reduce((total, value, index) => total + value * [.2126, .7152, .0722][index], 0);
    };
    themeEvidence.push({ theme, samples });
    for (const sample of samples) {
      const [low, high] = [luminance(sample.color), luminance(sample.background)].sort((a, b) => a - b);
      sample.contrast = (high + .05) / (low + .05);
      assert.ok(sample.contrast >= 4.5, `${theme} ${sample.label}: ${sample.color} on ${sample.background} has ${sample.contrast.toFixed(2)}:1 contrast`);
    }
    await page.getByRole('region', { name: 'Editable composition' }).screenshot({ path: path.join(output, `composition-${theme}.png`) });
  }
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, originalTheme);
  console.log('PASS offline Chromium: computed composition text contrast in light/dark themes');
  // A dirty canonical edit survives view switches; cancel New Song must keep it.
  const originalComposition = structuredClone(plans.get(songA).currentRevision.document.composition);
  const editedEventId = 'verse-a:entry';
  const pitch = page.getByRole('spinbutton', { name: 'MIDI pitch', exact: true }).first();
  const oldPitch = await pitch.inputValue();
  assert.equal(Number(oldPitch), originalComposition.events.find(event => event.id === editedEventId)?.midi, 'the visible guitar note matches the fixture event identity');
  await pitch.fill(String(Number(oldPitch) + 1));
  await clickNav('Library'); await page.getByRole('heading', { name: 'Your saved Songs' }).waitFor(); await clickNav('Score'); assert.equal(await pitch.inputValue(), String(Number(oldPitch) + 1));
  page.once('dialog', dialog => dialog.dismiss()); await page.getByRole('button', { name: 'New Song', exact: true }).first().click(); assert.equal(await pitch.inputValue(), String(Number(oldPitch) + 1));
  await page.getByRole('button', { name: 'Save revision', exact: true }).click(); await page.getByText('Saved as a new Plan revision.', { exact: true }).waitFor();
  // Canonical ordering puts a drum rest first; identify the edited note by ID.
  const expectedComposition = structuredClone(originalComposition);
  expectedComposition.events.find(event => event.id === editedEventId).midi = Number(oldPitch) + 1;
  assert.deepEqual(plans.get(songA).currentRevision.document.composition, expectedComposition, 'save changes only the intended note and preserves the complete composition');
  await page.reload(); await page.getByText('Selected Song: Offline Song Alpha').waitFor(); await clickNav('Score');
  assert.equal(await pitch.inputValue(), String(Number(oldPitch) + 1), 'reopening restores the saved note');
  await page.getByRole('button', { name: 'Undo saved edit', exact: true }).click(); await page.getByText('The previous immutable Plan revision is now current.', { exact: true }).waitFor(); assert.equal(await pitch.inputValue(), oldPitch);
  assert.deepEqual(plans.get(songA).currentRevision.document.composition, originalComposition, 'Undo restores the complete original composition');
  console.log('PASS offline Chromium: same-Song modes/Score, dirty navigation cancel, Save/reopen and immutable Undo');
  {
    const editor=page.getByRole('region',{name:'Editable composition'});
    const before=structuredClone(plans.get(songA).currentRevision.document);
    await editor.getByRole('textbox',{name:'Discuss this part in this section'}).fill('Raise the first note by one semitone and keep its rhythm.');
    await editor.getByRole('button',{name:'Suggest a change',exact:true}).click();
    await page.getByRole('button',{name:'Apply musical suggestion',exact:true}).waitFor();
    const proposed=musicalProposals.at(-1);assert.equal(proposed.baseRevisionId,plans.get(songA).currentRevision.id);
    assert.deepEqual(plans.get(songA).currentRevision.document,before,'requesting an alternative does not apply it');
    await page.getByRole('button',{name:'Original',exact:true}).click();
    assert.equal(await editor.getByLabel('MIDI pitch',{exact:true}).first().inputValue(),oldPitch);
    await page.getByRole('button',{name:'Suggestion',exact:true}).click();
    assert.equal(await editor.getByLabel('MIDI pitch',{exact:true}).first().inputValue(),String(Number(oldPitch)+1));
    await page.getByRole('button',{name:'Apply musical suggestion',exact:true}).click();
    await page.getByText('Musical suggestion applied. Other parts and sections are preserved.',{exact:true}).waitFor();
    assert.equal(plans.get(songA).currentRevision.document.composition.events.find(item=>item.id===editedEventId).midi,Number(oldPitch)+1);
    await editor.getByRole('button',{name:'Undo saved edit',exact:true}).click();
    await page.getByText('The previous immutable Plan revision is now current.',{exact:true}).waitFor();
    assert.deepEqual(plans.get(songA).currentRevision.document.composition,before.composition);
    await editor.getByRole('combobox',{name:/Protect Guitar/}).selectOption('hard_lock');
    await editor.getByRole('button',{name:'Save protection',exact:true}).click();
    await page.getByText('Musical protection saved. The notes remain unchanged.',{exact:true}).waitFor();
    assert.equal(plans.get(songA).currentRevision.document.compositionConstraints[0].state,'hard_lock');
    assert.equal(await editor.getByLabel('MIDI pitch',{exact:true}).first().isDisabled(),true);
    await editor.getByRole('combobox',{name:/Protect Guitar/}).selectOption('open');
    const savedOpen=page.waitForResponse(response=>response.url().endsWith(`/songs/${songA}/plan/revisions`)&&response.request().method()==='POST');
    await editor.getByRole('button',{name:'Save protection',exact:true}).click();await savedOpen;
    await editor.getByLabel('MIDI pitch',{exact:true}).first().waitFor();
    assert.deepEqual(plans.get(songA).currentRevision.document.composition,before.composition);
    await editor.screenshot({path:path.join(output,'rational-composition-proposal.png')});
    const beforeAuditionRequests=requests.length;
    await page.getByRole('button',{name:'Audition saved draft',exact:true}).click();
    await page.getByRole('heading',{name:'Saved draft · not applied',exact:true}).waitFor();
    assert.equal(requests.slice(beforeAuditionRequests).some(item=>item.method==='POST'),false,'opening retained music is read-only');
    assert.equal(plans.get(songA).currentRevision.document.composition.events.length,before.composition.events.length);
    await page.getByRole('button',{name:'Close saved draft',exact:true}).click();
    await page.getByRole('heading',{name:'Saved draft · not applied',exact:true}).waitFor({state:'hidden'});
    console.log('PASS offline Chromium: rational selection → bounded suggestion → Original/Suggestion → Apply → immutable Undo → hard lock and explicit unlock');
    const originalAlternatives=structuredClone(plans.get(songA).currentRevision.document);
    await editor.getByRole('combobox',{name:'Suggestions',exact:true}).selectOption('alternatives');
    await editor.getByRole('textbox',{name:'Discuss this part in this section'}).fill('Give me three different pitch answers, keeping the rhythm.');
    await editor.getByRole('button',{name:'Suggest A/B/C',exact:true}).click();
    const alternatives=page.getByRole('region',{name:'Musical alternatives'});
    await alternatives.waitFor();
    assert.equal(await alternatives.getByRole('button',{name:'Apply chosen alternative',exact:true}).isDisabled(),true);
    const savedGroup=structuredClone(musicalProposals.at(-1));
    assert.deepEqual(plans.get(songA).currentRevision.document,originalAlternatives);
    for(const slot of ['A','B','C']){
      await alternatives.getByRole('button',{name:`${slot} · Pitch option ${slot}`,exact:true}).click();
      await alternatives.getByRole('button',{name:`Apply ${slot} alternative`,exact:true}).waitFor();
      await alternatives.getByRole('list',{name:'Selected alternative changes'}).getByText(/MIDI pitch:.*→/).waitFor();
      assert.deepEqual(plans.get(songA).currentRevision.document,originalAlternatives,'audition selection never changes the Song');
    }
    await alternatives.getByRole('button',{name:'B · Pitch option B',exact:true}).click();
    const applyCount=requests.filter(item=>item.path.endsWith('/apply')).length;
    await alternatives.getByRole('button',{name:'Apply B alternative',exact:true}).click();
    await page.getByText(/Its saved result was recovered without applying it again/).waitFor();
    assert.equal(requests.filter(item=>item.path.endsWith('/apply')).length,applyCount+1,'lost acknowledgment must not repeat Apply');
    assert.deepEqual(plans.get(songA).currentRevision.document,chooseRationalAlternative({...savedGroup,slot:'B'}));
    assert.deepEqual(musicalProposals.at(-1).operations,savedGroup.operations,'all siblings remain immutable');
    await page.reload();await clickNav('Score');
    await page.getByText('Saved musical alternatives (1)',{exact:true}).click();
    await page.getByRole('combobox',{name:'Alternative set',exact:true}).selectOption(savedGroup.id);
    await page.getByText('Previously selected: B. These saved alternatives remain available for comparison.',{exact:true}).waitFor();
    await alternatives.getByRole('button',{name:'A · Pitch option A',exact:true}).click();
    await alternatives.screenshot({path:path.join(output,'rational-alternatives-retained.png')});
    await page.getByText('Saved musical alternatives (1)',{exact:true}).click();
    await page.getByRole('region',{name:'Editable composition'}).getByRole('button',{name:'Undo saved edit',exact:true}).click();
    await page.getByText('The previous immutable Plan revision is now current.',{exact:true}).waitFor();
    assert.deepEqual(plans.get(songA).currentRevision.document,originalAlternatives);
    console.log('PASS offline Chromium: A/B/C source preservation, explicit B, lost acknowledgment read-only recovery, reopen retained siblings and Undo');
    composerInferenceEnabled=false;
    await page.reload();await clickNav('Score');
    await page.getByText('Composer inference is paused. Saved scores, auditions, local edits, and reviewing existing suggestions remain available.',{exact:true}).waitFor();
    assert.equal(await editor.getByRole('button',{name:'Suggest a change',exact:true}).isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'Audition saved draft',exact:true}).isEnabled(),true);
    assert.equal(await editor.getByLabel('MIDI pitch',{exact:true}).first().isEnabled(),true);
    assert.deepEqual(plans.get(songA).currentRevision.document,originalAlternatives);
    composerInferenceEnabled=true;
    await page.reload();await clickNav('Score');
    const beforeShared=structuredClone(plans.get(songA).currentRevision.document);
    const shared=page.getByRole('region',{name:'Shared section identities'});
    await shared.getByRole('button',{name:'Create shared identity',exact:true}).click();
    await shared.getByRole('combobox',{name:'Refrain uses',exact:true}).selectOption({label:'Verse'});
    await shared.getByRole('textbox',{name:'Shared harmony',exact:true}).fill('A retained minor ninth for the recurring section.');
    assert.equal(await page.getByRole('button',{name:'Save plan changes',exact:true}).isDisabled(),true,'unreviewed shared edits cannot silently save');
    await shared.getByRole('button',{name:'Preview shared change',exact:true}).click();
    await shared.getByText('Occurrences changing: Verse',{exact:true}).waitFor();
    await shared.getByText('Local overrides preserved: Refrain',{exact:true}).waitFor();
    await shared.getByRole('button',{name:'Apply shared Plan change',exact:true}).click();
    const sharedSave=page.waitForResponse(response=>response.url().endsWith(`/songs/${songA}/plan/revisions`)&&response.request().method()==='POST');
    await page.getByRole('button',{name:'Save plan changes',exact:true}).click();await sharedSave;
    const sharedPlan=plans.get(songA).currentRevision.document.musicalPlan;
    assert.equal(sharedPlan.occurrences[0].harmonicIntent,'A retained minor ninth for the recurring section.');
    assert.equal(sharedPlan.occurrences[1].harmonicIntent,beforeShared.musicalPlan.occurrences[1].harmonicIntent);
    assert.deepEqual(sharedPlan.occurrences[1].sectionOverrides,['harmonicIntent']);
    assert.deepEqual(plans.get(songA).currentRevision.document.composition,beforeShared.composition,'shared direction edits preserve the saved score');
    await page.reload();await page.getByText('Selected Song: Offline Song Alpha').waitFor();await clickNav('Score');
    assert.equal(await shared.getByRole('combobox',{name:'Refrain uses',exact:true}).inputValue(),sharedPlan.sectionDefinitions[0].id);
    await editor.getByRole('button',{name:'Undo saved edit',exact:true}).click();await page.getByText('The previous immutable Plan revision is now current.',{exact:true}).waitFor();
    assert.deepEqual(plans.get(songA).currentRevision.document,beforeShared,'Undo restores the complete prior Plan and source score');
    console.log('PASS offline Chromium: explicit shared identity → local override → affected-occurrence preview → save/reopen → immutable Undo');

  }

  await clickNav('Continue working'); await page.getByRole('button', { name: 'Create audio', exact: true }).click();
  await page.getByRole('checkbox',{name:/^Use this composition as YuE2 input/}).check();
  await page.getByRole('checkbox',{name:/^Inspect complete-score export/}).check();
  await page.getByRole('button',{name:'Run preflight',exact:true}).click();await page.getByText('Full-score export diagnostic',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'COMMIT FULL SONG',exact:true}).count(),0);assert.equal(requests.filter(r=>r.method==='POST'&&/\/commits$/.test(r.path)).length,0);
  await page.getByRole('button',{name:'Cancel preflight',exact:true}).click();await page.getByRole('checkbox',{name:/^Inspect complete-score export/}).uncheck();
  await page.getByRole('group',{name:'Choose native Vocal/Ins melodies',exact:true}).getByRole('checkbox',{name:/^Vocal/}).check();
  await page.getByLabel('Harmony symbols in this render',{exact:true}).selectOption('canonical');await page.getByRole('button',{name:'Select all saved harmony',exact:true}).click();
  await page.getByRole('button',{name:'Run preflight',exact:true}).click();await page.getByRole('button',{name:'Resolve readiness before commit',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'COMMIT FULL SONG',exact:true}).count(),0);
  await page.getByLabel('Harmony symbols in this render',{exact:true}).selectOption('none');await page.getByRole('button',{name:'Run preflight',exact:true}).click();await page.locator('.composition-projection-report').getByText(/deliberately omitted/).waitFor();
  assert.equal(requests.filter(r=>r.method==='POST'&&/\/commits$/.test(r.path)).length,0);await page.getByRole('button',{name:'Cancel preflight',exact:true}).click();
  // Simulate another authorized editor saving a supported chord correction in a
  // new immutable revision. This is fixture data, not a live UI edit or AI inference.
  const correctedPlan=plans.get(songA),priorHarmonyRevision=correctedPlan.currentRevision;
  const correctedHarmonyDocument=structuredClone(priorHarmonyRevision.document);correctedHarmonyDocument.composition.harmony[0].symbol='Am';validateSongPlanDocument(correctedHarmonyDocument);
  correctedPlan.currentRevision={...priorHarmonyRevision,id:`40000000-0000-4000-8000-${String(++revisionNumber).padStart(12,'0')}`,revisionNumber,parentRevisionId:priorHarmonyRevision.id,document:correctedHarmonyDocument};
  await page.reload();await page.getByText('Selected Song: Offline Song Alpha').waitFor();await page.getByRole('button',{name:'Create audio',exact:true}).click();
  await page.getByRole('checkbox',{name:/^Use this composition as YuE2 input/}).check();await page.getByRole('group',{name:'Choose native Vocal/Ins melodies',exact:true}).getByRole('checkbox',{name:/^Vocal/}).check();
  await page.getByLabel('Harmony symbols in this render',{exact:true}).selectOption('canonical');await page.getByRole('button',{name:'Select all saved harmony',exact:true}).click();await page.getByRole('button',{name:'Run preflight',exact:true}).click();await page.getByText(/vocal → Vocal/).waitFor();
  const harmonyMappingDisclosure=page.locator('.composition-projection-report details').filter({has:page.getByText('Exact harmony selection and source-event mapping',{exact:true})});
  await harmonyMappingDisclosure.locator('summary').click();await harmonyMappingDisclosure.locator('pre').filter({hasText:/"sourceHarmonyId": "verse-a:chord-1"/}).waitFor();
  const nativeCompatibilityDisclosure=page.locator('.composition-projection-report details').filter({has:page.getByText('Native compatibility and complete Song timeline evidence',{exact:true})});
  await nativeCompatibilityDisclosure.locator('summary').click();await nativeCompatibilityDisclosure.locator('pre').filter({hasText:/"generatedAudioChecked": false/}).waitFor();
  await page.getByRole('button', { name: 'COMMIT FULL SONG', exact: true }).click();
  await page.getByText(/POST acknowledgment is uncertain/).waitFor();
  assert.equal(requests.filter(r => r.method === 'POST' && /\/commits$/.test(r.path)).length, 1);
  const committedRequest = requests.find(r => r.method === 'POST' && /\/commits$/.test(r.path));
  const preflightRequest = requests.findLast(r => r.method === 'POST' && r.path.endsWith('/commits/preflight'));
  const { manifestSha256, ...committedEnvelope } = committedRequest.body;
  assert.equal(manifestSha256, hash);
  assert.deepEqual(committedEnvelope, preflightRequest.body, 'Commit preserves the preflight IDs, key, revision, and settings');
  assert.deepEqual(committedEnvelope.settings.compositionProjectionPartIds,['vocal']);assert.equal(committedEnvelope.settings.compositionProjectionMode,'selected_parts');assert.deepEqual(committedEnvelope.settings.compositionProjectionHarmony,{mode:'canonical',eventIds:plans.get(songA).currentRevision.document.composition.harmony.map(event=>event.id)});
  assert.equal(committedRequest.idempotencyKey, committedEnvelope.idempotencyKey);
  const beforeCommitReload = requests.length;
  await page.reload(); await page.getByText('Selected Song: Offline Song Alpha').waitFor(); await page.getByRole('button', { name: 'Create audio', exact: true }).click();
  // Recovery's notice is replaced as soon as polling starts; inspect the lasting recovered record.
  await page.getByRole('button', { name: 'Stop status watch', exact: true }).waitFor();
  const recoveredCommit = page.locator('.status-detail').filter({ has: page.getByText(`Commit ${committedEnvelope.commitId}`, { exact: true }) });
  await recoveredCommit.getByText(/Job: running/).waitFor();
  assert.equal(requests.filter(r => r.method === 'POST' && /\/commits$/.test(r.path)).length, 1);
  assert.ok(requests.slice(beforeCommitReload).some(r => r.method === 'GET' && r.path === `/control/v1/commits/${committedEnvelope.commitId}`), 'reload reads the same saved Commit identity');
  console.log('PASS offline Chromium: lost Commit acknowledgment + reload uses GET recovery, never a second POST');
  await clickNav('Library'); songBForbidden = true;
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Offline Song Beta' }) }).getByRole('button', { name: 'Open Song', exact: true }).click();
  await page.getByText('Your Song could not be opened. Nothing was changed.').waitFor();
  assert.equal(requests.filter(r => r.method === 'POST' && /\/commits$/.test(r.path)).length, 1);
  songBForbidden = false; await page.getByRole('button', { name: 'Retry opening Song' }).click(); await page.getByText('Selected Song: Offline Song Beta').waitFor();
  console.log('PASS offline Chromium: permission interruption keeps failed Song explicit, retry opens intended Song');
  // Exercise the ordinary '/' human workspace, rather than a developer/legacy editor.
  const arrangementPanel = page.getByRole('region', { name: 'Arrange this Song', exact: true });
  const revisionPosts = id => requests.filter(request => request.method === 'POST' && request.path === `/control/v1/songs/${id}/plan/revisions`);
  const openArrange = async () => {
    await clickNav('Continue working');
    await page.locator('.human-song').getByRole('button', { name: 'Arrange', exact: true }).click();
    await arrangementPanel.getByRole('heading', { name: 'Arrange this Song', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/');
    assert.equal(new URL(page.url()).hash, '', 'Arrange stays on the normal human workspace route');
    assert.equal(await arrangementPanel.count(), 1, 'only the human workspace ArrangementPanel is mounted');
  };
  const openSong = async name => {
    await clickNav('Library');
    await page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) }).getByRole('button', { name: 'Open Song', exact: true }).click();
    await page.getByText(`Selected Song: ${name}`, { exact: true }).waitFor();
  };
  const addArrangementTrack = async name => {
    await arrangementPanel.getByRole('textbox', { name: 'Track name', exact: true }).fill(name);
    await arrangementPanel.getByRole('button', { name: 'Add track', exact: true }).click();
    await arrangementPanel.getByRole('region', { name: `${name} track`, exact: true }).waitFor();
  };
  const saveArrangement = async () => {
    await arrangementPanel.getByRole('button', { name: 'Save arrangement to Plan', exact: true }).click();
    await arrangementPanel.getByText('Arrangement saved as a new immutable Song Plan revision.', { exact: true }).waitFor();
  };
  const withoutArrangement = document => { const { arrangement, ...rest } = document; return rest; };

  // Previously saved custom grids and locked source clips survive an unrelated track addition.
  const betaBefore = structuredClone(plans.get(songB).currentRevision);
  await openArrange();
  await arrangementPanel.getByRole('region', { name: 'Retained Beta lane track', exact: true }).waitFor();
  assert.equal(await arrangementPanel.getByRole('spinbutton', { name: 'Timeline start frame', exact: true }).inputValue(), '4800');
  await addArrangementTrack('Beta additional lane');
  await saveArrangement();
  const betaSaved = structuredClone(plans.get(songB).currentRevision.document);
  assert.deepEqual(withoutArrangement(betaSaved), withoutArrangement(betaBefore.document), 'editing an existing arrangement preserves the whole composition and musical Plan');
  assert.deepEqual(betaSaved.arrangement.grid, betaArrangement.grid, 'existing custom 77 BPM / 5/8 grid is never regenerated');
  assert.deepEqual(betaSaved.arrangement.tracks[0], betaArrangement.tracks[0], 'old locked track is intact');
  assert.deepEqual(betaSaved.arrangement.clips, betaArrangement.clips, 'old audio clips, source locks, fades, and placement are intact');
  assert.equal(betaSaved.arrangement.tracks.length, 2);
  assert.deepEqual(plans.get(songB).undoTarget.document, betaBefore.document, 'previous full Plan document remains the immutable Undo target');
  arrangementEvidence.push({ case: 'existing-grid-preserved', songId: songB, grid: betaSaved.arrangement.grid, sourceClip: betaSaved.arrangement.clips[0] });

  await openSong('Offline V3 Arrange Song');
  const arrangeBefore = structuredClone(plans.get(songArrange).currentRevision);
  assert.equal(arrangeBefore.document.composition.schemaVersion, 3);
  assert.deepEqual(arrangeBefore.document.sectionDefinitions, []);
  assert.deepEqual(arrangeBefore.document.sectionInstances, []);
  assert.equal(arrangeBefore.document.arrangement, undefined, 'fresh v3 fixture begins with no arrangement');
  const beforeArrangePosts = revisionPosts(songArrange).length;
  await openArrange();
  await arrangementPanel.getByRole('button', { name: 'Start arrangement', exact: true }).click();
  await arrangementPanel.getByText(new RegExp(`2 tempo points.*2 meter points.*source Plan revision ${arrangeRevisionId}`)).waitFor();
  assert.equal(await arrangementPanel.getByRole('combobox', { name: 'Planned section (optional)', exact: true }).isDisabled(), true, 'empty legacy section arrays are not fabricated for a v3 composition');
  await addArrangementTrack('V3 Take lane');
  await arrangementPanel.getByRole('combobox', { name: 'Source for placement', exact: true }).selectOption(`take:${arrangeTake.id}`);
  await arrangementPanel.getByRole('spinbutton', { name: 'Place at timeline frame', exact: true }).fill('1200');
  await arrangementPanel.getByRole('button', { name: 'Place audio', exact: true }).click();
  await arrangementPanel.getByText(/Placed Offline V3 same-Song Take on V3 Take lane at timeline frame/).waitFor();
  assert.equal(revisionPosts(songArrange).length, beforeArrangePosts, 'start/place actions do not auto-save');
  assert.deepEqual(plans.get(songArrange).currentRevision, arrangeBefore, 'unsaved arranging does not alter the stored full Plan');
  await clickNav('Score'); await page.getByRole('region', { name: 'Editable composition' }).waitFor();
  await openArrange();
  assert.equal(await arrangementPanel.getByRole('spinbutton', { name: 'Timeline start frame', exact: true }).inputValue(), '1200', 'same-Song tab switches retain the arrangement draft');
  await saveArrangement();
  assert.equal(revisionPosts(songArrange).length, beforeArrangePosts + 1, 'one explicit save appends one revision');
  const arrangedDocument = structuredClone(plans.get(songArrange).currentRevision.document);
  assert.deepEqual(arrangedDocument.arrangement.grid, expectedArrangeGrid, 'new grid retains all v3 tempo/meter values and exact change positions');
  assert.deepEqual(withoutArrangement(arrangedDocument), arrangeBefore.document, 'saving arrangement preserves every other full-Plan field, including all composition and musicalPlan data');
  assert.deepEqual(plans.get(songArrange).undoTarget.document, arrangeBefore.document, 'fresh original v3 revision remains intact for Undo');
  assert.equal(arrangedDocument.arrangement.tracks.length, 1);
  assert.equal(arrangedDocument.arrangement.clips.length, 1);
  assert.deepEqual(arrangedDocument.arrangement.clips[0].source, { assetId: arrangeTake.audio.id, sha256: hash, sampleRateHz: 48000, startSample: 0, endSample: 96000, takeId: arrangeTake.id }, 'placed clip retains exact same-Song Take identity and decoded range');
  assert.equal(arrangedDocument.arrangement.clips[0].timelineStartFrame, 1200);
  assert.equal(arrangedDocument.arrangement.clips[0].sectionInstanceId, undefined);
  assert.equal(arrangedDocument.arrangement.clips[0].musicalAnchor, undefined, 'audio placement never invents measured alignment or a legacy occurrence');
  await page.reload(); await page.getByText('Selected Song: Offline V3 Arrange Song', { exact: true }).waitFor();
  await openArrange();
  await arrangementPanel.getByRole('region', { name: 'V3 Take lane track', exact: true }).waitFor();
  assert.equal(await arrangementPanel.getByRole('spinbutton', { name: 'Timeline start frame', exact: true }).inputValue(), '1200');
  assert.equal(await arrangementPanel.getByRole('spinbutton', { name: 'Source end sample', exact: true }).inputValue(), '96000');
  assert.equal(await arrangementPanel.getByRole('button', { name: 'Save arrangement to Plan', exact: true }).isDisabled(), true, 'reopened saved arrangement has no phantom dirty state');
  assert.deepEqual(plans.get(songArrange).currentRevision.document, arrangedDocument);
  arrangementEvidence.push({ case: 'fresh-v3-save-reopen', songId: songArrange, sourceRevisionId: arrangeBefore.id, savedRevisionId: plans.get(songArrange).currentRevision.id, grid: arrangedDocument.arrangement.grid, compositionPreserved: true, musicalPlanPreserved: true, sourceClip: arrangedDocument.arrangement.clips[0] });
  console.log('PASS offline Chromium: normal / Arrange, existing grid/clip retention, fresh v3 maps, same-Song Take placement, tab draft retention, full-Plan save/reopen');

  // Model a concurrent external save after the browser loaded its base revision.
  const timelineStart = arrangementPanel.getByRole('spinbutton', { name: 'Timeline start frame', exact: true });
  await timelineStart.fill('2400'); await timelineStart.press('Tab');
  const staleBaseRevisionId = plans.get(songArrange).currentRevision.id;
  const concurrentRevision = structuredClone(plans.get(songArrange).currentRevision);
  concurrentRevision.parentRevisionId = staleBaseRevisionId;
  concurrentRevision.id = `40000000-0000-4000-8000-${String(++revisionNumber).padStart(12, '0')}`;
  concurrentRevision.revisionNumber = revisionNumber;
  concurrentRevision.document.notes = 'Synthetic concurrent edit retained after a stale Arrange save.';
  plans.get(songArrange).currentRevision = structuredClone(concurrentRevision);
  const beforeConflictRequests = requests.length;
  const beforeConflictPosts = revisionPosts(songArrange).length;
  const conflictResponse = page.waitForResponse(response => response.url() === `${origin}/control/v1/songs/${songArrange}/plan/revisions` && response.request().method() === 'POST');
  const refreshedPlanResponse = page.waitForResponse(response => response.url() === `${origin}/control/v1/songs/${songArrange}/plan` && response.request().method() === 'GET');
  await arrangementPanel.getByRole('button', { name: 'Save arrangement to Plan', exact: true }).click();
  assert.equal((await conflictResponse).status(), 409);
  assert.equal((await refreshedPlanResponse).status(), 200);
  await arrangementPanel.locator('.revision-chip').getByText(`Plan revision ${concurrentRevision.revisionNumber}`, { exact: true }).waitFor();
  assert.equal(revisionPosts(songArrange).length, beforeConflictPosts + 1);
  assert.equal(revisionPosts(songArrange).at(-1).body.baseRevisionId, staleBaseRevisionId, 'failed save uses the originally loaded base revision');
  assert.ok(requests.slice(beforeConflictRequests).some(request => request.method === 'GET' && request.path === `/control/v1/songs/${songArrange}/plan`), '409 reloads the current saved Plan');
  assert.deepEqual(plans.get(songArrange).currentRevision, concurrentRevision, 'stale save neither overwrites nor appends to the concurrent revision');
  await page.reload(); await page.getByText('Selected Song: Offline V3 Arrange Song', { exact: true }).waitFor(); await openArrange();
  assert.equal(revisionPosts(songArrange).length, beforeConflictPosts + 1, 'stale save is not automatically retried, including after reload');
  assert.equal(await timelineStart.inputValue(), '1200', 'reopen restores saved placement, not the rejected edit');

  // A dirty Song C draft must not leak into Beta, or silently come back as saved data.
  await addArrangementTrack('Only V3 unsaved lane');
  const postsBeforeSwitch = requests.filter(request => request.method === 'POST').length;
  const acceptDiscard = dialog => dialog.accept();
  page.on('dialog', acceptDiscard);
  try { await openSong('Offline Song Beta'); } finally { page.off('dialog', acceptDiscard); }
  await openArrange();
  assert.equal(await arrangementPanel.getByRole('region', { name: 'Only V3 unsaved lane track', exact: true }).count(), 0);
  assert.equal(await arrangementPanel.getByRole('spinbutton', { name: 'Timeline start frame', exact: true }).inputValue(), '4800');
  assert.deepEqual(plans.get(songB).currentRevision.document, betaSaved, 'switching Songs leaves the saved Beta arrangement intact');
  await openSong('Offline V3 Arrange Song'); await openArrange();
  assert.equal(await arrangementPanel.getByRole('region', { name: 'Only V3 unsaved lane track', exact: true }).count(), 0);
  assert.equal(await timelineStart.inputValue(), '1200');
  assert.deepEqual(plans.get(songArrange).currentRevision, concurrentRevision);
  assert.equal(requests.filter(request => request.method === 'POST').length, postsBeforeSwitch, 'tab/Song navigation does not auto-save or retry');
  assert.equal(requests.filter(request => request.method === 'POST' && /\/(?:arrangement\/render|stem-separations)$/.test(request.path)).length, 0, 'arranging never invokes rendering or separation');
  arrangementEvidence.push({ case: 'stale-409-and-song-draft-isolation', songId: songArrange, staleBaseRevisionId, currentRevisionId: concurrentRevision.id, stalePostCount: revisionPosts(songArrange).length - beforeConflictPosts, automaticRetry: false });
  await arrangementPanel.screenshot({ path: path.join(output, 'normal-v3-arrangement.png') });
  console.log('PASS offline Chromium: synthetic stale Arrange 409 reloads without retry; unsaved audio draft isolated across Songs');
  // Mutations in the human audio workbench refresh the already-mounted, hidden Arrange
  // catalog. Check while hidden so activation-time refresh cannot conceal missing wiring.
  const catalogBefore = structuredClone(plans.get(songArrange).currentRevision);
  const catalogBeforePosts = revisionPosts(songArrange).length;
  const documentTimeOrigin = await page.evaluate(() => performance.timeOrigin);
  await arrangementPanel.evaluate(element => { element.dataset.catalogRegressionInstance = 'same-mounted-arrangement'; });
  const originalLane = arrangementPanel.getByRole('region', { name: 'V3 Take lane track', exact: true });
  await originalLane.getByRole('spinbutton', { name: 'Timeline start frame', exact: true }).fill('3600');
  await originalLane.getByRole('spinbutton', { name: 'Timeline start frame', exact: true }).press('Tab');
  await addArrangementTrack('Catalog refresh draft lane');
  await arrangementPanel.getByRole('spinbutton', { name: 'Place at timeline frame', exact: true }).fill('7200');
  let draftTrackId = await arrangementPanel.getByRole('combobox', { name: 'Destination track', exact: true }).inputValue();
  const sourceSelection = page.locator('.arrangement-panel .source-select select');
  const catalogReads = () => requests.filter(request => request.method === 'GET' && request.path === `/control/v1/songs/${songArrange}/preview-sets`).length;
  const workbench = page.getByRole('region', { name: 'Audio sources & regions', exact: true });
  const openAudioWorkbench = async () => {
    await page.getByRole('button', { name: 'Back to the Song', exact: true }).click();
    const toggle = page.locator('.human-song').getByRole('button', { name: 'Inspirations & audio', exact: true });
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await workbench.getByRole('heading', { name: 'Audio sources & regions', exact: true }).waitFor();
  };
  const assertCatalogDraftRetained = async selectedSourceKey => {
    assert.equal(await arrangementPanel.getAttribute('data-catalog-regression-instance'), 'same-mounted-arrangement', 'source refresh retains the existing Arrange component');
    assert.equal(await page.evaluate(() => performance.timeOrigin), documentTimeOrigin, 'catalog freshness needs no document reload');
    assert.equal(await originalLane.getByRole('spinbutton', { name: 'Timeline start frame', exact: true }).inputValue(), '3600', 'unsaved placement survives source refresh');
    assert.equal(await arrangementPanel.getByRole('region', { name: 'Catalog refresh draft lane track', exact: true }).count(), 1, 'unsaved added track survives source refresh');
    assert.equal(await arrangementPanel.getByRole('combobox', { name: 'Destination track', exact: true }).inputValue(), draftTrackId, 'destination track selection survives source refresh');
    assert.equal(await arrangementPanel.getByRole('spinbutton', { name: 'Place at timeline frame', exact: true }).inputValue(), '7200', 'pending placement frame survives source refresh');
    assert.equal(await sourceSelection.inputValue(), selectedSourceKey, 'valid source selection survives source refresh');
    assert.equal(await arrangementPanel.getByRole('button', { name: 'Save arrangement to Plan', exact: true }).isDisabled(), false, 'draft remains dirty and explicitly saveable');
    assert.equal(revisionPosts(songArrange).length, catalogBeforePosts, 'catalog mutation never auto-saves an arrangement');
    assert.deepEqual(plans.get(songArrange).currentRevision, catalogBefore, 'catalog mutation does not rewrite the saved Plan');
  };
  await openAudioWorkbench();
  const beforeUploadReads = catalogReads();
  await workbench.getByLabel('Choose audio source files', { exact: true }).setInputFiles({ name: sourceFileName, mimeType: 'audio/wav', buffer: sourceBytes });
  await workbench.getByText(`Uploaded original audio: ${sourceFileName}.`, { exact: true }).waitFor();
  await sourceSelection.locator(`option[value="source:${sourceAssetId}"]`).waitFor({ state: 'attached' });
  assert.ok(catalogReads() > beforeUploadReads, 'successful original upload invalidates the hidden Arrange catalog');
  assert.equal(await sourceSelection.locator(`option[value="source:${sourceAssetId}"]`).isDisabled(), false);
  assert.equal(requests.filter(request => request.method === 'POST' && request.path === `/control/v1/songs/${songArrange}/audio-sources`).length, 1, 'one original binary upload is submitted');
  await openArrange();
  await assertCatalogDraftRetained(`take:${arrangeTake.id}`);

  await openAudioWorkbench();
  await workbench.getByRole('spinbutton', { name: 'End sample', exact: true }).fill('32000');
  await workbench.getByRole('spinbutton', { name: 'End sample', exact: true }).press('Tab');
  await workbench.getByRole('spinbutton', { name: 'Start sample', exact: true }).fill('1600');
  await workbench.getByRole('spinbutton', { name: 'Start sample', exact: true }).press('Tab');
  await workbench.getByRole('textbox', { name: 'Label', exact: true }).fill('Offline exact sample');
  await workbench.getByRole('combobox', { name: 'Use this audio as', exact: true }).selectOption('literal_sample');
  await workbench.getByRole('combobox', { name: 'Sample type', exact: true }).selectOption('loop');
  await workbench.getByRole('spinbutton', { name: /Declared BPM/ }).fill('123.45');
  await workbench.getByRole('textbox', { name: /Declared key/ }).fill('F# minor');
  const beforeRegionReads = catalogReads();
  await workbench.getByRole('button', { name: 'Save region', exact: true }).click();
  await workbench.getByText('Region saved with this Song.', { exact: true }).waitFor();
  const literalOption = sourceSelection.locator(`option[value="region:${literalRegionId}"]`);
  await literalOption.waitFor({ state: 'attached' });
  assert.ok(catalogReads() > beforeRegionReads, 'successful region creation invalidates the hidden Arrange catalog');
  assert.match(await literalOption.textContent(), /Saved literal sample.*Loop.*123\.45 BPM.*F# minor.*Offline exact sample/);
  const literalPost = requests.find(request => request.method === 'POST' && request.path === `/control/v1/songs/${songArrange}/audio-regions`);
  assert.deepEqual(literalPost.body, { sourceAssetId, startSample: 1600, endSample: 32000, sampleRateHz: 48000, label: 'Offline exact sample', intent: 'literal_sample', sampleType: 'loop', tempoBpm: 123.45, musicalKey: 'F# minor', inspirationRole: null }, 'region request preserves exact coordinates and explicit owner declarations');
  await openArrange();
  await assertCatalogDraftRetained(`take:${arrangeTake.id}`);
  await sourceSelection.selectOption(`region:${literalRegionId}`);
  await arrangementPanel.locator('.source-details').getByText(sourceAssetId, { exact: true }).waitFor();
  await arrangementPanel.locator('.source-details').getByText(uploadedSource.asset.sha256, { exact: true }).waitFor();
  await arrangementPanel.locator('.source-details').getByText(new RegExp(`Region ${literalRegionId}.*Source ${sourceAssetId}`)).waitFor();

  // Updating the same region replaces its displayed declarations without a new key.
  await openAudioWorkbench();
  await workbench.getByRole('spinbutton', { name: 'Start sample', exact: true }).fill('2400');
  await workbench.getByRole('spinbutton', { name: 'Start sample', exact: true }).press('Tab');
  await workbench.getByRole('spinbutton', { name: 'End sample', exact: true }).fill('36000');
  await workbench.getByRole('spinbutton', { name: 'End sample', exact: true }).press('Tab');
  await workbench.getByRole('textbox', { name: 'Label', exact: true }).fill('Offline revised exact sample');
  await workbench.getByRole('combobox', { name: 'Sample type', exact: true }).selectOption('one_shot');
  await workbench.getByRole('spinbutton', { name: /Declared BPM/ }).fill('101.25');
  await workbench.getByRole('textbox', { name: /Declared key/ }).fill('D minor');
  const beforePatchReads = catalogReads();
  await workbench.getByRole('button', { name: 'Save region edits', exact: true }).click();
  await workbench.getByText('Region edits saved.', { exact: true }).waitFor();
  await page.waitForFunction(regionId => document.querySelector(`.arrangement-panel .source-select option[value="region:${regionId}"]`)?.textContent.includes('Offline revised exact sample'), literalRegionId);
  assert.ok(catalogReads() > beforePatchReads, 'successful region edit invalidates the hidden Arrange catalog');
  assert.equal(await literalOption.count(), 1, 'editing a region retains its single stable source identity');
  assert.match(await literalOption.textContent(), /One-shot.*101\.25 BPM.*D minor.*Offline revised exact sample/);
  await openArrange();
  await assertCatalogDraftRetained(`region:${literalRegionId}`);
  await arrangementPanel.locator('.source-details').getByText('One-shot · Declared 101.25 BPM · D minor', { exact: true }).waitFor();

  // A rejected mutation neither advances the catalog token nor invents a saved source.
  await openAudioWorkbench();
  const storedBeforeRejectedMutation = structuredClone(workbenches.get(songArrange));
  const beforeRejectedReads = catalogReads();
  rejectNextRegionSave = true;
  await workbench.getByRole('textbox', { name: 'Label', exact: true }).fill('Rejected sample label');
  await workbench.getByRole('button', { name: 'Save region edits', exact: true }).click();
  await workbench.getByRole('alert').filter({ hasText: 'Synthetic region save rejected' }).waitFor();
  assert.equal(catalogReads(), beforeRejectedReads, 'failed mutation does not claim catalog change');
  assert.deepEqual(workbenches.get(songArrange), storedBeforeRejectedMutation, 'failed mutation leaves saved source data intact');
  assert.match(await literalOption.textContent(), /Offline revised exact sample/);
  assert.doesNotMatch(await literalOption.textContent(), /Rejected sample label/);
  await openArrange();
  await assertCatalogDraftRetained(`region:${literalRegionId}`);

  // Generated candidates are eligible before Keep; keeping the chosen one retains siblings.
  await openAudioWorkbench();
  await workbench.getByRole('button', { name: 'New region', exact: true }).click();
  await workbench.getByRole('spinbutton', { name: 'End sample', exact: true }).fill('48000');
  await workbench.getByRole('spinbutton', { name: 'End sample', exact: true }).press('Tab');
  await workbench.getByRole('spinbutton', { name: 'Start sample', exact: true }).fill('12000');
  await workbench.getByRole('spinbutton', { name: 'Start sample', exact: true }).press('Tab');
  await workbench.getByRole('textbox', { name: 'Label', exact: true }).fill('Offline Flip range');
  await workbench.getByRole('combobox', { name: 'Use this audio as', exact: true }).selectOption('flip');
  await workbench.getByRole('button', { name: 'Save region', exact: true }).click();
  await workbench.getByText('Region saved with this Song.', { exact: true }).waitFor();
  await sourceSelection.locator(`option[value="region:${flipRegionId}"]`).waitFor({ state: 'attached' });
  const beforeFlipReads = catalogReads();
  await workbench.getByRole('button', { name: 'Generate A / B / C', exact: true }).click();
  await workbench.getByText('Local DSP variants ready · offline-synthetic-v1.', { exact: true }).waitFor();
  const flipSet = workbenches.get(songArrange).regions.find(region => region.id === flipRegionId).flipSets[0];
  for (const candidate of flipSet.candidates) {
    const option = sourceSelection.locator(`option[value="flip:${candidate.id}"]`);
    await option.waitFor({ state: 'attached' });
    assert.equal(await option.isDisabled(), false, 'generated candidate is placeable before Keep');
  }
  assert.ok(catalogReads() > beforeFlipReads, 'successful Flip generation invalidates the hidden Arrange catalog');
  const beforeClosestReads = catalogReads();
  await workbench.getByRole('button', { name: 'B', exact: true }).click();
  await workbench.getByText('Marked variant B as closest.', { exact: true }).waitFor();
  assert.equal(catalogReads(), beforeClosestReads, 'a closest-only decision does not claim a source catalog mutation');
  const keptRefresh = page.waitForResponse(response => response.url() === `${origin}/control/v1/songs/${songArrange}/preview-sets` && response.request().method() === 'GET');
  await workbench.getByRole('button', { name: 'Keep this variant', exact: true }).click();
  await keptRefresh;
  await workbench.getByText('Variant B kept as a derived asset. Sibling variants remain available.', { exact: true }).waitFor();
  assert.ok(catalogReads() > beforeClosestReads, 'Keep invalidates the hidden Arrange catalog');
  const keptCandidate = flipSet.candidates.find(candidate => candidate.slot === 'B');
  assert.equal(flipSet.keptCandidateId, keptCandidate.id);
  assert.equal(await sourceSelection.locator('option[value^="flip:"]').count(), 3, 'keeping retains every candidate as an independent source');
  await openArrange();
  await assertCatalogDraftRetained(`region:${literalRegionId}`);
  await arrangementPanel.getByRole('button', { name: 'Undo last edit', exact: true }).first().click();
  await arrangementPanel.getByText('Undid the last unsaved arrangement edit.', { exact: true }).waitFor();
  assert.equal(await arrangementPanel.getByRole('region', { name: 'Catalog refresh draft lane track', exact: true }).count(), 0, 'Undo retained through every source mutation restores the prior draft without the added lane');
  assert.equal(await originalLane.getByRole('spinbutton', { name: 'Timeline start frame', exact: true }).inputValue(), '3600', 'Undo of the added track retains the earlier unsaved placement');
  assert.equal(await literalOption.count(), 1, 'draft Undo does not roll back the refreshed source catalog');
  assert.equal(await sourceSelection.locator('option[value^="flip:"]').count(), 3, 'draft Undo retains newly generated sources');
  assert.equal(revisionPosts(songArrange).length, catalogBeforePosts, 'draft Undo does not write a saved Plan revision');
  await addArrangementTrack('Catalog refresh draft lane');
  draftTrackId = await arrangementPanel.getByRole('combobox', { name: 'Destination track', exact: true }).inputValue();
  await arrangementPanel.getByRole('button', { name: 'Place audio', exact: true }).click();
  await arrangementPanel.getByText(/Placed Offline revised exact sample on Catalog refresh draft lane/).waitFor();
  await sourceSelection.selectOption(`flip:${keptCandidate.id}`);
  await arrangementPanel.locator('.source-details').getByText(keptCandidate.asset.id, { exact: true }).waitFor();
  await arrangementPanel.getByRole('spinbutton', { name: 'Place at timeline frame', exact: true }).fill('42000');
  await arrangementPanel.getByRole('button', { name: 'Place audio', exact: true }).click();
  await arrangementPanel.getByText(/Placed Flip B.*on Catalog refresh draft lane/).waitFor();
  assert.equal(revisionPosts(songArrange).length, catalogBeforePosts, 'upload, region edits, Flip and placements need one later explicit arrangement save');
  await saveArrangement();
  const catalogSaved = structuredClone(plans.get(songArrange).currentRevision.document);
  assert.equal(revisionPosts(songArrange).length, catalogBeforePosts + 1);
  assert.deepEqual(withoutArrangement(catalogSaved), withoutArrangement(catalogBefore.document), 'source refresh and final explicit save retain all non-arrangement Plan fields');
  assert.deepEqual(catalogSaved.arrangement.grid, catalogBefore.document.arrangement.grid);
  assert.deepEqual(catalogSaved.arrangement.clips[0], { ...catalogBefore.document.arrangement.clips[0], timelineStartFrame: 3600 }, 'the original unsaved edit survives every source mutation');
  const literalClip = catalogSaved.arrangement.clips.find(clip => clip.source.audioRegionId === literalRegionId);
  assert.deepEqual(literalClip.source, { assetId: sourceAssetId, sha256: uploadedSource.asset.sha256, sampleRateHz: 48000, startSample: 2400, endSample: 36000, audioRegionId: literalRegionId }, 'placed literal sample retains the refreshed exact asset, region, hash, rate and sample range');
  assert.equal(literalClip.timelineStartFrame, 7200);
  assert.equal(literalClip.playbackRate, 1, 'declared sample metadata never infers time-stretch');
  const flipClip = catalogSaved.arrangement.clips.find(clip => clip.source.flipCandidateId === keptCandidate.id);
  assert.deepEqual(flipClip.source, { assetId: keptCandidate.asset.id, sha256: keptCandidate.asset.sha256, sampleRateHz: 48000, startSample: 0, endSample: 36000, audioRegionId: flipRegionId, flipCandidateId: keptCandidate.id }, 'placed Flip preserves independent derived asset and candidate lineage');
  assert.equal(flipClip.timelineStartFrame, 42000);
  assert.equal(catalogSaved.arrangement.tracks.find(track => track.id === draftTrackId).name, 'Catalog refresh draft lane');
  assert.equal(await page.evaluate(() => performance.timeOrigin), documentTimeOrigin);
  assert.deepEqual(workbenches.get(songArrange).assets.find(item => item.asset.id === sourceAssetId), uploadedSource, 'original source remains immutable');
  arrangementEvidence.push({ case: 'mounted-source-catalog-invalidation', songId: songArrange, sourceAssetId, literalRegionId, originalUploadSha256: uploadedSource.asset.sha256, originalUploadBytes: sourceBytes.length, literalMetadata: { sampleType: 'one_shot', tempoBpm: 101.25, musicalKey: 'D minor' }, literalClip, flipClip, keptCandidateId: keptCandidate.id, hiddenCatalogUpdatedBeforeActivation: true, arrangementDraftRetained: true, draftUndoRestored: true, documentReloaded: false, rejectedMutationChangedCatalog: false, closestOnlyChangedCatalog: false });
  await arrangementPanel.screenshot({ path: path.join(output, 'source-catalog-refresh.png') });
  console.log('PASS offline Chromium: mounted Arrange catalog refresh after original upload, literal create/edit, Flip generation/Keep; rejected mutation and closest-only do not invalidate; dirty draft and exact source identity retained without reload');

  await nav.getByText('More tools', { exact: true }).click(); await clickNav('Browser archive');
  await page.getByText('Offline original recording', { exact: true }).waitFor(); await page.getByText('Do not replace these words', { exact: true }).waitFor();
  const snapshot = () => page.evaluate(async () => { const req = indexedDB.open('service-road-library', 2); const db = await new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = rej; }); const all = store => new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = rej; }); const tracks = await all('tracks'), lyrics = await all('lyrics'); const audio = await Promise.all(tracks.map(async track => [track.id, await track.audio.text()])); db.close(); return { tracks: tracks.map(({ audio, ...rest }) => rest), audio, lyrics, abc: localStorage.getItem('service-road-score-abc') }; });
  const archiveBefore = await snapshot();
  await page.getByRole('link', { name: 'Historical recordings & recovery' }).click(); await page.getByRole('heading', { name: 'Saved recordings and recovery', exact: true }).waitFor();
  await page.getByText(/No generation is visible yet/).waitFor();
  assert.equal(requests.filter(r => r.method === 'POST' && r.path === '/control/v1/generations').length, 0);
  assert.equal(await page.getByRole('button', { name: 'Submit durable generation', exact: true }).count(), 0);
  const originalRawEnvelope = await page.evaluate(() => JSON.parse(localStorage.getItem('service-road-control-pending-generation-v1')));
  await page.getByRole('button', { name: 'Explicitly retry original request', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: /fetch|Failed|network/i }).waitFor();
  const beforeRawReload = requests.length;
  await page.reload(); await page.getByText('running', { exact: true }).first().waitFor();
  assert.equal(requests.filter(r => r.method === 'POST' && r.path === '/control/v1/generations').length, 1);
  const rawRequest = requests.find(r => r.method === 'POST' && r.path === '/control/v1/generations');
  assert.deepEqual(rawRequest.body, originalRawEnvelope.payload, 'explicit raw retry preserves the full original request');
  assert.equal(rawRequest.idempotencyKey, originalRawEnvelope.idempotencyKey);
  assert.ok(requests.slice(beforeRawReload).some(r => r.method === 'GET' && r.path === `/control/v1/generations/${originalRawEnvelope.clientGenerationId}`), 'reload reads the same saved raw generation identity');
  assert.deepEqual(await snapshot(), archiveBefore);
  console.log('PASS offline Chromium: raw boot GET-only, explicit same-request retry, lost ack recovery, archive unchanged');
  await page.goto(`${origin}/#/development`); await page.getByRole('heading', { name: 'Development tools are unavailable in this build' }).waitFor();
  await page.goBack(); await page.getByRole('heading', { name: 'Saved recordings and recovery' }).waitFor(); await page.goForward(); await page.getByRole('heading', { name: 'Development tools are unavailable in this build' }).waitFor();
  assert.deepEqual(blocked, []); assert.deepEqual(pageErrors, []); assert.deepEqual(mockErrors, []);
  await mkdir(output, { recursive: true }); await page.screenshot({ path: path.join(output, 'production-development-gate.png'), fullPage: true });
  console.log(`PASS offline Chromium: production developer gate, Back/Forward, zero direct-renderer/external requests, zero page errors. Screenshot: ${output}`);
  completed = true;
} finally {
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'offline-evidence.json'), JSON.stringify({ evidenceType: 'Real Chromium against production build with offline mock control API; not live SQL/cloud/GPU acceptance', completed, requests, blocked, pageErrors, mockErrors, themeEvidence, arrangementEvidence, harmonyEvidence }, null, 2));
  if (testPage) await testPage.screenshot({ path: path.join(output, 'last-screen.png'), fullPage: true }).catch(() => {});
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
