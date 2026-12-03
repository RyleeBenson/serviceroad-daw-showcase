import test from 'node:test';
import assert from 'node:assert/strict';
import { stableUuid } from '../src/domain.mjs';
import { applyArrangementOperations, arrangementClipDurationFrames, assertArrangementRevisionLocks, validateArrangementDocument } from '../src/arrangement.mjs';

const id = name => stableUuid(`arrangement-test:${name}`);
const op = (type, fields = {}, name = type) => ({ id: id(`op:${name}`), type, ...fields });
function track(name = 'track') {
  return { id: id(name), name: 'Sample lane', kind: 'sample', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] };
}
function clip(name = 'clip') {
  return { id: id(name), trackId: id('track'), source: { assetId: id('asset'), sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample: 480, endSample: 48480, audioRegionId: id('region') }, timelineStartFrame: 96000, playbackRate: 1, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, locks: [], sectionInstanceId: id('occurrence'), musicalAnchor: { tick: 1920, basis: 'planned' } };
}
function fixture() {
  return { schemaVersion: 1, id: id('arrangement'), renderSampleRateHz: 48000, grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [{ tick: 0, bpm: 100 }], meterMap: [{ tick: 0, numerator: 4, denominator: 4 }], alignmentState: 'planned' }, tracks: [track()], clips: [clip()] };
}
const rejects = (fn, expression = /invalid|must|unknown|resolve|bound|protected|unlocked/) => assert.throws(fn, expression);

test('validation retains explicit source bytes/frame lineage and returns an independent document', () => {
  const source = fixture();
  const result = validateArrangementDocument(source);
  assert.deepEqual(result, source);
  result.clips[0].source.endSample -= 1;
  assert.equal(source.clips[0].source.endSample, 48480);
  assert.equal(arrangementClipDurationFrames(source.clips[0], 48000), 48000);
  rejects(() => validateArrangementDocument(undefined));
});

test('invalid identities, rate, source ranges, immutable hashes and unsupported transforms fail', () => {
  for (const mutate of [
    doc => { doc.schemaVersion = 2; },
    doc => { delete doc.id; },
    doc => { doc.renderSampleRateHz = 0; },
    doc => { doc.clips[0].source.sha256 = 'filename'; },
    doc => { doc.clips[0].source.endSample = doc.clips[0].source.startSample; },
    doc => { doc.clips[0].source.startSample = 0.5; },
    doc => { doc.clips[0].source.sampleRateHz = 0; },
    doc => { doc.clips[0].playbackRate = 1.2; },
    doc => { doc.clips[0].source.path = '/private.wav'; },
    doc => { doc.clips[0].gainDb = Infinity; }
  ]) { const doc = fixture(); mutate(doc); rejects(() => validateArrangementDocument(doc)); }
});

test('musical coordinates stay planned and independent from actual waveform placement', () => {
  const source = fixture();
  const next = applyArrangementOperations(source, [op('move_clip', { clipId: id('clip'), timelineStartFrame: 12345 })]);
  assert.equal(next.clips[0].timelineStartFrame, 12345);
  assert.equal(next.clips[0].musicalAnchor, undefined);
  assert.deepEqual(next.grid, source.grid);
  const measured = fixture(); measured.clips[0].musicalAnchor.basis = 'measured';
  rejects(() => validateArrangementDocument(measured), /planned/);
  measured.clips[0].musicalAnchor.basis = 'planned'; measured.grid.alignmentState = 'measured';
  rejects(() => validateArrangementDocument(measured), /planned/);
});

test('tempo/meter changes must be sorted; modifying grid never changes source sample rate', () => {
  const source = fixture();
  source.grid.tempoMap.push({ tick: 3840, bpm: 120 });
  const accepted = validateArrangementDocument(source);
  assert.equal(accepted.clips[0].source.sampleRateHz, 48000);
  source.grid.tempoMap.push({ tick: 1920, bpm: 100 });
  rejects(() => validateArrangementDocument(source), /increase/);
  const meter = fixture(); meter.grid.meterMap[0].denominator = 3;
  rejects(() => validateArrangementDocument(meter), /power of two/);
});

test('add/place and move use caller IDs and reject missing lanes and duplicate IDs', () => {
  const source = fixture();
  const second = clip('second'); second.trackId = id('second-track');
  const next = applyArrangementOperations(source, [op('add_track', { track: track('second-track') }), op('place_clip', { clip: second })]);
  assert.equal(next.tracks.length, 2); assert.equal(next.clips.length, 2);
  const moved = applyArrangementOperations(next, [op('move_clip', { clipId: second.id, trackId: id('track'), timelineStartFrame: 0 })]);
  assert.equal(moved.clips[1].trackId, id('track'));
  assert.deepEqual(source, fixture());
  rejects(() => applyArrangementOperations(source, [op('add_clip', { clip: clip() })]), /unique/);
  rejects(() => applyArrangementOperations(source, [op('move_clip', { clipId: id('clip'), trackId: id('absent'), timelineStartFrame: 0 })]), /resolve/);
  const unnamed = clip('new'); delete unnamed.id;
  rejects(() => applyArrangementOperations(source, [op('add_clip', { clip: unnamed })]), /caller/);
});

