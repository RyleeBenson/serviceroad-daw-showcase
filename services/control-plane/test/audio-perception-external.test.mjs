import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { externalQualificationFixture } from './fixtures/audio-perception-external-fixture.mjs';
import { verifyExternalQualification, qualificationImportId } from '../src/audio-perception-external-verifier.mjs';
import { createExternalQualificationImporter } from '../src/audio-perception-external-import.mjs';
import { dispatchExternalAudioPerceptionRoute as route } from '../src/audio-perception-external-api.mjs';
import { dispatchPhaseARoute } from '../src/phase-a-api.mjs';
import { createCompositionEvidenceStore } from '../src/composition-evidence-store.mjs';
import { musicalReferenceContext } from '../src/music-reference-context.mjs';
import { productionReferenceIndex } from '../src/production-decision.mjs';
import { stableUuid, stableJson, sha256Hex } from '../src/domain.mjs';
import { validateAudioObservationSet, audioObservationSetHash } from '../src/audio-perception-contract.mjs';

const baseRevisionId = stableUuid('external-fixture-current-revision');
function verify(f, extra = {}) { return verifyExternalQualification({ manifest: f.manifest, files: f.files, originalBytes: f.originalBytes, snapshot: f.reference, baseRevisionId, importedAt: f.importedAt, ...extra }); }
function reseal(f) { Object.assign(f, f.seal()); return f; }
function deferred() { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; }
async function until(fn) { for (let i = 0; i < 100; i++) { if (await fn()) return; await delay(10); } assert.fail('Fixture condition not reached'); }

test('synthetic external contract preserves external identity, new import association, source offsets, omissions and uncertainty', () => {
  const f = externalQualificationFixture({ startSample: 24000 }), result = verify(f), set = result.observationSet;
  assert.equal(set.schemaVersion, 2); assert.equal(set.execution.origin, 'external_qualification'); assert.equal(set.execution.attemptId, f.externalAttemptId); assert.equal(set.execution.baseRevisionId, null);
  assert.equal(set.execution.importAssociation.sourceReferenceId, f.reference.id); assert.equal(set.execution.importAssociation.baseRevisionId, baseRevisionId); assert.equal(set.execution.importAssociation.providerDispatchOccurred, false);
  assert.equal(set.execution.startedAt, f.values['call-receipt.json'].startedAt); assert.equal(set.execution.finishedAt, f.values['call-receipt.json'].finishedAt); assert.equal(set.execution.importAssociation.importedAt, f.importedAt);
  assert.equal(set.observations[0].sourceTimeEstimate.startSeconds, 1); assert.equal(set.observations[0].sourceTimeEstimate.endSeconds, 4.5); assert.equal(set.coverage.uncoveredWindows[0].startSeconds, 4.5);
  assert.equal(set.review.state, 'needs_review'); assert.equal(set.qualification, 'external_fixture_unqualified'); assert.equal(set.claims.audioBytesSubmittedToProvider, false); assert.equal(set.claims.waveformActuallyConsumed, false); assert.equal(set.claims.exactNotesRecovered, false); assert.equal(set.components[0].roleStatus, 'proposed_not_owner_intent');
  assert.deepEqual(result.receipt.unsubmittedSourceRanges, f.values['preparation.json'].unsubmittedSourceRanges);
  const changed = structuredClone(set); changed.execution.transport = 'injected-offline'; changed.contentHash = audioObservationSetHash(changed); assert.throws(() => validateAudioObservationSet(changed), /execution boundary/);
});

test('every private file hash, original bytes, crop mapping and usage hash are independently checked', () => {
  for (const name of Object.keys(externalQualificationFixture().files)) {
    const f = externalQualificationFixture(); f.files[name] = Buffer.concat([f.files[name], Buffer.from(' ')]); assert.throws(() => verify(f), /server-reviewed pin/);
  }
  const f = externalQualificationFixture(), changed = Buffer.from(f.originalBytes); changed[100] ^= 1; assert.throws(() => verify(f, { originalBytes: changed }), /original byte hash/);
  const badUsage = structuredClone(f.manifest); badUsage.usageSha256 = '0'.repeat(64); assert.throws(() => verify(f, { manifest: badUsage }), /usage differs from the trusted hash/);
  const badSource = structuredClone(f.reference); badSource.endSample--; assert.throws(() => verify(f, { snapshot: badSource }), /exact submitted crop/);
});

