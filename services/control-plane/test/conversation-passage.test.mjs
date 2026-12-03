import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError, sha256Hex, stableJson } from '../src/domain.mjs';
import {
  compileConversationPassage,
  conversationPassageAbcFormat,
  validateConversationPassage
} from '../src/conversation-passage.mjs';

const sequenceId = '1c455f95-d01b-4c10-9c23-83aa7055c608';

function passage(overrides = {}) {
  return {
    title: 'Short passage study',
    key: 'C',
    tempoBpm: 96,
    meter: { numerator: 4, denominator: 4 },
    barCount: 2,
    tracks: [{
      id: 'riff',
      name: 'Low Guitar',
      role: 'riff',
      events: [
        { barOffset: 0, start16th: 0, duration16ths: 4, kind: 'note', midi: 48 },
        { barOffset: 0, start16th: 4, duration16ths: 4, kind: 'note', midi: 55 },
        { barOffset: 0, start16th: 8, duration16ths: 8, kind: 'note', midi: 60 },
        { barOffset: 1, start16th: 0, duration16ths: 4, kind: 'note', midi: 60 }
      ]
    }],
    harmony: [
      { barOffset: 0, start16th: 0, duration16ths: 8, symbol: 'C', voicingMidi: [48, 52, 55] },
      { barOffset: 0, start16th: 8, duration16ths: 8, symbol: 'G', voicingMidi: [43, 47, 50] },
      { barOffset: 1, start16th: 0, duration16ths: 16, symbol: 'Am', voicingMidi: [45, 48, 52] }
    ],
    ...overrides
  };
}

function createOperation(overrides = {}) {
  return { type: 'create_passage', sequenceId, passage: passage(), ...overrides };
}

test('compiles model supplied notes and voiced chords to a deterministic ABC passage', () => {
  const first = compileConversationPassage(createOperation(), { allowedSequenceIds: [sequenceId] });
  const second = compileConversationPassage(structuredClone(createOperation()), { allowedSequenceIds: [sequenceId] });

  assert.equal(first.schemaVersion, 1);
  assert.equal(first.id, second.id);
  assert.equal(first.contentSha256, second.contentSha256);
  assert.equal(first.abc.format, conversationPassageAbcFormat);
  assert.equal(first.abc.sha256, sha256Hex(first.abc.text));
  assert.match(first.abc.text, /^M:4\/4\nL:1\/16\nQ:1\/4=96\nK:C$/m);
  assert.match(first.abc.text, /\[V:riff\] =C,4 =G,4 =C8 \| =C4 z12 \|\]/);
  assert.match(first.abc.text, /\[V:harmony\] "C"\[=C,=E,=G,\]8 "G"\[=G,,=B,,=D,\]8 \| "Am"\[=A,,=C,=E,\]16 \|\]/);
  assert.equal(first.tracks[0].events[0].eventId, second.tracks[0].events[0].eventId);
  assert.equal(first.harmony[1].eventId, second.harmony[1].eventId);
  assert.equal(validateConversationPassage(first, { allowedSequenceIds: [sequenceId] }).contentSha256, first.contentSha256);
});

test('supports a 6/8 passage on the same 16th-note timing grid', () => {
  const sixEight = passage({
    meter: { numerator: 6, denominator: 8 },
    barCount: 1,
    tracks: [{ id: 'lead', name: 'Lead', role: 'lead', events: [
      { barOffset: 0, start16th: 0, duration16ths: 2, kind: 'rest', midi: null },
      { barOffset: 0, start16th: 2, duration16ths: 3, kind: 'note', midi: 64 }
    ] }],
    harmony: [{ barOffset: 0, start16th: 0, duration16ths: 12, symbol: 'Em(add9)', voicingMidi: [40, 47, 52] }]
  });
  const result = compileConversationPassage({ type: 'create_passage', sequenceId, passage: sixEight });
  assert.match(result.abc.text, /^M:6\/8$/m);
  assert.match(result.abc.text, /\[V:lead\] z2 =E3 z7 \|\]/);
  assert.match(result.abc.text, /\[V:harmony\] "Em\(add9\)"\[=E,,=B,,=E,\]12 \|\]/);
  assert.equal(Object.hasOwn(result.tracks[0].events[0], 'midi'), false);
});

