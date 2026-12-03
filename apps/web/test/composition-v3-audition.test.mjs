import test from 'node:test';
import assert from 'node:assert/strict';
import { startCompositionV3Audition } from '../src/lib/composition-v3.ts';

const beat = (n, d = 1) => ({ n, d });

class FakeAudioParam {
  constructor() { this.calls = []; }
  setValueAtTime(value, when) { this.calls.push({ method: 'set', value, when }); }
  linearRampToValueAtTime(value, when) { this.calls.push({ method: 'linear', value, when }); }
  exponentialRampToValueAtTime(value, when) { this.calls.push({ method: 'exponential', value, when }); }
}

class FakeAudioNode {
  constructor(kind) {
    this.kind = kind;
    this.gain = new FakeAudioParam();
    this.frequency = new FakeAudioParam();
    this.starts = [];
    this.stops = [];
  }
  connect() { return this; }
  start(when) { this.starts.push(when); }
  stop(when) { this.stops.push(when ?? null); }
}

function makeEnvironment() {
  const contexts = [];
  const timers = [];
  class FakeAudioContext {
    constructor() {
      this.currentTime = 0;
      this.state = 'suspended';
      this.sampleRate = 1000;
      this.destination = {};
      this.sources = [];
      this.gains = [];
      this.closeCalls = 0;
      contexts.push(this);
    }
    async resume() { this.state = 'running'; }
    async close() { this.closeCalls += 1; this.state = 'closed'; }
    createOscillator() {
      const source = new FakeAudioNode('oscillator');
      source.type = 'sine';
      this.sources.push(source);
      return source;
    }
    createBufferSource() {
      const source = new FakeAudioNode('buffer');
      this.sources.push(source);
      return source;
    }
    createBiquadFilter() { return new FakeAudioNode('filter'); }
    createGain() {
      const gain = new FakeAudioNode('gain');
      this.gains.push(gain);
      return gain;
    }
    createBuffer(_channels, length) {
      return { getChannelData: () => new Float32Array(length) };
    }
  }

  const names = ['AudioContext', 'setTimeout', 'clearTimeout'];
  const previous = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, writable: true, value: FakeAudioContext });
  Object.defineProperty(globalThis, 'setTimeout', {
    configurable: true,
    writable: true,
    value: (callback, delay, ...args) => {
      const timer = { callback, delay, args, cleared: false, fire() { if (!this.cleared) this.callback(...this.args); } };
      timers.push(timer);
      return timer;
    }
  });
  Object.defineProperty(globalThis, 'clearTimeout', {
    configurable: true,
    writable: true,
    value: timer => { if (timer) timer.cleared = true; }
  });

  return {
    contexts,
    timers,
    restore() {
      for (const [name, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    }
  };
}

async function withEnvironment(run) {
  const environment = makeEnvironment();
  try { return await run(environment); }
  finally { environment.restore(); }
}

function composition() {
  return {
    durationBeats: beat(4),
    occurrences: [
      { id: 'opening', startBeat: beat(0), durationBeats: beat(2) },
      { id: 'later', startBeat: beat(2), durationBeats: beat(2) }
    ],
    parts: [
      { id: 'drums', kind: 'percussion' },
      { id: 'bass', kind: 'pitched' }
    ],
    events: [
      { id: 'opening:kick', occurrenceId: 'opening', partId: 'drums', voiceId: 'opening:kit', startBeat: beat(0), durationBeats: beat(1), kind: 'percussion', hitName: 'kick' },
      { id: 'later:kick', occurrenceId: 'later', partId: 'drums', voiceId: 'later:kit', startBeat: beat(2), durationBeats: beat(1, 4), kind: 'percussion', hitName: 'kick' },
      { id: 'later:snare', occurrenceId: 'later', partId: 'drums', voiceId: 'later:kit', startBeat: beat(5, 2), durationBeats: beat(1, 4), kind: 'percussion', hitName: 'snare' },
      { id: 'later:tied-a', occurrenceId: 'later', partId: 'bass', voiceId: 'later:bass', startBeat: beat(2), durationBeats: beat(1, 2), kind: 'note', midi: 40, tieGroupId: 'later:tied' },
      { id: 'later:tied-b', occurrenceId: 'later', partId: 'bass', voiceId: 'later:bass', startBeat: beat(5, 2), durationBeats: beat(1, 2), kind: 'note', midi: 40, tieGroupId: 'later:tied' }
    ],
    tempoMap: [
      { atBeat: beat(0), bpm: 120 },
      { atBeat: beat(2), bpm: 90 },
      { atBeat: beat(3), bpm: 60 }
    ],
    grooveMap: [{ occurrenceId: 'later', atBeat: beat(0), subdivisionBeats: beat(1, 2), longShortRatio: beat(2) }]
  };
}

function closeTo(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${message}: ${actual} vs ${expected}`);
}

test('manual stop resolves finished once and closes every scheduled source once', async () => {
  await withEnvironment(async ({ contexts, timers }) => {
    const controller = await startCompositionV3Audition(composition(), { kind: 'full' });
    let completionCount = 0;
    const finished = controller.finished.then(() => { completionCount += 1; });
    const context = contexts[0];

    controller.stop();
    controller.stop();
    await finished;

    assert.equal(completionCount, 1);
    assert.equal(context.closeCalls, 1);
    assert.ok(context.sources.length > 0);
    assert.ok(context.sources.every(source => source.stops.filter(when => when === null).length === 1));
    assert.equal(timers.length, 1);
    assert.equal(timers[0].cleared, true);
  });
});

test('later occurrence audition starts locally, preserves swung tempo and tie timing, and finishes at the selection end', async () => {
  await withEnvironment(async ({ contexts, timers }) => {
    const controller = await startCompositionV3Audition(composition(), { kind: 'occurrence', occurrenceId: 'later' });
    const context = contexts[0];

    const kick = context.sources.find(source => source.kind === 'oscillator' && source.type === 'sine');
    const tiedBass = context.sources.find(source => source.kind === 'oscillator' && source.type === 'triangle');
    const snare = context.sources.find(source => source.kind === 'buffer');
    assert.ok(kick);assert.ok(tiedBass);assert.ok(snare);
    assert.equal(context.sources.length, 3, 'the off-scope opening hit is omitted and the tied notes become one pitched source');
    closeTo(kick.starts[0], 0.08, 'selected kick begins at the audition start');
    closeTo(tiedBass.starts[0], 0.08, 'the tied bass phrase begins at the audition start');
    closeTo(tiedBass.stops[0], 0.08 + (2 / 3) + 0.05, 'the tied phrase ends at its swung, tempo-aware endpoint');
    closeTo(snare.starts[0], 0.08 + (4 / 9), 'the off-grid snare onset keeps swing and the 90 BPM section tempo');
    assert.equal(timers[0].delay, 1917, 'the natural completion timer spans only the selected two-beat occurrence');

    const finished = controller.finished;
    timers[0].fire();
    await finished;
    assert.equal(context.closeCalls, 1);
  });
});

test('full and whole-song part auditions retain the full arrangement duration', async () => {
  await withEnvironment(async ({ contexts, timers }) => {
    const song = composition();
    const full = await startCompositionV3Audition(song, { kind: 'full' });
    const part = await startCompositionV3Audition(song, { kind: 'part', partId: 'bass' });
    assert.deepEqual(timers.map(timer => timer.delay), [2917, 2917]);
    full.stop();part.stop();
    await Promise.all([full.finished, part.finished]);
    assert.deepEqual(contexts.map(context => context.closeCalls), [1, 1]);
  });
});

test('optional velocity scales intensity while missing velocity preserves the legacy sound level', async () => {
  await withEnvironment(async ({ contexts }) => {
    const song = {
      durationBeats: beat(1),
      occurrences: [{ id: 'verse', startBeat: beat(0), durationBeats: beat(1) }],
      parts: [{ id: 'drums', kind: 'percussion' }, { id: 'keys', kind: 'pitched' }],
      events: [
        { id: 'hat-default', occurrenceId: 'verse', partId: 'drums', voiceId: 'verse:kit', startBeat: beat(0), durationBeats: beat(1, 8), kind: 'percussion', hitName: 'closed_hi_hat', hitMidi: 42 },
        { id: 'hat-soft', occurrenceId: 'verse', partId: 'drums', voiceId: 'verse:kit', startBeat: beat(1, 8), durationBeats: beat(1, 8), kind: 'percussion', hitName: 'closed_hi_hat', hitMidi: 42, velocity: 55 },
        { id: 'note-default', occurrenceId: 'verse', partId: 'keys', voiceId: 'verse:keys', startBeat: beat(1, 4), durationBeats: beat(1, 8), kind: 'note', midi: 60 },
        { id: 'note-soft', occurrenceId: 'verse', partId: 'keys', voiceId: 'verse:keys', startBeat: beat(3, 8), durationBeats: beat(1, 8), kind: 'note', midi: 62, velocity: 55 },
        { id: 'chord-default', occurrenceId: 'verse', partId: 'keys', voiceId: 'verse:keys', startBeat: beat(1, 2), durationBeats: beat(1, 8), kind: 'chord', pitchesMidi: [60, 64, 67] },
        { id: 'chord-soft', occurrenceId: 'verse', partId: 'keys', voiceId: 'verse:keys', startBeat: beat(5, 8), durationBeats: beat(1, 8), kind: 'chord', pitchesMidi: [62, 65, 69], velocity: 55 }
      ],
      tempoMap: [{ atBeat: beat(0), bpm: 120 }],
      grooveMap: []
    };
    const controller = await startCompositionV3Audition(song, { kind: 'full' });
    const [hatDefault, hatSoft, noteDefault, noteSoft, ...chordGains] = contexts[0].gains;
    closeTo(hatDefault.gain.calls.find(call => call.method === 'set').value, 0.07, 'an unset hat velocity keeps its legacy gain');
    closeTo(hatSoft.gain.calls.find(call => call.method === 'set').value, 0.07 * 55 / 96, 'hat velocity scales from the percussion default of 96');
    closeTo(noteDefault.gain.calls.find(call => call.method === 'linear').value, 0.16, 'an unset note velocity keeps its legacy gain');
    closeTo(noteSoft.gain.calls.find(call => call.method === 'linear').value, 0.16 * 55 / 96, 'note velocity scales from the note default of 96');
    for (const gain of chordGains.slice(0, 3)) closeTo(gain.gain.calls.find(call => call.method === 'linear').value, 0.16, 'an unset chord velocity keeps its legacy gain');
    for (const gain of chordGains.slice(3, 6)) closeTo(gain.gain.calls.find(call => call.method === 'linear').value, 0.16 * 55 / 82, 'chord velocity scales from the chord default of 82');
    controller.stop();
    await controller.finished;
  });
});


test('ownership lost while AudioContext resume is pending closes it before scheduling any nodes', async () => {
  await withEnvironment(async ({contexts}) => {
    let finishResume,current=true;
    AudioContext.prototype.resume=function(){return new Promise(resolve=>{finishResume=()=>{this.state='running';resolve();};});};
    const pending=startCompositionV3Audition(composition(),{kind:'full'},()=>current);
    current=false;finishResume();
    await assert.rejects(pending,error=>error.name==='AbortError');
    assert.equal(contexts.length,1);assert.equal(contexts[0].closeCalls,1);assert.equal(contexts[0].sources.length,0);
  });
});
test('resume rejection disposes the new context and preserves the original error', async () => {
  await withEnvironment(async ({contexts})=>{
    AudioContext.prototype.resume=async()=>{throw new Error('audio permission unavailable');};
    await assert.rejects(startCompositionV3Audition(composition()),/permission unavailable/);
    assert.equal(contexts[0].closeCalls,1);assert.equal(contexts[0].sources.length,0);
  });
});
