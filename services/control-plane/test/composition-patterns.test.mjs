import test from 'node:test';
import assert from 'node:assert/strict';
import { expandCompositionPatterns, normalizeCompositionUnitRationals } from '../src/composition-patterns.mjs';
import {compositionIdentityAndRhythmContract,compositionPatternTimingContract} from '../src/composition-authoring-contract.mjs';

test('pattern instruction examples use absolute occurrence-local placement',()=>{
  for(const start of [0,6,12]){
    const expanded=expandCompositionPatterns({occurrenceId:'coda',events:[],patterns:[{id:'coda:pulse',repeatEveryBeats:{n:3,d:1},repetitions:2,events:[{id:'attack',startBeat:{n:start,d:1},durationBeats:{n:1,d:1},kind:'note',midi:29}]}]});
    assert.deepEqual(expanded.events.map(e=>e.startBeat),[{n:start,d:1},{n:start+3,d:1}]);
  }
  assert.match(compositionPatternTimingContract,/expandedStartBeat = event.startBeat \+ repeatIndex \* repeatEveryBeats/);
  assert.match(compositionPatternTimingContract,/no separate origin/);
});

test('sequential motif instruction example follows exact cumulative durations',()=>{
  const durations=[1,1,2,1,1,2,1,1,2],onsets=[];let n=0;
  for(const duration of durations){onsets.push(n);n+=duration;}
  assert.deepEqual(onsets,[0,1,2,4,5,6,8,9,10]);
  assert.match(compositionIdentityAndRhythmContract,/onset\[i\+1\] = onset\[i\] \+ rhythmBeats\[i\]/);
  assert.match(compositionIdentityAndRhythmContract,/Direct event IDs must be unique/);
});

test('provider fractions normalize exactly without mutating retained output or bypassing invalid data',()=>{
  const source={events:[{startBeat:{n:28,d:2},durationBeats:{n:2,d:6},tuplet:{unitBeats:{n:2,d:4}}}],grooveMap:[{startBeat:{n:0,d:7},longShortRatio:{n:4,d:2}}]};
  const normalized=normalizeCompositionUnitRationals(source);
  assert.deepEqual(normalized.events[0],{startBeat:{n:14,d:1},durationBeats:{n:1,d:3},tuplet:{unitBeats:{n:1,d:2}}});
  assert.deepEqual(normalized.grooveMap[0],{startBeat:{n:0,d:1},longShortRatio:{n:2,d:1}});
  assert.deepEqual(source.events[0].startBeat,{n:28,d:2});
  for(const invalid of [{n:1.5,d:2},{n:2,d:0},{n:2,d:-2},{n:2_000_000_000,d:2},{n:2,d:2,extra:true},{n:'2',d:2}])
    assert.deepEqual(normalizeCompositionUnitRationals(invalid),invalid);
});

test('pattern expansion cannot hide malformed or oversized source beat pairs',()=>{
  for(const invalid of [{n:2_000_000_000,d:2_000_000_000},{n:0,d:1,extra:true},{n:0,d:0},{n:0.5,d:1}]){
    const unit={occurrenceId:'ending',events:[],patterns:[{id:'ending:loop',repeatEveryBeats:{n:1,d:1},repetitions:1,events:[{id:'hit',kind:'rest',startBeat:invalid,durationBeats:{n:1,d:1}}]}]};
    assert.throws(()=>expandCompositionPatterns(normalizeCompositionUnitRationals(unit)),error=>error.code==='invalid_composition_pattern');
  }
});

test('expands authored repeats at exact rational beats and namespaces per-repeat groups', () => {
  const unit = {
    occurrenceId: 'verse-a',
    events: [{ id: 'verse-a:entry', startBeat: { n: 0, d: 1 }, durationBeats: { n: 1, d: 1 }, kind: 'rest' }],
    patterns: [{
      id: 'verse-a:ostinato',
      repeatEveryBeats: { n: 1, d: 3 },
      repetitions: 3,
      events: [{
        id: 'hit', startBeat: { n: 0, d: 1 }, durationBeats: { n: 1, d: 6 },
        partId: 'drums', voiceId: 'verse-a:drums', kind: 'percussion', hitName: 'low drum',
        tieGroupId: 'tie', tuplet: { groupId: 'triplet', actual: 3, normal: 2, index: 0, unitBeats: { n: 1, d: 2 } }
      }]
    }]
  };

  const expanded = expandCompositionPatterns(unit);
  assert.deepEqual(expanded.events.map(event => event.id), [
    'verse-a:entry',
    'verse-a:ostinato:r0:hit',
    'verse-a:ostinato:r1:hit',
    'verse-a:ostinato:r2:hit'
  ]);
  assert.deepEqual(expanded.events.slice(1).map(event => event.startBeat), [
    { n: 0, d: 1 }, { n: 1, d: 3 }, { n: 2, d: 3 }
  ]);
  assert.deepEqual(expanded.events.slice(1).map(event => event.tieGroupId), [
    'verse-a:ostinato:r0:tie', 'verse-a:ostinato:r1:tie', 'verse-a:ostinato:r2:tie'
  ]);
  assert.deepEqual(expanded.events.slice(1).map(event => event.tuplet.groupId), [
    'verse-a:ostinato:r0:triplet', 'verse-a:ostinato:r1:triplet', 'verse-a:ostinato:r2:triplet'
  ]);
  assert.equal(Object.hasOwn(expanded, 'patterns'), false);
  assert.equal(unit.events.length, 1, 'expansion must not mutate the retained provider unit');
});

test('rejects zero, negative, or inexact repeat timing', () => {
  const base = {
    occurrenceId: 'chorus', events: [], patterns: [{
      id: 'chorus:riff', repeatEveryBeats: { n: 0, d: 1 }, repetitions: 2,
      events: [{ id: 'note', startBeat: { n: 0, d: 1 }, durationBeats: { n: 1, d: 4 }, kind: 'note' }]
    }]
  };
  assert.throws(() => expandCompositionPatterns(base), error => error.code === 'invalid_composition_pattern');
  const negative = structuredClone(base);
  negative.patterns[0].repeatEveryBeats = { n: -1, d: 1 };
  assert.throws(() => expandCompositionPatterns(negative), error => error.code === 'invalid_composition_pattern');
  const unsafe = structuredClone(base);
  unsafe.patterns[0].repeatEveryBeats = { n: 1, d: 0 };
  assert.throws(() => expandCompositionPatterns(unsafe), error => error.code === 'invalid_composition_pattern');
});
