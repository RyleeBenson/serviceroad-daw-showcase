import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAudioTranscriptionProvider, parseAudioTranscriptionResponse } from '../src/audio-transcription-provider.mjs';
import { AUTHOR_TRANSCRIPTION_MODEL as model, AUTHOR_TRANSCRIPTION_PROTOCOL as protocol } from '../src/audio-transcription-author-response.mjs';
const sha = b => createHash('sha256').update(b).digest('hex');
const abc = 'X:1\nM:4/4\nL:1/4\nQ:1/4=60\nV:Vocal\nV:Ins\nK:C\nV:Vocal\nC4|\nV:Ins\nZ|\n';
const artifact = (path, value) => { const b = Buffer.from(value); return { path, bytes: b.length, sha256: sha(b), base64: b.toString('base64') }; };
const config = { enabled: true, protocol, endpointBaseUrl: 'http://127.0.0.1:1', modelId: model.repository, runtimeCommit: 'a'.repeat(40), deploymentDigest: `sha256:${'b'.repeat(64)}`, modelRepository: model.repository, modelRevision: model.revision, modelSha256: model.sha256, inlineWavQualified: true, licenseStatus: 'cleared-for-intended-use' };
function input() {
  const b = Buffer.alloc(44 + 96000 * 2); b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(b.length - 44, 40);
  return { wavBytes: b, receipt: { prepared: { sha256: sha(b), bytes: b.length, sampleCount: '96000', sampleRateHz: 24000, channels: 1, format: 'wav-pcm-s16le' }, losses: [] } };
}
function response(prepared = input()) {
  return { schemaVersion: 1, protocol,
    preparedWav: { ...prepared.receipt.prepared, durationSeconds: 4, selectionSeconds: [0, 4] },
    model: { ...model, codeRevision: model.revision, dtype: 'fp32' },
    inference: { outcome: 'complete', mode: 'author', inputBinding: 'exact-prepared-wav', error: null, tokenSaturated: false },
    notation: { status: 'native', originalAbc: abc, candidateAbc: abc, originalError: null, recoveryError: null },
    lossReport: { losses: [], sourceSelectedNotes: 1, projectedSoundingNotes: 1, noteMappingVerified: true, sourceSelectionSeconds: [0, 4], projectionExtentSeconds: 4, notationLeadingQuarterNotes: '0', perNote: [{ sourceId: 'window-0/event-0/note-0', eventIndex:0,noteIndex:0,rawEventIndex:0,pitch:60,track:0,nativeVoice:'Vocal',sourceSubbeat:0,durationSteps:16,estimatedAudioOnsetSeconds:0,stockClippedEndSeconds:4,nativeEndSeconds:4,audibleOverlapSeconds:[0,4],noteGridMatched:true,nativeOnsetQuarters:'0',nativeDurationQuarters:'4',expectedAbcOnsetQuarters:'0',expectedAbcDurationQuarters:'4',boundary:'within_selection' }] },
    artifacts: [artifact('native/score.abc', abc), artifact('native/events.json', JSON.stringify({events:[{time:0,window_index:0,window_start:0,global_subbeat:0,source_subbeat:0,values:{melody:[{pitch:60,track:0,duration_steps:16,end_time:4}]}}]})), artifact('native/tokens.json', JSON.stringify([{window_index:0,start:0,end:4,accept_start:0,accept_end:4,prefix_tokens:0,tokens:[1,2],events:1,accepted_events:1}])), artifact('native/result.json', JSON.stringify({duration_seconds:4,dtype:'fp32',preset:'default',window_seconds:300,events:1,melody_notes:1,vocal_notes:1,instrumental_notes:0,windows:[{tokens:2,events:1,accepted_events:1}],abc_error:null}))],
    qualification: { originalPassed: true, productionQualified: false, ownerAccepted: false }
  };
}
function raw(value) { const b = Buffer.from(JSON.stringify(value)); return { protocol, complete: true, status: 200, bodyBase64: b.toString('base64'), bytes: b.length, bodySha256: sha(b) }; }
function parse(value) { return parseAudioTranscriptionResponse(raw(value), { identity: createAudioTranscriptionProvider(config).identity, preparedInput: input() }); }