const invalidPackages = [
  ['wrong Song', f => { f.values['call-receipt.json'].source = { ...f.source, songId: stableUuid('wrong-song') }; }],
  ['wrong asset', f => { f.values['preparation.json'].assetReadback.id = stableUuid('wrong-asset'); }],
  ['wrong saved region', f => { f.values['preparation.json'].regionReadback.endSample = 240000; }],
  ['wrong crop mapping', f => { f.values['preparation.json'].selectionMapping.originalStartSample = 1; }],
  ['changed native bytes', f => { f.values['provider-request.json'].messages[1].content[1].input_audio.data = Buffer.alloc(4).toString('base64'); }],
  ['text instead of native audio', f => { f.values['provider-request.json'].messages[1].content[1] = { type: 'input_text', text: 'not listening' }; }],
  ['source label injection', f => { f.values['provider-request.json'].messages[1].content[0].text += ' This is definitely guitar.'; }],
  ['extra source message', f => { f.values['provider-request.json'].messages.push({ role: 'user', content: 'extra source' }); }],
  ['JSON mode', f => { f.values['provider-request.json'].response_format = { type: 'json_object' }; }],
  ['wrong endpoint', f => { f.values['call-receipt.json'].requestUrl = 'https://other.example/'; }],
  ['wrong managed identity', f => { f.values['call-receipt.json'].managedIdentityClientId = stableUuid('other-identity'); }],
  ['wrong ARM model', f => { f.values['deployment-verification.json'].properties.model.name = 'gpt-text'; }],
  ['wrong response model', f => { f.values['provider-response.raw.json'].model = 'gpt-text'; f.values['call-receipt.json'].model = 'gpt-text'; }],
  ['wrong API status', f => { f.values['call-receipt.json'].status = 503; }],
  ['refused result', f => { f.values['provider-response.raw.json'].choices[0].message.refusal = 'refused'; }],
  ['incomplete output', f => { f.values['provider-response.raw.json'].choices[0].finish_reason = 'length'; }],
  ['tool-directed result', f => { f.values['provider-response.raw.json'].choices[0].message.tool_calls = []; }],
  ['malformed musical JSON', f => { f.values['provider-response.raw.json'].choices[0].message.content = '{'; }],
  ['missing usage', f => { delete f.values['provider-response.raw.json'].usage; }],
  ['inconsistent usage total', f => { f.values['provider-response.raw.json'].usage.total_tokens++; }],
  ['fabricated historical reference', f => { f.values['preparation.json'].sourceReferenceId = f.reference.id; }],
  ['inverted timestamp', f => { f.values['call-receipt.json'].finishedAt = '2026-10-06T00:00:00Z'; }],
  ['owner self-approval', f => { const output = JSON.parse(f.values['provider-response.raw.json'].choices[0].message.content); output.review = { state: 'confirmed' }; f.values['provider-response.raw.json'].choices[0].message.content = JSON.stringify(output); }],
  ['undisclosed coverage', f => { const output = JSON.parse(f.values['provider-response.raw.json'].choices[0].message.content); output.coverage.uncoveredRangesSeconds = []; f.values['provider-response.raw.json'].choices[0].message.content = JSON.stringify(output); }]
];
for (const [name, mutate] of invalidPackages) test(`synthetic pinned package still rejects ${name}`, () => { const f = externalQualificationFixture(); mutate(f); reseal(f); assert.throws(() => verify(f)); });

