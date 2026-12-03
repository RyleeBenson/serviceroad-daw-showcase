import test from 'node:test';
import assert from 'node:assert/strict';
import { compileConnectedSong } from '../src/connected-song.mjs';
import { planSectionsFromDraft } from '../src/conversation-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import {
  bridgeConnectedSongToComposition,
  validateConnectedSongComposition,
  CONNECTED_SONG_COMPOSITION_BRIDGE_VERSION
} from '../src/connected-song-composition-bridge.mjs';
import { connectedSongFixture } from './fixtures/connected-song-fixture.mjs';

const planRevisionId = 'dc8738c9-50fe-4db7-bf91-9a5548c10001';
const otherRevisionId = 'dc8738c9-50fe-4db7-bf91-9a5548c10002';
const hash = value => sha256Hex(stableJson(value));

function fixture({ includeKeptPassage = false, change = () => {}, saveArtifact = true } = {}) {
  const value = connectedSongFixture({ includeKeptPassage });
  change(value);
  const { definitions, instances } = planSectionsFromDraft(value.document.conversationDraft);
  value.document.sectionDefinitions = definitions;
  value.document.sectionInstances = instances;
  const artifact = compileConnectedSong(value.song, { draft: value.document.conversationDraft, availableIdeas: value.availableIdeas });
  if (saveArtifact) value.document.conversationDraft.connectedSong = structuredClone(artifact);
  return { ...value, artifact };
}

function bridge(value) {
  return bridgeConnectedSongToComposition({ document: value.document, planRevisionId, connectedSong: value.artifact });
}

function rawSourceEvent(event) {
  return Object.fromEntries([
    'eventId', 'voiceId', 'bar', 'start16th', 'duration16ths', 'kind', 'midi', 'drumName',
    'symbol', 'voicingMidi', 'sourceKind', 'sourceSequenceId', 'sourcePhraseKey', 'sourceEventIndex'
  ].map(key => [key, event[key]]));
}

test('imports every source event and Plan identity into a deterministic unaccepted composition without mutation', () => {
  const value = fixture({ includeKeptPassage: true });
  const originalDocument = stableJson(value.document);
  const originalArtifact = stableJson(value.artifact);
  const composition = bridge(value);
  assert.deepEqual(bridge(value), composition);
  assert.equal(stableJson(value.document), originalDocument);
  assert.equal(stableJson(value.artifact), originalArtifact);
  assert.equal(composition.schemaVersion, 2);
  assert.equal(composition.reviewState, 'draft');
  assert.equal(composition.userAccepted, false);
  assert.equal(composition.barCount, 72);
  assert.deepEqual(composition.sections.map(item => item.sectionInstanceId), value.document.sectionInstances.map(item => item.id));
  assert.deepEqual(composition.sections.map(item => item.sectionDefinitionId), value.document.sectionInstances.map(item => item.sectionDefinitionId));
  assert.deepEqual(composition.score.events.map(rawSourceEvent), value.artifact.score.events);
  assert.deepEqual(composition.score.tracks.map(({ partId, ...track }) => track), value.artifact.score.tracks);
  assert.equal(new Set(composition.score.events.map(event => event.eventId)).size, value.artifact.score.events.length);
  assert.ok(composition.phrases.every(phrase => !Object.hasOwn(phrase, 'events')));
  assert.ok(composition.placements.every(placement => !Object.hasOwn(placement, 'events')));
  assert.equal(Object.hasOwn(composition.importSource, 'score'), false);
  assert.equal(Object.hasOwn(composition.importSource, 'abc'), false);
  assert.equal(Object.hasOwn(composition.importSource, 'draft'), false);
  const sourceDraft = structuredClone(value.document.conversationDraft);
  delete sourceDraft.connectedSong;
  assert.equal(composition.importSource.draftSha256, hash(sourceDraft));
  assert.deepEqual(composition.importSource.recipe, value.artifact.source);
  assert.equal(composition.importSource.recipeSha256, hash(value.artifact.source));
  assert.deepEqual(composition.score.editProvenance, []);
  const restored = JSON.parse(JSON.stringify(composition));
  const result = validateConnectedSongComposition(restored, value.document, {
    sourceDocument: value.document, planRevisionId, connectedSong: value.artifact
  });
  assert.deepEqual(result, composition);
  assert.notEqual(result, restored);
});

