import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileCompositionProjection,
  compositionProjectionText,
  describeCompositionProjection,
  CONNECTED_COMPOSITION_PROJECTION_VERSION
} from '../src/composition-projection.mjs';
import { deriveCompositionRehearsal } from '../src/composition-score.mjs';
import { deriveConnectedCompositionRehearsal } from '../src/connected-song-composition-edits.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { compileConnectedSong } from '../src/connected-song.mjs';
import { planSectionsFromDraft } from '../src/conversation-plan.mjs';
import { bridgeConnectedSongToComposition } from '../src/connected-song-composition-bridge.mjs';
import { connectedSongFixture } from './fixtures/connected-song-fixture.mjs';

const revisionId = 'b5ab8c5c-7b0a-45f9-900c-c26234ea8f37';
const ids = {
  keys: '10101010-1010-4010-8010-101010101010',
  bass: '20202020-2020-4020-8020-202020202020',
  harmony: '30303030-3030-4030-8030-303030303030',
  drums: '40404040-4040-4040-8040-404040404040',
  intro: '51515151-5151-4151-8151-515151515151',
  verse: '62626262-6262-4262-8262-626262626262'
};

const eventId = value => `${String(value).padStart(8, '0')}-aaaa-4aaa-8aaa-${String(value).padStart(12, '0')}`;

function connectedComposition({ includeHarmony = true, includeDrums = true } = {}) {
  const tracks = [
    { id: 'keys', partId: ids.keys, name: 'Upper Keys', role: 'piano' },
    { id: 'bass', partId: ids.bass, name: 'Bass Line', role: 'bass' }
  ];
  if (includeHarmony) tracks.push({ id: 'harmony', partId: ids.harmony, name: 'Harmony', role: 'harmony' });
  if (includeDrums) tracks.push({ id: 'drums', partId: ids.drums, name: 'Drums', role: 'drums' });
  const parts = tracks.map(track => ({
    id: track.partId,
    trackId: track.id,
    name: track.name,
    role: track.role,
    sourceTrackKey: track.id,
    sourcePassageId: null
  }));
  const events = [
    { eventId: eventId(1), voiceId: 'keys', partId: ids.keys, sectionInstanceId: ids.intro, bar: 1, start16th: 0, duration16ths: 4, kind: 'note', midi: 60, drumName: null, symbol: null, voicingMidi: null },
    { eventId: eventId(2), voiceId: 'keys', partId: ids.keys, sectionInstanceId: ids.intro, bar: 1, start16th: 4, duration16ths: 12, kind: 'rest', midi: null, drumName: null, symbol: null, voicingMidi: null },
    { eventId: eventId(3), voiceId: 'keys', partId: ids.keys, sectionInstanceId: ids.verse, bar: 2, start16th: 0, duration16ths: 6, kind: 'note', midi: 64, drumName: null, symbol: null, voicingMidi: null },
    { eventId: eventId(4), voiceId: 'keys', partId: ids.keys, sectionInstanceId: ids.verse, bar: 2, start16th: 6, duration16ths: 10, kind: 'rest', midi: null, drumName: null, symbol: null, voicingMidi: null },
    { eventId: eventId(5), voiceId: 'bass', partId: ids.bass, sectionInstanceId: ids.intro, bar: 1, start16th: 0, duration16ths: 8, kind: 'note', midi: 36, drumName: null, symbol: null, voicingMidi: null },
    { eventId: eventId(6), voiceId: 'bass', partId: ids.bass, sectionInstanceId: ids.verse, bar: 2, start16th: 0, duration16ths: 8, kind: 'note', midi: 43, drumName: null, symbol: null, voicingMidi: null }
  ];
  if (includeHarmony) events.push({
    eventId: eventId(7), voiceId: 'harmony', partId: ids.harmony, sectionInstanceId: ids.intro,
    bar: 1, start16th: 0, duration16ths: 16, kind: 'chord', midi: null, drumName: null,
    symbol: 'Dm', voicingMidi: [50, 57, 62]
  });
  if (includeDrums) events.push({
    eventId: eventId(8), voiceId: 'drums', partId: ids.drums, sectionInstanceId: ids.intro,
    bar: 1, start16th: 0, duration16ths: 1, kind: 'drum_hit', midi: 36, drumName: 'kick', symbol: null, voicingMidi: null
  });
  const composition = {
    schemaVersion: 2,
    id: '71717171-7171-4717-8717-717171717171',
    title: 'Projection Fixture',
    reviewState: 'draft',
    userAccepted: false,
    sourcePlanRevisionId: revisionId,
    key: 'Dm',
    meter: { numerator: 4, denominator: 4, unit: 'quarter-note' },
    barCount: 2,
    tempoMap: [
      { bar: 1, bpm: 120, unit: 'quarter-note', feltPulse: 'steady quarter', source: 'fixture' },
      { bar: 2, bpm: 96, unit: 'quarter-note', feltPulse: 'steady quarter', source: 'fixture' }
    ],
    sections: [
      { sectionInstanceId: ids.intro, name: 'Intro', firstBar: 1, barCount: 1 },
      { sectionInstanceId: ids.verse, name: 'Verse', firstBar: 2, barCount: 1 }
    ],
    parts,
    score: {
      format: 'service-road-event-grid-v2',
      barCount: 2,
      ticksPerBar: 16,
      tracks: tracks.map(track => ({ ...track })),
      events,
      editProvenance: []
    },
    rendererExport: {
      status: 'blocked',
      dialect: 'service-road-event-grid-v2-unqualified',
      abc: null,
      adaptedStyle: 'Not prepared; symbolic composition only.',
      adaptedLyrics: 'Not prepared; symbolic composition only.',
      limitations: ['No qualified YuE2 event-grid adapter.'],
      stylePolicy: 'No renderer style or instrument guarantees are inferred.',
      frameBudget: {}
    },
    rehearsal: {
      format: 'abcjs-composition-sketch',
      abc: 'X:1\nT:Projection Fixture · full connected draft\n',
      sha256: '',
      sectionTunes: [
        { sectionInstanceId: ids.intro, abc: 'X:1\nT:Projection Fixture · Intro\n', sha256: '' },
        { sectionInstanceId: ids.verse, abc: 'X:1\nT:Projection Fixture · Verse\n', sha256: '' }
      ],
      transitions: [],
      barCount: 2,
      ticksPerBar: 16,
      label: 'Unaccepted symbolic rehearsal fixture.'
    }
  };
  composition.rehearsal = deriveConnectedCompositionRehearsal(composition);
  return composition;
}