async function setup(t, { pending, failSave, failCompletion = false, fixture = externalQualificationFixture() } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'external-listener-test-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const evidence = createCompositionEvidenceStore({ namespace: 'perception-provider-evidence', rootDirectory: directory, historicalReader: null, production: false });
  let refs = [], revision = baseRevisionId, saves = 0, replaceCalls = 0, reads = 0, fail = true;
  const repo = { listMusicReferences: async () => structuredClone(refs), saveMusicReference: async ({ snapshot }) => { const reference = { ...snapshot, id: fixture.reference.id, contentHash: sha256Hex(stableJson(snapshot)) }; refs.push(reference); return reference; }, replaceMusicReferenceAndRebindPlan: async args => {
    replaceCalls++;
    if (args.baseRevisionId !== revision) return { stale: true };
    const at = refs.findIndex(ref => ref.id === args.supersedesReferenceId); assert.ok(at >= 0); assert.equal(args.expectedReferenceContentHash, refs[at].contentHash);
    if (fail && failSave === 'before') { fail = false; throw new Error('Before SQL save'); }
    const reference = { ...args.snapshot, id: stableUuid(`saved-external-${++saves}`), contentHash: sha256Hex(stableJson(args.snapshot)) }; refs[at] = reference; revision = stableUuid(`external-revision-${saves}`);
    if (fail && failSave === 'after') { fail = false; throw new Error('Lost SQL acknowledgement'); }
    return { reference, plan: { currentRevision: { id: revision, document: { musicalPlan: { referenceUses: [{ referenceId: reference.id }] } } } } };
  } };
  const deps = { repo, asset: async () => fixture.original, linked: async () => true, song: async () => ({ id: fixture.source.songId }), plan: async () => ({ currentRevision: { id: revision } }), readSource: async () => fixture.originalBytes, workbench: async () => ({ regions: [], assets: [{ asset: fixture.original, sampleCount: 288000, decodeSampleRateHz: 48000 }] }) };
  const intake = await dispatchPhaseARoute({ method: 'POST', pathname: `/v1/songs/${fixture.source.songId}/references`, body: { kind: 'audio', assetId: fixture.original.id, startSample: fixture.source.startSample, endSample: fixture.source.endSample, intendedRole: 'Source evidence for this Song; destination stays unresolved', observations: 'Owner note preserved separately' } }, deps);
  assert.equal(intake.status, 201); fixture.reference = intake.body.reference;
  const importerOptions = { ...deps, trustRegistry: [fixture.manifest], readEvidence: async (_attempt, name) => { reads++; if (pending) await pending.promise; return fixture.files[name]; }, now: () => fixture.importedAt, store: failCompletion ? { ...evidence, append: async request => { if (request.eventType === 'completed') throw new Error('Completion storage interrupted'); return evidence.append(request); } } : evidence };
  const imports = createExternalQualificationImporter(importerOptions);
  const routeDeps = { song: deps.song, imports };
  const request = { method: 'POST', pathname: `/v1/songs/${fixture.source.songId}/references/${fixture.reference.id}/perception-imports`, body: { baseRevisionId, contentHash: fixture.reference.contentHash, externalAttemptId: fixture.externalAttemptId } };
  const args = { songId: fixture.source.songId, receiptId: qualificationImportId(fixture.source.songId, fixture.manifest) };
  return { fixture, evidence, deps, importerOptions, routeDeps, imports, request, args, get refs() { return refs; }, get saves() { return saves; }, get replaceCalls() { return replaceCalls; }, get reads() { return reads; }, bumpRevision() { revision = stableUuid('external-late-revision'); }, changeReference() { refs[0] = { ...refs[0], contentHash: 'f'.repeat(64) }; } };
}