test('retains shared definition identity while each repeated occurrence and event stays distinct', () => {
  const value = fixture({ change: ({ document }) => {
    const draft = document.conversationDraft;
    draft.sequence.at(-1).sectionId = draft.sectionIdentities[0].id;
    draft.sectionIdentities.pop();
  } });
  const composition = bridge(value);
  const first = composition.sections[0];
  const last = composition.sections.at(-1);
  assert.equal(first.sectionDefinitionId, last.sectionDefinitionId);
  assert.notEqual(first.sectionInstanceId, last.sectionInstanceId);
  assert.equal(first.occurrence, 1);
  assert.equal(last.occurrence, 2);
  const hookEvents = composition.score.events.filter(event => event.sourcePhraseKey === 'hook');
  assert.equal(new Set(hookEvents.map(event => event.eventId)).size, hookEvents.length);
  assert.ok(new Set(hookEvents.map(event => event.sourceEventId)).size < hookEvents.length);
  const firstIds = new Set(hookEvents.filter(event => event.sectionInstanceId === first.sectionInstanceId).map(event => event.eventId));
  assert.ok(hookEvents.filter(event => event.sectionInstanceId === last.sectionInstanceId).every(event => !firstIds.has(event.eventId)));
  validateConnectedSongComposition(composition, value.document);
});

test('preserves stored Plan UUID spelling while source sequence IDs remain exact source provenance', () => {
  const value = fixture();
  for (const definition of value.document.sectionDefinitions) definition.id = definition.id.toUpperCase();
  for (const instance of value.document.sectionInstances) {
    instance.id = instance.id.toUpperCase();
    instance.sectionDefinitionId = instance.sectionDefinitionId.toUpperCase();
  }
  const composition = bridge(value);
  assert.deepEqual(composition.sections.map(item => item.sectionInstanceId), value.document.sectionInstances.map(item => item.id));
  assert.ok(composition.score.events.every(event => event.sourceSequenceId === event.sourceSequenceId.toLowerCase()));
  assert.ok(composition.score.events.every(event => event.sectionInstanceId === event.sectionInstanceId.toUpperCase()));
  validateConnectedSongComposition(composition, value.document);
});

test('transition events have actual containing occurrence identities and distinct source origins', () => {
  const value = fixture();
  const composition = bridge(value);
  assert.equal(composition.transitions.length, value.artifact.transitions.length);
  const eventById = new Map(composition.score.events.map(event => [event.eventId, event]));
  const transitionIds = new Set();
  for (const transition of composition.transitions) {
    const events = transition.eventIds.map(id => eventById.get(id));
    assert.ok(events.some(event => event.sectionInstanceId === transition.fromSectionInstanceId));
    assert.ok(events.some(event => event.sectionInstanceId === transition.toSectionInstanceId));
    assert.ok(events.every(event => event.sourceSequenceId === transition.fromSectionInstanceId));
    assert.ok(events.every(event => event.transitionId === transition.id && event.placementId === null));
    for (const event of events) {
      assert.ok(event.bar >= transition.firstBar && event.bar < transition.firstBar + transition.barCount);
      assert.equal(transitionIds.has(event.eventId), false);
      transitionIds.add(event.eventId);
    }
  }
  assert.equal(transitionIds.size, value.artifact.score.events.filter(event => event.sourceKind === 'transition').length);
  assert.ok(composition.score.events.some(event => event.transitionId && event.sectionInstanceId !== event.sourceSequenceId));
});

test('preserves drum simultaneity, explicit rests, source voice roles, and kept chord and note identities', () => {
  const value = fixture({ includeKeptPassage: true, change: ({ song }) => {
    song.phraseEvents.push(
      { phraseKey: 'fast_drums_1', barOffset: 0, start16th: 0, duration16ths: 1, kind: 'drum_hit', midi: 38, drumName: 'snare' },
      { phraseKey: 'hook', barOffset: 0, start16th: 6, duration16ths: 10, kind: 'rest', midi: null, drumName: null }
    );
  } });
  const composition = bridge(value);
  assert.deepEqual(composition.score.events.map(rawSourceEvent), value.artifact.score.events);
  assert.ok(composition.score.events.some(event => event.kind === 'rest'));
  assert.equal(composition.score.events.filter(event => event.kind === 'drum_hit' && event.bar === 17 && event.start16th === 0).length, 2);
  assert.match(composition.rehearsal.abc, /%%MIDI channel 10/);
  const kept = composition.score.events.filter(event => event.sourceKind === 'kept_passage');
  assert.ok(kept.some(event => event.kind === 'chord'));
  assert.ok(kept.every(event => event.eventId === event.sourceEventId && event.preservedPassageId && event.sourcePassageId));
  assert.deepEqual(composition.preservedPassages[0].eventIds.slice().sort(), kept.map(event => event.eventId).sort());
  assert.deepEqual(composition.importSource.recipe.ideaUses, value.artifact.source.ideaUses);
});