function legacyComposition(trackCount = 2) {
  const source = {
    schemaVersion: 1,
    reviewState: 'draft',
    sourcePlanRevisionId: revisionId,
    sourceIntegrity: { planRevisionId: revisionId, canonicalDocumentSha256: 'a'.repeat(64) },
    key: 'C',
    meter: { numerator: 4, denominator: 4, unit: 'quarter-note' },
    barCount: 1,
    tempoMap: [{ bar: 1, bpm: 120, unit: 'quarter-note', feltPulse: 'steady', source: 'fixture' }],
    sections: [{ sectionInstanceId: ids.intro, name: 'Intro', firstBar: 1, barCount: 1 }],
    harmony: [],
    roles: [],
    rehearsal: { format: 'abcjs-composition-sketch', abc: '', sha256: '', sectionTunes: [], transitions: [], barCount: 1, ticksPerBar: 16, label: 'Fixture.' },
    rendererExport: { status: 'blocked', dialect: 'fixture', abc: null, adaptedStyle: '', adaptedLyrics: '', limitations: ['Fixture'], stylePolicy: '', frameBudget: {} },
    provenance: [{ kind: 'fixture', source: 'test', observation: 'Fixture.', musicalRole: 'test', confidence: 'high', relevance: 'projection regression' }],
    motifs: [], placements: [],
    score: {
      format: 'service-road-abc-bar-grid-v1', title: 'Legacy projection',
      headerLines: ['M:4/4', 'L:1/16', 'K:C'], sourceRehearsalSha256: 'a'.repeat(64), editProvenance: [],
      tracks: [
        { id: 'bass', declaration: 'V:bass name="Bass"', bars: ['C,4 z12'] },
        { id: 'upper', declaration: 'V:upper name="Upper"', bars: ['C4 z12'] },
        { id: 'third', declaration: 'V:third name="Third"', bars: ['E4 z12'] }
      ].slice(0, trackCount)
    }
  };
  source.rehearsal = deriveCompositionRehearsal(source, source.score);
  source.score.sourceRehearsalSha256 = source.rehearsal.sha256;
  return source;
}

