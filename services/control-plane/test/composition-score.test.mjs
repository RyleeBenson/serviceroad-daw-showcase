import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  applyCompositionPitchEdit,
  buildCompositionContext,
  constrainCompositionContextForRequest,
  deriveCompositionRehearsal,
  validateCompositionScore
} from '../src/composition-score.mjs';
import { stableJson } from '../src/domain.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const draftRoot = join(here, '..', 'composition-drafts', 'exposed-minor-technical-v1');
const sectionId = '2a7f9fad-c3db-41ad-8781-6b9c78bc5e29';
const baseRevisionId = '4FFB9C97-2903-4196-A984-3E4521F17A1D';
const proposedRevisionId = 'A6A7A8A9-B0B1-42C3-84D5-E6F708192A3B';
const requestMessageId = '11111111-1111-4111-8111-111111111111';
const lastFourBarsMessage = 'Only change the upper notes in the last four bars of this passage. Keep the low notes and all the note timings.';

function sourceDocument() {
  const document = JSON.parse(readFileSync(join(draftRoot, 'source-plan-revision-2.canonical.json'), 'utf8'));
  document.schemaVersion = 2;
  document.composition = JSON.parse(readFileSync(join(draftRoot, 'durable-revision-4.composition.json'), 'utf8'));
  return validateSongPlanDocument(document);
}

function contextFor(document, message = 'Make the upper acoustic notes more tense.') {
  return constrainCompositionContextForRequest(
    buildCompositionContext(document, baseRevisionId, sectionId),
    message
  );
}

function selectedChange(context, globalBar = 25, voiceId = 'ac_high') {
  const event = context.events.find(item => item.editable && item.globalBar === globalBar && item.voiceId === voiceId);
  assert.ok(event, `expected an editable ${voiceId} event at bar ${globalBar}`);
  return { eventId: event.eventId, midi: event.midi + 1 };
}

function scoreFromComposition(composition) {
  const lines = composition.rehearsal.abc.replace(/\r\n/g, '\n').split('\n');
  const firstTrack = lines.findIndex(line => line.startsWith('[V:'));
  const voiceHeaders = lines.slice(0, firstTrack).filter(line => line.startsWith('V:'));
  const headerLines = lines.slice(0, firstTrack).filter(line => /^(?:M:|L:|K:)/.test(line));
  const tracks = lines.slice(firstTrack).filter(Boolean).map(line => {
    const match = line.match(/^\[V:([A-Za-z0-9_-]+)\]\s*(.*?)\|\]$/);
    assert.ok(match, `unsupported fixture voice line ${line.slice(0, 16)}`);
    const id = match[1];
    return {
      id,
      declaration: voiceHeaders.find(header => header.slice(2).split(/\s+/, 1)[0] === id) || `V:${id}`,
      bars: match[2].split('|')
    };
  });
  return {
    format: 'service-road-abc-bar-grid-v1',
    title: lines.find(line => line.startsWith('T:'))?.slice(2).replace(/\s+·\s+full composition sketch$/i, '') || 'Composition sketch',
    headerLines,
    sourceRehearsalSha256: composition.rehearsal.sha256,
    tracks,
    editProvenance: []
  };
}

function applyOnePitch(document, context, change = selectedChange(context), range = { firstBar: 25, barCount: 4 }) {
  return applyCompositionPitchEdit(document, {
    sectionInstanceId: sectionId,
    firstBar: range.firstBar,
    barCount: range.barCount,
    changes: [change],
    explanation: 'A local upper-acoustic tension option.'
  }, { context: { compositionContext: context }, requestMessageId });
}

test('composition context gives Luna the selected bars, score events, harmony, constraints, and adjacent refrain only', () => {
  const document = sourceDocument();
  const context = contextFor(document);
  assert.equal(context.basePlanRevisionId, baseRevisionId);
  assert.deepEqual(context.editableRange, { firstBar: 17, barCount: 12, lastBar: 28 });
  assert.deepEqual(context.editableVoiceIds, ['ac_high', 'ac_inner']);
  assert.equal(context.selectedSection.name, 'Picked Passage');
  assert.equal(context.neighbor.name, 'Instrumental Refrain');
  assert.equal(context.neighbor.firstBar, 29);
  assert.equal(context.neighbor.barCount, 8);
  assert.equal(context.neighbor.transitionId, 'picked_to_refrain');
  assert.ok(context.events.some(event => event.voiceId === 'ac_high' && event.kind === 'note' && event.midi !== null));
  assert.ok(context.events.some(event => event.voiceId === 'bass'));
  assert.ok(context.harmony.some(chord => Array.isArray(chord.voicingMidi) && chord.voicingMidi.length > 1));
  assert.ok(context.notationExcerpt.includes('[V:ac_high]'));
  assert.ok(context.neighbor.notationExcerpt.includes('[V:el_harmony]'));
  assert.equal(Object.hasOwn(context, 'fullCompositionAbc'), false);
  assert.equal(Object.hasOwn(context, 'lyricsText'), false);
  assert.equal(context.motifs.length, 1);
});