test('a revision preserves passage identity and semantic event IDs while changing score content', () => {
  const original = compileConversationPassage(createOperation());
  const revisedInput = passage();
  revisedInput.tracks[0].events[0].midi = 50;
  const revised = compileConversationPassage({
    type: 'revise_passage',
    sequenceId,
    baseContentSha256: original.contentSha256,
    passage: revisedInput
  }, { existingPassage: original });

  assert.equal(revised.id, original.id);
  assert.equal(revised.tracks[0].events[0].eventId, original.tracks[0].events[0].eventId);
  assert.notEqual(revised.contentSha256, original.contentSha256);
  assert.notEqual(revised.abc.sha256, original.abc.sha256);
});

test('rejects incomplete, overlapping, unsafe, and stale musical proposals', () => {
  assert.throws(() => compileConversationPassage(createOperation(), { allowedSequenceIds: [] }), error => error instanceof HttpError && error.status === 400);
  assert.throws(() => compileConversationPassage(createOperation({ passage: passage({ meter: { numerator: 5, denominator: 4 } }) })), error => error instanceof HttpError && /4\/4, 3\/4, or 6\/8/.test(error.message));
  assert.throws(() => compileConversationPassage(createOperation({ passage: passage({ tracks: [{ id: 'riff', name: 'Low Guitar', role: 'riff', events: [
    { barOffset: 0, start16th: 0, duration16ths: 6, kind: 'note', midi: 48 },
    { barOffset: 0, start16th: 5, duration16ths: 2, kind: 'note', midi: 50 }
  ] }] }) })), error => error instanceof HttpError && /overlaps/.test(error.message));
  assert.throws(() => compileConversationPassage(createOperation({ passage: passage({ harmony: [{
    barOffset: 0, start16th: 0, duration16ths: 16, symbol: 'C', voicingMidi: [48]
  }] }) })), error => error instanceof HttpError && /2 through 8 pitches/.test(error.message));
  assert.throws(() => compileConversationPassage(createOperation({ passage: passage({ harmony: [{
    barOffset: 0, start16th: 0, duration16ths: 16, symbol: 'C"\nX:2', voicingMidi: [48, 52, 55]
  }] }) })), error => error instanceof HttpError && error.status === 400);
  assert.throws(() => compileConversationPassage({
    type: 'revise_passage', sequenceId, baseContentSha256: '0'.repeat(64), passage: passage()
  }, { existingPassage: compileConversationPassage(createOperation()) }), error => error instanceof HttpError && error.status === 409);
});

test('artifact validation detects forged ABC, hashes, and event IDs', () => {
  const artifact = compileConversationPassage(createOperation());
  const forgedAbc = structuredClone(artifact);
  forgedAbc.abc.text = forgedAbc.abc.text.replace('=C,4', '=D,4');
  forgedAbc.abc.sha256 = sha256Hex(forgedAbc.abc.text);
  forgedAbc.contentSha256 = sha256Hex(stableJson({
    schemaVersion: forgedAbc.schemaVersion,
    id: forgedAbc.id,
    sequenceId: forgedAbc.sequenceId,
    title: forgedAbc.title,
    key: forgedAbc.key,
    tempoBpm: forgedAbc.tempoBpm,
    meter: forgedAbc.meter,
    barCount: forgedAbc.barCount,
    tracks: forgedAbc.tracks,
    harmony: forgedAbc.harmony,
    abc: forgedAbc.abc
  }));
  assert.throws(() => validateConversationPassage(forgedAbc), error => error instanceof HttpError && /canonical artifact/.test(error.message));

  const forgedEvent = structuredClone(artifact);
  forgedEvent.tracks[0].events[0].eventId = 'ad73f32a-f6b3-5f2c-bb21-318c75f7b721';
  assert.throws(() => validateConversationPassage(forgedEvent), error => error instanceof HttpError && /canonical artifact/.test(error.message));
});