test('normal immutable intake → private external import → one reference replacement/rebind → mixed planner context and replay', async t => {
  const f = await setup(t), original = structuredClone(f.fixture.reference), result = await route(f.request, f.routeDeps);
  assert.equal(result.status, 201); assert.equal(f.saves, 1); assert.equal(result.body.reference.reviewState, 'needs_review'); assert.equal(result.body.reference.observations, original.observations); assert.equal(result.body.reference.sha256, original.sha256);
  assert.equal(result.body.importReceipt.providerDispatchOccurred, false); assert.equal(result.body.reference.provenance.perceptionAttemptId, undefined);
  const context = musicalReferenceContext(f.refs); assert.equal(context[0].audioObservationSet.qualification, 'external_fixture_unqualified'); assert.equal(context[0].ownerGuidanceEvidence[0].kind, 'owner_supplied_guidance'); assert.equal(context[0].audioObservationSet.reviewState, 'needs_review');
  const notesBody = { kind: 'notes', songId: f.fixture.source.songId, text: 'No percussion; leave the MIDI idea unused.', sha256: sha256Hex('notes') }, notes = { ...notesBody, id: stableUuid('notes-reference'), contentHash: sha256Hex(stableJson(notesBody)) };
  const midiBody = { kind: 'midi', songId: f.fixture.source.songId, sha256: sha256Hex('midi'), symbolic: { events: [] } }, midi = { ...midiBody, id: stableUuid('midi-reference'), contentHash: sha256Hex(stableJson(midiBody)) };
  const mixed = [...f.refs, notes, midi]; productionReferenceIndex(mixed, f.fixture.source.songId); const musical = musicalReferenceContext(mixed); assert.equal(musical[1].audioObservationSet, undefined); assert.equal(musical[2].audioObservationSet, undefined);
  const rawText = stableJson(result.body); assert.ok(!rawText.includes('SYNTHETIC FIXTURE. Describe')); assert.ok(!rawText.includes(f.fixture.crop.toString('base64').slice(0, 300)));
  const again = await route(f.request, f.routeDeps); assert.equal(again.status, 200); assert.equal(again.body.reused, true); assert.equal(f.saves, 1); assert.equal(f.reads, 7); assert.equal(f.replaceCalls, 1);
  assert.equal(result.body.plan.currentRevision.document.musicalPlan.referenceUses[0].referenceId, result.body.reference.id);
  await assert.rejects(route({ ...f.request, body: { ...f.request.body, contentHash: '0'.repeat(64) } }, f.routeDeps), error => error.code === 'external_import_conflict');
});