test('natural last-four-bar and measure requests become a hashed server-side edit range', () => {
  const document = sourceDocument();
  const whole = buildCompositionContext(document, baseRevisionId, sectionId);
  const bars = constrainCompositionContextForRequest(whole, lastFourBarsMessage);
  const measures = constrainCompositionContextForRequest(whole, 'Change only the final four measures.');
  assert.deepEqual(bars.requestedRange, { firstBar: 25, barCount: 4, lastBar: 28, basis: 'last_bars_in_selected_section' });
  assert.deepEqual(measures.requestedRange, bars.requestedRange);
  assert.notEqual(bars.snapshotSha256, whole.snapshotSha256);
  assert.throws(() => constrainCompositionContextForRequest(whole, 'Change the last thirteen bars of this selection.'), /does not fit inside the selected section/);
  assert.throws(() => constrainCompositionContextForRequest(whole, 'Change the last 13 bars of this selection.'), /does not fit inside the selected section/);
});

test('pitch edit changes resolved pitches only and rebuilds all dependent rehearsal while keeping native projection separate', () => {
  const document = sourceDocument();
  const beforeComposition = structuredClone(document.composition);
  const beforeContext = contextFor(document, lastFourBarsMessage);
  const change = selectedChange(beforeContext, 25, 'ac_high');
  const operation = applyOnePitch(document, beforeContext, change);
  const afterComposition = document.composition;
  validateCompositionScore(afterComposition);
  validateSongPlanDocument(document);

  assert.equal(afterComposition.reviewState, 'review_required');
  assert.equal(afterComposition.rehearsal.sha256 === beforeComposition.rehearsal.sha256, false);
  assert.notEqual(afterComposition.rehearsal.sectionTunes.find(item => item.sectionInstanceId === sectionId).sha256,
    beforeComposition.rehearsal.sectionTunes.find(item => item.sectionInstanceId === sectionId).sha256);
  assert.notEqual(afterComposition.rehearsal.transitions[0].sha256, beforeComposition.rehearsal.transitions[0].sha256);
  assert.equal(afterComposition.rendererExport.abc, beforeComposition.rendererExport.abc);
  assert.equal(stableJson(afterComposition.tempoMap), stableJson(beforeComposition.tempoMap));
  assert.equal(stableJson(afterComposition.sections), stableJson(beforeComposition.sections));
  assert.equal(stableJson(afterComposition.placements), stableJson(beforeComposition.placements));
  assert.equal(stableJson(afterComposition.motifs), stableJson(beforeComposition.motifs));
  assert.equal(stableJson(afterComposition.harmony.map(({ symbol, bassMidi, firstBar, barCount }) => ({ symbol, bassMidi, firstBar, barCount }))),
    stableJson(beforeComposition.harmony.map(({ symbol, bassMidi, firstBar, barCount }) => ({ symbol, bassMidi, firstBar, barCount }))));

  const afterContext = buildCompositionContext({ composition: afterComposition }, proposedRevisionId, sectionId);
  const changedEvents = beforeContext.events.flatMap((before, index) => {
    const after = afterContext.events[index];
    assert.equal(before.eventId, after.eventId);
    assert.equal(before.voiceId, after.voiceId);
    assert.equal(before.globalBar, after.globalBar);
    assert.equal(before.start16th, after.start16th);
    assert.equal(before.duration16ths, after.duration16ths);
    assert.equal(before.kind, after.kind);
    assert.equal(before.tie, after.tie);
    return before.midi === after.midi ? [] : [{ eventId: before.eventId, voiceId: before.voiceId, bar: before.globalBar, from: before.midi, to: after.midi }];
  });
  assert.deepEqual(changedEvents, [{ eventId: operation.changes[0].eventId, voiceId: 'ac_high', bar: 25, from: operation.changes[0].beforeMidi, to: operation.changes[0].afterMidi }]);
  assert.equal(operation.requestMessageId, requestMessageId);
  assert.equal(operation.baseCompositionSha256, beforeContext.baseCompositionSha256);
  assert.equal(operation.contextSnapshotSha256, beforeContext.snapshotSha256);
  assert.equal(operation.preserved.includes('bass movement'), true);
  assert.equal(afterComposition.score.editProvenance[0].authorship, 'model_assisted');
  assert.equal(afterComposition.score.editProvenance[0].applicationState, 'proposal');
});