test('v2 projection is deterministic and maps selected event IDs to their exact part and score track', () => {
  const composition = connectedComposition();
  const before = stableJson(composition);
  const options = { selected: true, selectedPartIds: [ids.keys], cot: 'full' };
  const first = compileCompositionProjection(composition, revisionId, options);
  const second = compileCompositionProjection(composition, revisionId, options);

  assert.equal(first.report.version, CONNECTED_COMPOSITION_PROJECTION_VERSION);
  assert.equal(first.report.status, 'ready');
  assert.equal(first.report.includedInRendererRequest, true);
  assert.deepEqual(first, second);
  assert.equal(first.report.candidateAbcSha256, sha256Hex(first.candidateAbc));
  assert.equal(first.report.candidateAbcUtf8Bytes, Buffer.byteLength(first.candidateAbc, 'utf8'));
  assert.match(first.candidateAbc, /^M:4\/4$/m);
  assert.match(first.candidateAbc, /^Q:1\/4=120$/m);
  assert.match(first.candidateAbc, /\[Q:1\/4=96\]/);
  assert.match(first.candidateAbc, /^V:keys name="Upper Keys"$/m);
  assert.doesNotMatch(first.candidateAbc, /^V:(?:bass|harmony|drums)\b/m);
  assert.deepEqual(first.report.selectedParts, [{
    partId: ids.keys, trackId: 'keys', name: 'Upper Keys', role: 'piano',
    eventCount: 4, noteCount: 2, restCount: 2,
    sourceEventIds: [eventId(1), eventId(2), eventId(3), eventId(4)]
  }]);
  assert.deepEqual(first.report.sourceEventKinds, { chord: 1, drum_hit: 1, note: 4, rest: 2 });
  assert.deepEqual(first.report.droppedEventKinds, { chord: 1, drum_hit: 1, note: 2 });
  assert.ok(first.report.dropped.some(line => /Harmony.*omitted from ABC conditioning/.test(line)));
  assert.ok(first.report.dropped.some(line => /1 chord score event is omitted/.test(line)));
  assert.equal(stableJson(composition), before, 'projection must not mutate the saved source composition');
});

test('v2 selection is explicit, case-insensitive, and limited to one or two unique current UUIDs', () => {
  const composition = connectedComposition();
  const noSelection = describeCompositionProjection(composition, revisionId);
  assert.equal(noSelection.status, 'review_required');
  assert.match(noSelection.reason, /Select one or two/);

  const casing = compileCompositionProjection(composition, revisionId, { selected: true, selectedPartIds: [ids.keys.toUpperCase()] });
  assert.equal(casing.report.status, 'ready');
  assert.deepEqual(casing.report.selectedPartIds, [ids.keys]);

  for (const selectedPartIds of [
    ['not-a-uuid'],
    ['71717171-7171-4717-8717-717171717171'],
    [ids.keys, ids.keys.toUpperCase()],
    [ids.keys, ids.bass, ids.harmony],
    'not-an-array'
  ]) {
    const result = compileCompositionProjection(composition, revisionId, { selected: true, selectedPartIds });
    assert.equal(result.report.status, 'blocked', JSON.stringify(selectedPartIds));
    assert.equal(result.report.includedInRendererRequest, false);
    assert.equal(result.candidateAbc, null);
  }

  const disabled = compileCompositionProjection(composition, revisionId, { selected: false, selectedPartIds: [ids.keys] });
  assert.equal(disabled.report.status, 'review_required');
  assert.equal(disabled.report.candidateAbcSha256, sha256Hex(disabled.candidateAbc));
  const cotOff = compileCompositionProjection(composition, revisionId, { selected: true, selectedPartIds: [ids.keys], cot: 'off' });
  assert.equal(cotOff.report.status, 'blocked');
  assert.match(cotOff.report.reason, /COT Melody or Full/);
});