test('full, section, and transition caches retain exact validated ABC bytes and hashes', () => {
  const value = fixture();
  const composition = bridge(value);
  assert.equal(composition.rehearsal.abc, value.artifact.abc.text);
  assert.equal(composition.rehearsal.sha256, value.artifact.abc.sha256);
  composition.rehearsal.sectionTunes.forEach((tune, index) => {
    assert.equal(tune.abc, value.artifact.sections[index].abc.text);
    assert.equal(tune.sha256, value.artifact.sections[index].abc.sha256);
  });
  composition.rehearsal.transitions.forEach((tune, index) => {
    assert.equal(tune.abc, value.artifact.transitions[index].abc.text);
    assert.equal(tune.sha256, value.artifact.transitions[index].abc.sha256);
    assert.equal(tune.id, composition.transitions[index].id);
  });
});

test('attests original base, artifact, compiler, identity map, and exact score in its receipt', () => {
  const value = fixture();
  const composition = bridge(value);
  const receipt = composition.importReceipt;
  assert.equal(receipt.basePlanRevisionId, planRevisionId);
  assert.equal(receipt.baseDocumentSha256, hash(value.document));
  assert.equal(receipt.sourceArtifactId, value.artifact.id);
  assert.equal(receipt.sourceArtifactSha256, value.artifact.contentSha256);
  assert.equal(receipt.compilerVersion, CONNECTED_SONG_COMPOSITION_BRIDGE_VERSION);
  assert.match(receipt.identityMapSha256, /^[a-f0-9]{64}$/);
  assert.equal(receipt.sourceScoreSha256, hash(value.artifact.score));
  assert.equal(receipt.scoreSha256, hash(composition.score));
  assert.equal(receipt.eventCount, composition.score.events.length);
  assert.equal(receipt.disposition, 'unaccepted_working_draft');
  assert.throws(() => validateConnectedSongComposition(composition, value.document, { planRevisionId: otherRevisionId }), /different base Plan revision/);
  const wrongSource = structuredClone(value.document);
  wrongSource.notes = 'Changed after the saved source.';
  assert.throws(() => validateConnectedSongComposition(composition, value.document, { sourceDocument: wrongSource }), /base-document hash/);
});

test('computes exact rational duration and frames from the tempo map rather than rounded source seconds', () => {
  const value = fixture({ change: ({ song }) => {
    song.sharedBrief.baseTempoBpm = 83;
    song.tempoMap = [{ bar: 1, bpm: 83 }, { bar: 17, bpm: 167 }, { bar: 65, bpm: 83 }];
  } });
  const composition = bridge(value);
  // 24 bars at 83 BPM plus 48 bars at 167 BPM, four quarter notes/bar.
  const n = 24n * 240n * 167n + 48n * 240n * 83n;
  const d = 83n * 167n;
  assert.equal(BigInt(composition.durationSeconds.numerator) * d, n * BigInt(composition.durationSeconds.denominator));
  assert.equal(BigInt(composition.semanticFramesAt25Fps.numerator) * d, n * 25n * BigInt(composition.semanticFramesAt25Fps.denominator));
  assert.notEqual(composition.durationSeconds.numerator / composition.durationSeconds.denominator, value.artifact.durationSeconds);
  assert.deepEqual(bridge(fixture()).durationSeconds, { numerator: 144, denominator: 1 });
  assert.deepEqual(bridge(fixture()).semanticFramesAt25Fps, { numerator: 3600, denominator: 1 });
});