test('trim changes only the selected source interval and explicitly supplied timeline position', () => {
  const source = fixture();
  const next = applyArrangementOperations(source, [op('trim_clip', { clipId: id('clip'), startSample: 1000, endSample: 10000 })]);
  assert.equal(next.clips[0].source.startSample, 1000);
  assert.equal(next.clips[0].source.endSample, 10000);
  assert.equal(next.clips[0].timelineStartFrame, source.clips[0].timelineStartFrame);
  assert.equal(next.clips[0].source.assetId, source.clips[0].source.assetId);
  rejects(() => applyArrangementOperations(source, [op('trim_clip', { clipId: id('clip'), startSample: -1, endSample: 1000 })]));
});

test('split conserves half-open source and timeline frame intervals across differing sample rates', () => {
  const source = fixture(); source.renderSampleRateHz = 44100;
  source.clips[0].source.startSample = 1; source.clips[0].source.endSample = 4003;
  const total = arrangementClipDurationFrames(source.clips[0], 44100);
  const next = applyArrangementOperations(source, [op('split_clip', { clipId: id('clip'), splitSample: 2002, leftClipId: id('left'), rightClipId: id('right') })]);
  const [left, right] = next.clips;
  assert.equal(left.source.startSample, 1); assert.equal(left.source.endSample, right.source.startSample);
  assert.equal(right.source.endSample, 4003);
  const leftFrames = arrangementClipDurationFrames(left, 44100); const rightFrames = arrangementClipDurationFrames(right, 44100);
  assert.equal(leftFrames + rightFrames, total);
  assert.equal(right.timelineStartFrame, left.timelineStartFrame + leftFrames);
  assert.equal(right.timelineStartFrame + rightFrames, source.clips[0].timelineStartFrame + total);
  assert.equal(left.source.sha256, right.source.sha256);
  assert.equal(right.musicalAnchor, undefined);
  for (const splitSample of [1, 4003]) rejects(() => applyArrangementOperations(source, [op('split_clip', { clipId: id('clip'), splitSample, leftClipId: id('left'), rightClipId: id('right') })]));
  rejects(() => applyArrangementOperations(source, [op('split_clip', { clipId: id('clip'), splitSample: 2002, leftClipId: id('clip'), rightClipId: id('right') })]), /new caller/);
});

test('split retains outer fades and rejects splitting through an existing fade envelope', () => {
  const source = fixture(); source.clips[0].fadeInFrames = 200; source.clips[0].fadeOutFrames = 300;
  const next = applyArrangementOperations(source, [op('split_clip', { clipId: id('clip'), splitSample: 24480, leftClipId: id('left'), rightClipId: id('right') })]);
  assert.deepEqual(next.clips.map(item => [item.fadeInFrames, item.fadeOutFrames]), [[200, 0], [0, 300]]);
  rejects(() => applyArrangementOperations(source, [op('split_clip', { clipId: id('clip'), splitSample: 500, leftClipId: id('left'), rightClipId: id('right') })]), /fade/);
});

test('duplicate/loop retains immutable source identity and gets independent clip state', () => {
  const source = fixture();
  const next = applyArrangementOperations(source, [op('duplicate_clip', { clipId: id('clip'), newClipId: id('duplicate'), timelineStartFrame: 144000 }), op('set_clip', { clipId: id('duplicate'), patch: { muted: true, gainDb: -6, pan: -0.3 } })]);
  assert.deepEqual(next.clips[1].source, source.clips[0].source);
  assert.equal(next.clips[0].muted, false); assert.equal(next.clips[1].muted, true);
  assert.equal(next.clips[1].sectionInstanceId, source.clips[0].sectionInstanceId);
  assert.equal(next.clips[1].musicalAnchor, undefined);
  rejects(() => applyArrangementOperations(next, [op('duplicate_clip', { clipId: id('clip'), newClipId: id('duplicate'), timelineStartFrame: 144000 })]), /unique/);
});

test('mute, solo, gain, pan and fades are explicit reversible document parameters', () => {
  const source = fixture();
  const next = applyArrangementOperations(source, [op('set_track', { trackId: id('track'), patch: { muted: true, solo: true, gainDb: -10, pan: 0.8 } }), op('set_clip', { clipId: id('clip'), patch: { gainDb: -3, pan: -1, fadeInFrames: 100, fadeOutFrames: 200 } })]);
  assert.equal(next.tracks[0].solo, true); assert.equal(next.clips[0].fadeOutFrames, 200);
  assert.deepEqual(validateArrangementDocument(source), fixture());
  rejects(() => applyArrangementOperations(source, [op('set_clip', { clipId: id('clip'), patch: { pan: 1.01 } })]));
  rejects(() => applyArrangementOperations(source, [op('set_clip', { clipId: id('clip'), patch: { fadeInFrames: 24001, fadeOutFrames: 24000 } })]), /overlap/);
});