test('default registry is disabled and client qualification/owner/provider claims never grant trust', async t => {
  const f = await setup(t);
  await assert.rejects(route(f.request, { song: f.deps.song }), error => error.code === 'external_receipt_import_disabled');
  for (const field of ['evidenceClass', 'ownerApproved', 'providerOutput', 'providerDispatchOccurred', 'requestUrl', 'trustRegistry', 'files']) await assert.rejects(route({ ...f.request, body: { ...f.request.body, [field]: true } }, f.routeDeps), error => error.code === 'invalid_external_import');
  await assert.rejects(route({ ...f.request, body: { ...f.request.body, externalAttemptId: stableUuid('untrusted-attempt') } }, f.routeDeps), error => error.code === 'external_receipt_untrusted');
  assert.equal(f.reads, 0); assert.equal(f.saves, 0);
});
for (const failSave of ['before', 'after']) test(`external import recovers ${failSave}-commit acknowledgement failure without source redispatch or duplicate attachment`, async t => {
  const f = await setup(t, { failSave });
  if (failSave === 'before') await assert.rejects(route(f.request, f.routeDeps), /Before SQL/); else assert.equal((await route(f.request, f.routeDeps)).status, 200);
  const result = await route(f.request, f.routeDeps); assert.ok([200, 201].includes(result.status)); assert.equal(f.saves, 1); assert.equal(f.reads, 7);
});
test('retained raw bytes recover completion after restart without rereading external package', async t => {
  const f = await setup(t, { failCompletion: true }); await assert.rejects(route(f.request, f.routeDeps), /Completion storage/);
  assert.equal((await f.imports.read(f.args)).status, 'response_saved');
  const imports = createExternalQualificationImporter({ ...f.importerOptions, store: f.evidence, readEvidence: async () => assert.fail('Recovery must use retained bytes') });
  const result = await route({ method: 'POST', pathname: `${f.request.pathname}/${f.args.receiptId}/recover` }, { ...f.routeDeps, imports }); assert.equal(result.status, 201); assert.equal(f.saves, 1);
});
test('raw provider bytes are private and retained before malformed musical response validation', async t => {
  const fixture = externalQualificationFixture(); fixture.values['provider-response.raw.json'].choices[0].message.content = 'invalid JSON'; reseal(fixture);
  const f = await setup(t, { fixture }), result = await route(f.request, f.routeDeps); assert.equal(result.status, 202); assert.equal(result.body.importReceipt.status, 'validation_failed'); assert.equal(f.saves, 0);
  const raw = await f.evidence.readEvent({ runId: f.args.songId, attemptId: f.args.receiptId, eventType: 'raw_response' }); assert.equal(Buffer.from(raw.payload.files['provider-response.raw.json'], 'base64').toString(), fixture.files['provider-response.raw.json'].toString());
});
for (const change of ['revision', 'reference']) test(`late external result cannot replace changed ${change}`, async t => {
  const pending = deferred(), f = await setup(t, { pending }), running = route(f.request, f.routeDeps); await until(() => f.reads > 0);
  change === 'revision' ? f.bumpRevision() : f.changeReference(); pending.resolve(); const result = await running; assert.equal(result.status, 409); assert.equal(result.body.stale, true); assert.equal(f.saves, 0); assert.equal(result.body.importReceipt.status, 'completed');
});
test('cancel-before-admission persists across recovery and cannot attach a late candidate', async t => {
  const pending = deferred(), f = await setup(t, { pending }), running = route(f.request, f.routeDeps); await until(() => f.reads > 0);
  const cancelled = await route({ method: 'POST', pathname: `${f.request.pathname}/${f.args.receiptId}/cancel` }, f.routeDeps); assert.equal(cancelled.body.importReceipt.status, 'cancelled'); pending.resolve(); const late = await running; assert.equal(late.status, 202); assert.equal(late.body.importReceipt.status, 'cancelled'); assert.equal(f.saves, 0);
  const recover = await route({ method: 'POST', pathname: `${f.request.pathname}/${f.args.receiptId}/recover` }, f.routeDeps); assert.equal(recover.status, 202); assert.equal(f.saves, 0);
});
test('completed admission wins cancellation and repeat recovery returns the same reference', async t => {
  const f = await setup(t); await route(f.request, f.routeDeps);
  const cancelled = await route({ method: 'POST', pathname: `${f.request.pathname}/${f.args.receiptId}/cancel` }, f.routeDeps); assert.equal(cancelled.body.importReceipt.cancellationUnavailable, true); assert.match(cancelled.body.importReceipt.message, /reviewed or corrected/); assert.doesNotMatch(cancelled.body.importReceipt.message, /Undo/);
  const recovered = await route({ method: 'POST', pathname: `${f.request.pathname}/${f.args.receiptId}/recover` }, f.routeDeps); assert.equal(recovered.status, 200); assert.equal(f.saves, 1);
});
test('wrong source linkage blocks import and wrong reference cannot recover it', async t => {
  const f = await setup(t), imports = createExternalQualificationImporter({ ...f.importerOptions, linked: async () => false });
  await assert.rejects(route(f.request, { ...f.routeDeps, imports }), error => error.code === 'external_source_changed'); assert.equal(f.saves, 0);
  await assert.rejects(route({ method: 'GET', pathname: `/v1/songs/${f.args.songId}/references/${stableUuid('wrong-reference')}/perception-imports/${f.args.receiptId}` }, f.routeDeps), error => error.code === 'external_import_identity_mismatch');
});
test('concurrent identical imports share one durable association and one reference replacement', async t => {
  const f = await setup(t), results = await Promise.all([route(f.request, f.routeDeps), route(f.request, f.routeDeps)]);
  assert.equal(f.saves, 1); assert.ok(results.every(result => [200, 201].includes(result.status)));
  assert.equal(results[0].body.reference.id, results[1].body.reference.id);
});
test('complete usage with zero audio tokens cannot claim native request acceptance', () => {
  const f = externalQualificationFixture(), usage = f.values['provider-response.raw.json'].usage;
  usage.prompt_tokens_details.audio_tokens = 0; usage.prompt_tokens_details.text_tokens = usage.prompt_tokens; reseal(f);
  assert.throws(() => verify(f), /native audio\/text usage/);
});
test('server trust registry is immutable per importer and cannot be changed by caller mutation', async t => {
  const f = await setup(t); f.fixture.manifest.evidenceClass = 'reviewed_real_provider';
  const result = await route(f.request, f.routeDeps); assert.equal(result.body.importReceipt.observationSet.qualification, 'external_fixture_unqualified'); assert.equal(result.body.importReceipt.observationSet.claims.audioBytesSubmittedToProvider, false);
});