test('stores a valid symbolic song beyond renderer frame capacity with export blocked and no shortened schedule', () => {
  const value = fixture({ change: ({ document, song }) => {
    const draft = document.conversationDraft;
    draft.tempoBpm = 30;
    song.sharedBrief.baseTempoBpm = 30;
    song.tempoMap = [{ bar: 1, bpm: 30 }];
    for (const index of [0, 3]) {
      song.sections[index].barCount = 128;
      draft.sequence[index].approximateBars = { min: 128, max: 128 };
    }
    song.placements = song.placements.filter(placement => placement.phraseKey !== 'hook');
    for (const index of [0, 3]) for (let firstBarOffset = 0; firstBarOffset < 128; firstBarOffset += 16) {
      song.placements.push({ phraseKey: 'hook', sequenceId: draft.sequence[index].id, firstBarOffset, repetitions: 4, transposeSemitones: 0 });
    }
  } });
  const composition = bridge(value);
  assert.equal(composition.barCount, 312);
  assert.deepEqual(composition.durationSeconds, { numerator: 2496, denominator: 1 });
  assert.equal(composition.rendererExport.frameBudget.roundedFrames, 62400);
  assert.ok(composition.rendererExport.frameBudget.roundedFrames > composition.rendererExport.frameBudget.controlPlaneMaxFrames);
  assert.equal(composition.rendererExport.status, 'blocked');
  assert.equal(composition.rendererExport.abc, null);
  assert.equal(composition.score.events.length, value.artifact.score.events.length);
  assert.match(composition.rendererExport.limitations.join(' '), /regardless of the number of voices/);
  validateConnectedSongComposition(composition, value.document);
});

test('fails closed instead of rounding an exact duration fraction beyond safe integer representation', () => {
  const value = fixture({ change: ({ song }) => {
    const primes = [31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83];
    song.sharedBrief.baseTempoBpm = primes[0];
    song.tempoMap = primes.map((bpm, index) => ({ bar: index + 1, bpm }));
  } });
  assert.throws(() => bridge(value), /Exact duration\/frame fraction exceeds safe integer storage/);
});

test('rejects missing, duplicate, or reordered Plan identities and an established composition', () => {
  const value = fixture();
  for (const change of [
    document => document.sectionInstances.pop(),
    document => { document.sectionInstances[1].id = document.sectionInstances[0].id; },
    document => document.sectionInstances.reverse(),
    document => document.sectionDefinitions.pop(),
    document => { document.sectionDefinitions[1].id = document.sectionDefinitions[0].id; },
    document => document.sectionDefinitions.reverse(),
    document => { document.composition = { schemaVersion: 1 }; }
  ]) {
    const document = structuredClone(value.document);
    change(document);
    assert.throws(() => bridgeConnectedSongToComposition({ document, planRevisionId, connectedSong: value.artifact }));
  }
});

test('rejects artifact event, schedule, source, and audition-page tampering before import', () => {
  const value = fixture({ saveArtifact: false });
  for (const change of [
    artifact => artifact.score.events.pop(),
    artifact => artifact.score.events.push(structuredClone(artifact.score.events[0])),
    artifact => { artifact.score.events[0].bar = 513; },
    artifact => { artifact.source.transitions[0].toBars = 2; },
    artifact => { artifact.sections[0].firstBar = 2; },
    artifact => { artifact.sections[0].abc.text += '% changed page\n'; },
    artifact => { artifact.transitions[0].abc.sha256 = '0'.repeat(64); },
    artifact => { artifact.contentSha256 = '0'.repeat(64); }
  ]) {
    const connectedSong = structuredClone(value.artifact);
    change(connectedSong);
    assert.throws(() => bridgeConnectedSongToComposition({ document: value.document, planRevisionId, connectedSong }));
  }
});

test('rejects a different valid connected artifact when the Plan already identifies its saved source', () => {
  const value = fixture();
  const other = fixture({ change: ({ song }) => { song.title = 'Different valid source'; } });
  assert.throws(() => bridgeConnectedSongToComposition({ document: value.document, planRevisionId, connectedSong: other.artifact }), /differs from the artifact saved/);
  assert.throws(() => validateConnectedSongComposition(bridge(value), value.document, { connectedSong: other.artifact }), /does not match the import/);
});