test('v2 projection blocks stale parts, chord/drum lanes, polyphony, and stale rehearsal caches', () => {
  const composition = connectedComposition();
  const stalePart = compileCompositionProjection(composition, revisionId, {
    selected: true, selectedPartIds: ['90909090-9090-4090-8090-909090909090']
  });
  assert.equal(stalePart.report.status, 'blocked');
  assert.match(stalePart.report.reason, /stale|not present/);

  const chord = compileCompositionProjection(composition, revisionId, { selected: true, selectedPartIds: [ids.harmony] });
  assert.equal(chord.report.status, 'blocked');
  assert.match(chord.report.reason, /chord\/harmony|unsupported chord/);
  const drums = compileCompositionProjection(composition, revisionId, { selected: true, selectedPartIds: [ids.drums] });
  assert.equal(drums.report.status, 'blocked');
  assert.match(drums.report.reason, /non-drum/);

  const overlapping = connectedComposition();
  overlapping.score.events.push({
    eventId: eventId(9), voiceId: 'keys', partId: ids.keys, sectionInstanceId: ids.intro,
    bar: 1, start16th: 2, duration16ths: 2, kind: 'note', midi: 62,
    drumName: null, symbol: null, voicingMidi: null
  });
  overlapping.rehearsal = deriveConnectedCompositionRehearsal(overlapping);
  const polyphonic = compileCompositionProjection(overlapping, revisionId, { selected: true, selectedPartIds: [ids.keys] });
  assert.equal(polyphonic.report.status, 'blocked');
  assert.match(polyphonic.report.reason, /overlapping|polyphonic/);

  const staleCache = connectedComposition();
  staleCache.score.events[0].midi = 61;
  const staleRehearsal = compileCompositionProjection(staleCache, revisionId, { selected: true, selectedPartIds: [ids.keys] });
  assert.equal(staleRehearsal.report.status, 'blocked');
  assert.match(staleRehearsal.report.reason, /rehearsal ABC|caches/);
});

test('v2 report text names selected role and tells Commit that other parts are omitted from ABC', () => {
  const composition = connectedComposition();
  const projection = describeCompositionProjection(composition, revisionId, {
    selected: true, selectedPartIds: [ids.keys, ids.bass]
  });
  const lines = compositionProjectionText(composition, projection);
  assert.ok(lines.some(line => line.includes('Upper Keys (piano), Bass Line (bass)')));
  assert.ok(lines.some(line => /all unselected parts and event classes are omitted from ABC/i.test(line)));
  assert.ok(lines.some(line => /Composition roles/.test(line)) === Boolean(composition.roles?.length));
});

test('v2 helper accepts the checked-in connected-song bridge schema with repeated occurrences and tempo changes', () => {
  const value = connectedSongFixture();
  const { definitions, instances } = planSectionsFromDraft(value.document.conversationDraft);
  value.document.sectionDefinitions = definitions;
  value.document.sectionInstances = instances;
  const artifact = compileConnectedSong(value.song, { draft: value.document.conversationDraft, availableIdeas: value.availableIdeas });
  value.document.conversationDraft.connectedSong = structuredClone(artifact);
  const bridged = bridgeConnectedSongToComposition({ document: value.document, planRevisionId: revisionId, connectedSong: artifact });
  const chosen = bridged.parts.find(part => !['drums', 'percussion', 'harmony'].includes(part.role.toLowerCase()));
  assert.ok(chosen);

  const result = compileCompositionProjection(bridged, revisionId, { selected: true, selectedPartIds: [chosen.id], cot: 'melody' });
  assert.equal(result.report.status, 'ready', result.report.reason);
  assert.equal(result.report.selectedParts[0].partId, chosen.id);
  assert.equal(result.report.selectedParts[0].trackId, chosen.trackId);
  assert.ok(result.report.selectedParts[0].sourceEventIds.length > 0);
  assert.ok(result.report.dropped.some(line => /drum_hit score events are omitted/.test(line)));
  assert.equal(result.report.candidateAbcSha256, sha256Hex(result.candidateAbc));
  assert.match(result.candidateAbc, new RegExp(`^V:${chosen.trackId} name=`, 'm'));
});

test('v1 exact rehearsal projection remains unchanged, including the two-voice cap', () => {
  const twoTracks = legacyComposition(2);
  const selected = compileCompositionProjection(twoTracks, revisionId, { selected: true, cot: 'full' });
  assert.equal(selected.report.version, 'composition-score-to-yue2-abc-v1');
  assert.equal(selected.report.status, 'ready');
  assert.equal(selected.candidateAbc, twoTracks.rehearsal.abc);
  assert.equal(selected.report.candidateAbcSha256, sha256Hex(twoTracks.rehearsal.abc));

  const threeTracks = compileCompositionProjection(legacyComposition(3), revisionId, { selected: true, cot: 'full' });
  assert.equal(threeTracks.report.status, 'blocked');
  assert.match(threeTracks.report.reason, /at most two canonical ABC voices/);
  assert.match(threeTracks.report.reason, /No voice was dropped/);
});