test('protected clip/track properties reject editing and removal without mutating input', () => {
  const source = fixture(); source.clips[0].locks = ['source', 'gainDb']; source.tracks[0].locks = ['solo'];
  for (const action of [
    op('trim_clip', { clipId: id('clip'), startSample: 1000, endSample: 10000 }),
    op('set_clip', { clipId: id('clip'), patch: { gainDb: -6 } }),
    op('remove_clip', { clipId: id('clip') }),
    op('split_clip', { clipId: id('clip'), splitSample: 20000, leftClipId: id('left'), rightClipId: id('right') }),
    op('set_track', { trackId: id('track'), patch: { solo: true } })
  ]) assert.throws(() => applyArrangementOperations(source, [action]), error => error.code === 'arrangement_lock_violation');
  const next = applyArrangementOperations(source, [op('set_clip', { clipId: id('clip'), patch: { muted: true } })]);
  assert.equal(next.clips[0].muted, true); assert.equal(source.clips[0].muted, false);
});

test('full Plan revision saves enforce existing arrangement locks by stable track/clip identity', () => {
  const before = { notes: 'unchanged source Plan', arrangement: fixture() };
  before.arrangement.clips[0].locks = ['source.assetId', 'timelineStartFrame'];
  before.arrangement.tracks[0].locks = ['gainDb'];

  const unrelatedPlanEdit = structuredClone(before);
  unrelatedPlanEdit.notes = 'new Plan note';
  assert.equal(assertArrangementRevisionLocks(before, unrelatedPlanEdit), true);

  const clipEdit = structuredClone(before);
  clipEdit.arrangement.clips[0].source.assetId = id('other-asset');
  assert.throws(() => assertArrangementRevisionLocks(before, clipEdit), error => error.code === 'arrangement_lock_violation' && error.details.property === 'source.assetId');

  const removedLockedTrack = structuredClone(before);
  removedLockedTrack.arrangement.tracks = [];
  assert.throws(() => assertArrangementRevisionLocks(before, removedLockedTrack), error => error.code === 'arrangement_lock_violation');

  const explicitRestore = { notes: 'historical Plan', arrangement: fixture() };
  assert.equal(assertArrangementRevisionLocks(before, explicitRestore), true);

  const unlocked = structuredClone(before);
  unlocked.arrangement.clips[0].locks = [];
  unlocked.arrangement.tracks[0].locks = [];
  const editedUnlocked = structuredClone(unlocked);
  editedUnlocked.arrangement.clips[0].timelineStartFrame = 0;
  editedUnlocked.arrangement.tracks[0].gainDb = -8;
  assert.equal(assertArrangementRevisionLocks(unlocked, editedUnlocked), true);
});

test('remove changes arrangement description, never source asset evidence', () => {
  const source = fixture(); const next = applyArrangementOperations(source, [op('remove_clip', { clipId: id('clip') })]);
  assert.equal(next.clips.length, 0); assert.equal(source.clips.length, 1);
  assert.equal(source.clips[0].source.assetId, id('asset'));
});

test('operation batches are bounded, atomic and reject unsupported/replayed/unsafe patches', () => {
  const source = fixture(); const move = op('move_clip', { clipId: id('clip'), timelineStartFrame: 0 });
  rejects(() => applyArrangementOperations(source, []));
  rejects(() => applyArrangementOperations(source, Array.from({ length: 129 }, (_, i) => op('remove_clip', { clipId: id('clip') }, `remove${i}`))));
  rejects(() => applyArrangementOperations(source, [move, move]), /unique/);
  rejects(() => applyArrangementOperations(source, [move, op('stretch_clip', { clipId: id('clip') })]), /unsupported/);
  rejects(() => applyArrangementOperations(source, [op('set_clip', { clipId: id('clip'), patch: { locks: [] } })]), /unknown/);
  assert.equal(source.clips[0].timelineStartFrame, 96000);
});

test('duplicate IDs, unknown fields, collapsed resampled regions and timeline overflow fail', () => {
  const source = fixture(); source.clips[0].id = source.tracks[0].id;
  rejects(() => validateArrangementDocument(source), /unique/);
  const extra = fixture(); extra.hiddenStretch = true; rejects(() => validateArrangementDocument(extra), /unknown/);
  const zero = fixture(); zero.renderSampleRateHz = 1; zero.clips[0].source.startSample = 0; zero.clips[0].source.endSample = 1;
  rejects(() => validateArrangementDocument(zero), /positive/);
  const overflow = fixture(); overflow.clips[0].timelineStartFrame = 86400 * 48000;
  rejects(() => validateArrangementDocument(overflow), /24-hour/);
});
test('sampled performer source identity survives arrangement validation and edits',()=>{
 const arrangement=fixture();arrangement.clips[0].source.performanceJobId=id('performance-job');
 const validated=validateArrangementDocument(arrangement);assert.equal(validated.clips[0].source.performanceJobId,id('performance-job'));
 const moved=applyArrangementOperations(validated,[op('move_clip',{clipId:id('clip'),timelineStartFrame:48000})]);
 assert.equal(moved.clips[0].source.performanceJobId,id('performance-job'));
 arrangement.clips[0].source.performanceJobId='invalid';assert.throws(()=>validateArrangementDocument(arrangement),/UUID/);
});