test('rejects changed canonical fields, remapped ownership, acceptance claims, caches, and forged receipt hashes', () => {
  const value = fixture({ includeKeptPassage: true });
  const composition = bridge(value);
  for (const change of [
    c => { c.score.events[0].eventId = otherRevisionId; },
    c => { c.score.events.find(event => event.kind === 'note').midi += 1; c.importReceipt.scoreSha256 = hash(c.score); },
    c => { c.score.events.find(event => event.kind === 'drum_hit').kind = 'note'; },
    c => { c.score.events[0].sectionInstanceId = c.sections[1].sectionInstanceId; },
    c => { c.score.events.find(event => event.sourceKind === 'transition').sourceSequenceId = c.sections.at(-1).sectionInstanceId; },
    c => { c.score.events.find(event => event.sourceKind === 'kept_passage').sourceEventId = otherRevisionId; },
    c => { c.placements[0].id = otherRevisionId; },
    c => { c.transitions[0].toSectionInstanceId = c.sections.at(-1).sectionInstanceId; },
    c => { c.phrases[0].sourcePhraseKey = 'invented'; },
    c => { c.parts[0].role = 'invented'; },
    c => { c.rehearsal.sectionTunes[0].abc += '% forged\n'; c.rehearsal.sectionTunes[0].sha256 = sha256Hex(c.rehearsal.sectionTunes[0].abc); },
    c => { c.rehearsal.transitions[0].firstBar += 1; },
    c => { c.rehearsal.abc += '% forged\n'; c.rehearsal.sha256 = sha256Hex(c.rehearsal.abc); },
    c => { c.durationSeconds.numerator += 1; },
    c => { c.rendererExport.status = 'ready'; },
    c => { c.userAccepted = true; },
    c => { c.reviewState = 'accepted'; },
    c => { c.importReceipt.identityMapSha256 = '0'.repeat(64); },
    c => { c.importReceipt.baseDocumentSha256 = '0'.repeat(64); },
    c => { c.importSource.recipe.title = 'Changed source'; c.importSource.recipeSha256 = hash(c.importSource.recipe); },
    c => { c.importReceipt.compilerVersion = 'unsupported-v99'; },
    c => { c.unknownMutableMusic = []; }
  ]) {
    const changed = structuredClone(composition);
    change(changed);
    assert.throws(() => validateConnectedSongComposition(changed, value.document), undefined, change.toString());
  }
});

test('validates current Plan identity without hashing its new composition as the original base document', () => {
  const value = fixture();
  const composition = bridge(value);
  const current = structuredClone(value.document);
  current.schemaVersion = 2;
  current.composition = composition;
  validateConnectedSongComposition(composition, current, { sourceDocument: value.document, planRevisionId });
  current.conversationDraft.pinnedRequirements.push('An unrecorded change to the imported outline.');
  assert.throws(() => validateConnectedSongComposition(composition, current), /outline or kept passages differ/);
});

test('binds source materials and kept passages by digest without duplicating their Plan payloads', () => {
  const value = fixture({ includeKeptPassage: true, change: ({ document }) => {
    document.conversationDraft.materials.lyrics = 'L'.repeat(40000);
    document.conversationDraft.materials.referenceNotes = 'R'.repeat(20000);
  } });
  const composition = bridge(value);
  const serialized = stableJson(composition);
  assert.equal(Object.hasOwn(composition.importSource, 'draft'), false);
  assert.equal(serialized.includes(value.document.conversationDraft.materials.lyrics), false);
  assert.equal(serialized.includes(value.document.conversationDraft.materials.referenceNotes), false);
  validateConnectedSongComposition(composition, value.document, { sourceDocument: value.document, planRevisionId });
  const withoutDraft = structuredClone(value.document);
  delete withoutDraft.conversationDraft;
  assert.throws(() => validateConnectedSongComposition(composition, withoutDraft));
  const withoutPassages = structuredClone(value.document);
  withoutPassages.conversationDraft.passages = [];
  assert.throws(() => validateConnectedSongComposition(composition, withoutPassages));
  const changedMaterial = structuredClone(value.document);
  changedMaterial.conversationDraft.materials.referenceNotes = 'Changed historical input';
  assert.throws(() => validateConnectedSongComposition(composition, changedMaterial), /source draft digest/);
});

test('rejects invalid base revision and unsupported compiler versions', () => {
  const value = fixture();
  assert.throws(() => bridgeConnectedSongToComposition({ document: value.document, planRevisionId: 'not-a-uuid', connectedSong: value.artifact }), /must be a UUID/);
  assert.throws(() => bridgeConnectedSongToComposition({ document: value.document, planRevisionId, connectedSong: value.artifact, compilerVersion: 'future-compiler' }), /Unsupported/);
});
