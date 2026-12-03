import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecordingController, assembleRecording, recordingCapability, recordingHash } from '../src/lib/workspace/recording-session.js';
const songId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', baseRevisionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const target = { songId, baseRevisionId, mimeType: 'audio/webm;codecs=opus' };
function harness({ appendFailure = false } = {}) {
  const states = [], sessions = new Map(), chunks = new Map(); let instance, releases = 0;
  const track = { getSettings: () => ({ sampleRate: 48000, channelCount: 1 }), stop: () => { releases++; }, addEventListener() {} };
  class Recorder {
    static isTypeSupported(type) { return type.startsWith('audio/webm'); }
    constructor() { instance = this; this.state = 'inactive'; }
    start() { this.state = 'recording'; }
    emit(text, timecode = 0) { this.ondataavailable({ data: new Blob([text]), timecode }); }
    stop() { this.state = 'inactive'; this.emit('tail', 2000); queueMicrotask(() => this.onstop()); }
  }
  const store = {
    async create(session) { sessions.set(session.id, structuredClone(session)); chunks.set(session.id, []); },
    async append(id, sequence, blob, observations) { if (appendFailure) throw new Error('Quota exceeded'); const row = sessions.get(id); assert.equal(sequence, row.chunkCount); chunks.get(id).push({ sessionId: id, sequence, blob, sha256: await recordingHash(blob), byteCount: blob.size, ...observations }); row.chunkCount++; row.byteCount += blob.size; },
    async settle(id, state, details) { Object.assign(sessions.get(id), { state }, details); },
    async read(id) { return { session: sessions.get(id), chunks: chunks.get(id) }; }
  };
  const controller = createRecordingController({ store, getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }), Recorder, onState: state => states.push(state), schedule: () => 1, unschedule() {} });
  return { controller, store, states, sessions, chunks, get recorder() { return instance; }, get releases() { return releases; }, Recorder };
}

test('capture persists ordered original chunks including final data before complete settlement', async () => {
  const h = harness(), session = await h.controller.start(target); h.recorder.emit('first'); h.recorder.emit('second', 1000); await h.controller.stop();
  const record = await h.store.read(session.id), output = await assembleRecording(record);
  assert.equal(await output.blob.text(), 'firstsecondtail'); assert.equal(record.session.state, 'stopped'); assert.equal(output.complete, true); assert.equal(record.session.baseRevisionId, baseRevisionId);
  assert.equal(record.session.input.measuredLatencySeconds, null); assert.equal(record.session.dropoutMeasurement, 'unqualified'); assert.equal(h.releases, 1);
  assert.deepEqual(output.observations.map(c => c.sequence), [0, 1, 2]); assert.equal(record.session.placement, 'source_only_not_timeline_aligned');
});

test('navigation interruption retains partial bytes and exact original target without claiming complete capture', async () => {
  const h = harness(), session = await h.controller.start(target); h.recorder.emit('saved-prefix'); await h.controller.interrupt('Changed Song');
  const record = await h.store.read(session.id); assert.equal(record.session.state, 'interrupted'); assert.equal(record.session.failure, 'Changed Song'); assert.equal(record.session.songId, songId);
  assert.equal((await assembleRecording(record)).complete, false); assert.equal(h.releases, 1);
});

test('stale permission response stops acquired tracks before encoding or persisting capture', async () => {
  const h = harness(); await assert.rejects(h.controller.start({ ...target, isCurrent: () => false }), /Song changed/);
  assert.equal(h.recorder, undefined); assert.equal(h.sessions.size, 0); assert.equal(h.releases, 1);
});

test('permission denial is surfaced and creates no false saved session', async () => {
  let saves = 0; const states = [];
  const controller = createRecordingController({ store: { create: async () => { saves++; } }, getUserMedia: async () => { throw new Error('Microphone permission denied'); }, onState: state => states.push(state) });
  await assert.rejects(controller.start(target), /permission denied/); assert.equal(saves, 0); assert.equal(states.at(-1).state, 'failed');
});

test('storage failure stops capture and retains an interrupted manifest rather than claiming full recovery', async () => {
  const h = harness({ appendFailure: true }), session = await h.controller.start(target); h.recorder.emit('unwritten'); await h.controller.stop();
  assert.equal(h.sessions.get(session.id).state, 'interrupted'); assert.match(h.sessions.get(session.id).failure, /Quota/);
  await assert.rejects(assembleRecording(await h.store.read(session.id)), /no complete retained chunk sequence/);
});

test('corrupt, missing and reordered chunks fail independent reconstruction checks', async () => {
  const h = harness(), session = await h.controller.start(target); h.recorder.emit('prefix'); await h.controller.stop();
  const original = await h.store.read(session.id);
  for (const mutate of [record => record.chunks.reverse(), record => record.chunks.pop(), record => { record.chunks[0].blob = new Blob(['tampered']); }, record => { record.session.byteCount++; }]) {
    const record = structuredClone(original); mutate(record); await assert.rejects(assembleRecording(record), /chunk|byte count/);
  }
});

test('capability detection preserves ordinary editing when recorder, storage or permission API is missing', () => {
  const h = harness(); assert.equal(recordingCapability({ navigator: {}, Recorder: h.Recorder, database: {} }).available, false);
  assert.equal(recordingCapability({ navigator: { mediaDevices: { getUserMedia() {} } }, Recorder: h.Recorder, database: null }).available, false);
  assert.equal(recordingCapability({ navigator: { mediaDevices: { getUserMedia() {} } }, Recorder: h.Recorder, database: {} }).mimeType, target.mimeType);
});