test('original-author protocol is separately pinned and preserves exact prepared WAV before response parsing', async () => {
  const prepared = input(); let received, retained;
  const provider = createAudioTranscriptionProvider(config, { fetchImpl: async (url, options) => { received = JSON.parse(options.body); assert.equal(url.pathname, '/v1/tasks/run'); return new Response(JSON.stringify(response(prepared))); } });
  const result = await provider.transcribe({ preparedInput: prepared, onRawResponse: r => { retained = r; } });
  assert.equal(received.model, model.repository); assert.equal(received.request.audio_base64, prepared.wavBytes.toString('base64'));
  assert.equal(result.provider.kind, 'sheetsage2_original_author'); assert.equal(retained.protocol, protocol);
  assert.equal(result.rawAbc, abc); assert.equal(result.outcome.usable, true);
  assert.equal(result.evidence.rawResponse, retained); assert.equal(result.uncertainty.coverage, 'unknown');
  assert.equal(result.evidence.claims.ownerAccepted, false);
});
test('derived notation retains original failure and explicit boundary losses without claiming owner acceptance', () => {
  const value = response(); value.notation = { status: 'derived', originalAbc: null, candidateAbc: abc, originalError: 'Boundary note cannot map', recoveryError: null };
  value.artifacts[0] = artifact('derived/score.abc', abc);
  const native=JSON.parse(Buffer.from(value.artifacts[3].base64,'base64'));native.abc_error=value.notation.originalError;value.artifacts[3]=artifact('native/result.json',JSON.stringify(native));
  value.qualification.originalPassed=false;value.lossReport.projectionExtentSeconds=4.5;value.lossReport.perNote[0].nativeEndSeconds=4.5;value.lossReport.perNote[0].boundary='right_censored';
  value.lossReport.losses.push({ sourceId:'window-0/event-0/note-0',audibleEndSeconds:4,symbolicEndSeconds:4.5,code: 'right_censored_terminal_note', message: 'Predicted note tail has no selected-audio evidence.' });
  const result = parse(value);
  assert.equal(result.outcome.notation, 'derived'); assert.equal(result.evidence.notation.originalAbc, null);
  assert.equal(result.evidence.notation.originalError, 'Boundary note cannot map');
  assert.ok(result.uncertainty.warnings.includes('derived_symbolic_projection_requires_review'));
  assert.ok(result.uncertainty.warnings.some(x => x.code === 'right_censored_terminal_note'));
});
test('known completed inference with failed notation remains a saved unusable result rather than an uncertain request', () => {
  const value = response(); value.notation = { status: 'failed', originalAbc: null, candidateAbc: null, originalError: 'Unrepresentable overlap', recoveryError: 'No loss-free projection' }; value.artifacts.shift();const native=JSON.parse(Buffer.from(value.artifacts[2].base64,'base64'));native.abc_error=value.notation.originalError;value.artifacts[2]=artifact('native/result.json',JSON.stringify(native));
  value.qualification.originalPassed=false;const result = parse(value);
  assert.equal(result.rawAbc, null); assert.deepEqual(result.outcome, { inference: 'complete', notation: 'failed', import:'not_available',usable: false, originalAbcAvailable: false });
  value.inference.outcome = 'failed'; value.inference.error = { code: 'model_failed', message: 'Known provider failure' }; value.artifacts = [];
  assert.equal(parse(value).outcome.inference, 'failed');
});
test('wrong model/precision/input identity and recorded fixtures cannot qualify as original-author live responses', () => {
  for (const change of [
    v => { v.model.revision = 'c'.repeat(40); }, v => { v.model.parentRevision = 'c'.repeat(40); }, v => { v.model.dtype = 'bf16'; },
    v => { v.preparedWav.sha256 = 'c'.repeat(64); }, v => { v.preparedWav.sampleCount = '96001'; }, v => { v.preparedWav.selectionSeconds = [0, 3]; },
    v => { v.inference.mode = 'recorded-fixture'; }, v => { v.inference.inputBinding = 'unverified-recorded-fixture'; },
    v => { v.inference.inferencePerformed = false; }, v => { v.inference.recordedSourceSha256 = 'c'.repeat(64); }, v => { v.protocol = 'audio-cpp-sheetsage2-task-run-v1'; }
  ]) { const value = response(); change(value); assert.throws(() => parse(value), error => error.code === 'TRANSCRIPTION_AUTHOR_RESPONSE_INVALID'); }
  assert.throws(() => createAudioTranscriptionProvider({ ...config, modelId: 'other-model' }), /pinned model/);
  assert.throws(() => createAudioTranscriptionProvider({ ...config, limits: { maxTokens: 100 } }), /5120-token/);
});
test('artifact identities and complete native evidence are checked before accepting a candidate', () => {
  for (const change of [
    v => { v.artifacts.push(v.artifacts[0]); }, v => { v.artifacts[0].path = 'native/../score.abc'; }, v => { v.artifacts[0].base64 = 'YQ=='; },
    v => { v.artifacts.pop(); }, v => { v.notation.candidateAbc += 'different'; }, v => { v.notation.status = 'failed'; }
  ]) { const value = response(); change(value); assert.throws(() => parse(value)); }
});
test('pitch/onset/duration and note count must independently match parsed ABC', () => {
  for (const change of [
    v => { v.lossReport.perNote[0].pitch = 61; }, v => { v.lossReport.perNote[0].expectedAbcOnsetQuarters = '1'; },
    v => { v.lossReport.perNote[0].expectedAbcDurationQuarters = '3'; }, v => { v.lossReport.perNote[0].expectedAbcDurationQuarters = '0'; },
    v => { v.lossReport.noteMappingVerified = false; }, v => { v.lossReport.sourceSelectedNotes = 2; },
    v => { v.lossReport.perNote.push(v.lossReport.perNote[0]); v.lossReport.sourceSelectedNotes = 2; v.lossReport.projectedSoundingNotes = 2; }
  ]) { const value = response(); change(value); assert.throws(() => parse(value)); }
});
test('token saturation stays explicit and evidence is not automatically retried or promoted', () => {
  const value = response(); value.inference.tokenSaturated = true;value.qualification.originalPassed=false;
  const window=JSON.parse(Buffer.from(value.artifacts[2].base64,'base64'));window[0].tokens=Array(5120).fill(1);value.artifacts[2]=artifact('native/tokens.json',JSON.stringify(window));
  const summary=JSON.parse(Buffer.from(value.artifacts[3].base64,'base64'));summary.windows[0].tokens=5120;value.artifacts[3]=artifact('native/result.json',JSON.stringify(summary));
  const result = parse(value);
  assert.ok(result.uncertainty.warnings.includes('possible_token_truncation'));
  assert.equal(result.uncertainty.reviewRequired, true); assert.equal(result.evidence.claims.liveMusicalQualification, false);
});
test('usable notation cannot invent lineage over empty native events or erase the original failure', () => {
  for (const change of [
    v=>{v.artifacts[1]=artifact('native/events.json','{"events":[]}');},
    v=>{v.lossReport.perNote[0].eventIndex=999;},
    v=>{v.lossReport.perNote[0].noteGridMatched=false;},
    v=>{v.notation.originalError='Failure missing from retained result';},
    v=>{v.qualification.ownerAccepted=true;},
    v=>{v.qualification.productionQualified=true;},
    v=>{v.lossReport.losses=[{arbitrary:'no loss description'}];},
    v=>{v.artifacts.push(artifact('reports/loss-report.json','{}'));},
    v=>{v.inference.tokenSaturated=true;}
  ]) {const value=response();change(value);assert.throws(()=>parse(value));}
});
test('changing both ABC and expected timing cannot override retained native symbolic duration', () => {
  const value=response();value.notation.candidateAbc=value.notation.originalAbc=abc.replace('C4|','C2 z2|');
  value.artifacts[0]=artifact('native/score.abc',value.notation.candidateAbc);
  value.lossReport.perNote[0].expectedAbcDurationQuarters='2';
  assert.throws(()=>parse(value),/native durations/);
  value.lossReport.perNote[0].nativeDurationQuarters='2';
  assert.throws(()=>parse(value),/model subbeats/);
});
test('valid author notation outside the importer dialect retains a known completed outcome', () => {
  for(const insert of ['[K:C]C4|','[M:4/4]C4|']){
    const value=response();value.notation.candidateAbc=value.notation.originalAbc=abc.replace('C4|',insert);
    value.artifacts[0]=artifact('native/score.abc',value.notation.candidateAbc);
    const result=parse(value);
    assert.equal(result.rawAbc,value.notation.candidateAbc);
    assert.equal(result.outcome.inference,'complete');assert.equal(result.outcome.import,'unsupported');assert.equal(result.outcome.usable,false);
    assert.equal(result.evidence.claims.applicationNoteMappingVerified,false);
    assert.ok(result.uncertainty.warnings.some(w=>w.code==='application_abc_import_unsupported'));
  }
});
test('selected-event identity remains separate from the raw filtered event index',()=>{
  const value=response();value.lossReport.perNote[0].rawEventIndex=1;
  const window=JSON.parse(Buffer.from(value.artifacts[2].base64,'base64'));window[0].events=2;value.artifacts[2]=artifact('native/tokens.json',JSON.stringify(window));
  const summary=JSON.parse(Buffer.from(value.artifacts[3].base64,'base64'));summary.windows[0].events=2;value.artifacts[3]=artifact('native/result.json',JSON.stringify(summary));
  assert.equal(parse(value).outcome.usable,true);
});
test('native failure labels and symbolic horizon cannot contradict their source evidence',()=>{
  for(const change of [
    v=>{const s=JSON.parse(Buffer.from(v.artifacts[3].base64,'base64'));s.abc_error=v.notation.originalError='Native exporter failed';v.artifacts[3]=artifact('native/result.json',JSON.stringify(s));},
    v=>{v.lossReport.projectionExtentSeconds=1;},
    v=>{v.lossReport.perNote[0].nativeEndSeconds=999;v.lossReport.perNote[0].boundary='right_censored';},
    v=>{v.lossReport.perNote[0].nativeEndSeconds=4.5;v.lossReport.perNote[0].boundary='right_censored';v.lossReport.projectionExtentSeconds=4.5;},
    v=>{v.lossReport.notationLeadingQuarterNotes='2';}
  ]){const value=response();change(value);assert.throws(()=>parse(value));}
});