test('out-of-range and stale-composition edits fail without mutating the supplied draft', () => {
  const source = sourceDocument();
  const context = contextFor(source, lastFourBarsMessage);
  const before = source.composition;
  const outside = structuredClone(source);
  assert.throws(() => applyOnePitch(outside, context, selectedChange(context, 24), { firstBar: 25, barCount: 4 }), /outside the selected section|outside the requested bar range/);
  assert.equal(stableJson(outside.composition), stableJson(before));

  const changedBase = structuredClone(source);
  changedBase.composition.roles[0].behavior += ' ';
  const changedBaseBefore = stableJson(changedBase.composition);
  assert.throws(() => applyOnePitch(changedBase, context), /context became stale/);
  assert.equal(stableJson(changedBase.composition), changedBaseBefore);
});

test('shared motif material is rejected before a local score mutation can rewrite its occurrence', () => {
  const document = sourceDocument();
  const motif = document.composition.motifs.find(item => item.id === 'acoustic_progression');
  const initialContext = contextFor(document);
  const event = initialContext.events.find(item => item.editable && item.voiceId === 'ac_high' && item.globalBar >= 17 && item.globalBar <= 24);
  assert.ok(event, 'expected an editable upper event inside the selected motif placement');
  motif.events.push({
    barOffset: event.globalBar - 17,
    start16th: event.start16th,
    duration16ths: event.duration16ths,
    kind: 'note',
    midi: event.midi,
    role: 'upper acoustic harmony',
    articulation: 'picked',
    sourceStatus: 'draft_choice'
  });
  const context = contextFor(document);
  const before = stableJson(document.composition);
  assert.throws(() => applyOnePitch(document, context, { eventId: event.eventId, midi: event.midi + 1 }, { firstBar: 17, barCount: 12 }), /defined by shared motif/);
  assert.equal(stableJson(document.composition), before);
});

test('rhythmically malformed score and derived-rehearsal failures remain invalid and leave the source draft untouched', () => {
  const document = sourceDocument();
  const context = contextFor(document, lastFourBarsMessage);
  const brokenRange = structuredClone(document);
  brokenRange.composition.rehearsal.transitions[0].firstBar = 127;
  brokenRange.composition.rehearsal.transitions[0].barCount = 4;
  const brokenContext = contextFor(brokenRange, lastFourBarsMessage);
  const beforeFailure = stableJson(brokenRange.composition);
  assert.throws(() => applyOnePitch(brokenRange, brokenContext), /falls outside the composition/);
  assert.equal(stableJson(brokenRange.composition), beforeFailure);

  const applied = sourceDocument();
  applyOnePitch(applied, contextFor(applied, lastFourBarsMessage));
  const highVoice = applied.composition.score.tracks.find(track => track.id === 'ac_high');
  highVoice.bars[24] = 'C4 z16';
  assert.throws(() => validateCompositionScore(applied.composition), /exceeds its 16-tick meter grid|does not fill its declared meter grid/);
});

test('section and transition rehearsal boundaries reject tie cuts instead of changing held-note behavior', () => {
  for (const boundary of ['incoming', 'outgoing']) {
    const composition = sourceDocument().composition;
    const score = scoreFromComposition(composition);
    const highVoice = score.tracks.find(track => track.id === 'ac_high');
    if (boundary === 'incoming') {
      highVoice.bars[15] = 'C8 z4 C4-';
      highVoice.bars[16] = 'C4 z12';
    } else {
      highVoice.bars[27] = 'C8 z4 C4-';
      highVoice.bars[28] = 'C4 z12';
    }
    assert.throws(() => deriveCompositionRehearsal(composition, score), /would cut a tied note/);
  }
});
