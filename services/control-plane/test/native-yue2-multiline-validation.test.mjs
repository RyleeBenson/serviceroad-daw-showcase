import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateNativeYue2Abc } from '../src/native-yue2-abc-validation.mjs';
import { inspectContinuationScoreTiming } from '../src/continuation-transcription.mjs';
import { sha256Hex } from '../src/domain.mjs';

// Exact retained output from job 31b77cb1-146c-5e67-8629-d58407e1da1c.
// The pinned native formatter wraps its six-bar intro 4+2 under one selector.
const actual = readFileSync(new URL('./fixtures/native-generated-multiline.abc', import.meta.url), 'utf8');
const actualHash = 'b71b9ab03e87553cc43bc3310cc220862da35a9aaf56b75b40fe1c16b9c7b799';
const header = actual.split('\n').slice(0, 8).join('\n') + '\n';
const score = (vocal, ins) => `${header}V: Vocal\n${vocal}\nV: Ins\n${ins}\n`;

function checked(text) {
  const result = validateNativeYue2Abc(text, { includeEventExtent: true });
  assert.equal(result.status, 'validated', result.reason);
  assert.equal(result.abcSha256, sha256Hex(text));
  return result;
}

test('the unchanged actual native 4+2 multiline output validates with its exact ten-bar clock', () => {
  assert.equal(Buffer.byteLength(actual), 381);
  assert.equal(sha256Hex(actual), actualHash);
  const result = checked(actual);
  assert.equal(result.groupCount, 2);
  assert.equal(result.barCount, 10);
  assert.deepEqual(result.durationBeats, { n: 40, d: 1 });
  assert.deepEqual(result.nominalDurationSeconds, { n: 96, d: 5 });
  assert.deepEqual(result.voices, { Vocal: { soundingNotes: 0, chordCount: 9 }, Ins: { soundingNotes: 48, chordCount: 0 } });
  assert.deepEqual(result.eventExtent.Ins.lastSoundingEndSeconds, { n: 96, d: 5 });
  assert.equal(result.nativeSerializerExecuted, false);
  assert.equal(result.upstreamHelperExecuted, false);
  assert.equal(result.generatedAudioChecked, false);
  assert.equal(result.exactScoreEnforcement, false);
  const timing = inspectContinuationScoreTiming(actual);
  assert.equal(timing.barCount, 10);
  assert.equal(timing.nativeScoreDurationSeconds, 19.2);
  assert.equal(timing.nativeSecondsPerBar, 1.92);
  assert.equal(timing.nativeCanonicalTimingAgree, true);
  assert.equal(Math.ceil((timing.barCount - 6) * timing.nativeSecondsPerBar * 25), 192);
  assert.equal(sha256Hex(actual), actualHash);
});

test('wrapping native voice lines preserves all parsed music and timing', () => {
  const lines = actual.trimEnd().split('\n');
  // A diagnostic comparison only. Production never rewrites the saved ABC.
  const paired = [...lines.slice(0, 11), 'V: Ins', lines[13], 'V: Vocal', lines[11], 'V: Ins', lines[14], ...lines.slice(15)].join('\n') + '\n';
  const musical = ({ abcSha256, groupCount, ...value }) => value;
  assert.deepEqual(musical(checked(actual)), musical(checked(paired)));
  const tie = checked(score('^F32-|\nF8 =F24|', 'Z|\nZ|'));
  assert.equal(tie.voices.Vocal.soundingNotes, 2);
  assert.deepEqual(tie.durationBeats, { n: 8, d: 1 });
  checked(score('=C16 [K:D] F16|\nF32|', 'z16 [K:D] z16|\nz32|'));
});

test('malformed later lines still fail all native musical and voice invariants', () => {
  const cases = [
    [score('C32|\nC16|', 'Z|\nZ|'), /duration does not match/],
    [score('C32|\nC48|', 'Z|\nZ|'), /exceeds its full measure/],
    [score('C32|\nC1\/3 z31|', 'Z|\nZ|'), /unsupported token/],
    [score('C32|\nC32||', 'Z|\nZ|'), /empty measure/],
    [score('C32|\nC32|', 'Z|'), /different measure counts/],
    [score('C32|\nC32|', 'Z|\n"Fm"z32|'), /chord symbols/],
    [score('C32-|\nD32|', 'Z|\nZ|'), /changes sounding pitch/],
    [score('C32|\nC32-|', 'Z|\nZ|'), /unresolved tie/],
    [score('C32-|\nZ|', 'Z|\nZ|'), /tie cannot enter/],
    [score('C32|\n[K:D] F32|', 'Z|\nZ|'), /key-change timelines/],
    [score('C32|\nZ4|Z|', 'Z|\nZ4|Z|'), /1–4/],
    [score('C32|\nV: Other\nC32|', 'Z|\nZ|'), /expected the paired/],
    [score('C32|\n% interrupted\nC32|', 'Z|\nZ|'), /expected the paired/],
    [score('C32|\n\nC32|', 'Z|\nZ|'), /plain barline/],
    [score('C32|\n[Q:1/4=90] C32|', 'Z|\nZ|'), /unsupported token/],
  ];
  for (const [text, reason] of cases) {
    const result = validateNativeYue2Abc(text);
    assert.equal(result.status, 'blocked', text);
    assert.match(result.reason, reason);
    assert.equal(result.abcSha256, sha256Hex(text));
  }
});

test('multiline blocks remain bounded by the existing total bar and token budgets', () => {
  const tooManyBars = score(Array(16385).fill('Z|').join('\n'), 'Z|');
  assert.match(validateNativeYue2Abc(tooManyBars).reason, /16,384-bar admission budget/);
  const line = 'C'.repeat(32) + '|';
  const tooManyTokens = score(Array(1025).fill(line).join('\n'), Array(1025).fill(line).join('\n'));
  assert.match(validateNativeYue2Abc(tooManyTokens).reason, /65,536-token admission budget/);
});
