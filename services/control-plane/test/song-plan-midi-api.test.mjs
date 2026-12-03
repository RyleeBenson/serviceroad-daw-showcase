import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dispatchSongPlanMidiRoute } from '../src/song-plan-midi-api.mjs';

const songId = '11111111-1111-4111-8111-111111111111';
const revisionId = '22222222-2222-4222-8222-222222222222';

function composition() {
  return {
    schemaVersion: 2,
    title: 'Night Drive',
    meter: { numerator: 4, denominator: 4, unit: 'quarter-note' },
    barCount: 1,
    sections: [{ name: 'Verse', firstBar: 1, barCount: 1, sectionInstanceId: '33333333-3333-4333-8333-333333333333' }],
    tempoMap: [{ bar: 1, bpm: 108 }],
    score: {
      format: 'service-road-event-grid-v2',
      barCount: 1,
      ticksPerBar: 16,
      tracks: [{ partId: 'part-piano', name: 'Piano', role: 'keys' }],
      events: [{
        eventId: 'event-one', sectionInstanceId: '33333333-3333-4333-8333-333333333333',
        partId: 'part-piano', bar: 1, start16th: 0, duration16ths: 4,
        kind: 'note', midi: 60, drumName: null, voicingMidi: null, symbol: null
      }]
    }
  };
}

function harness({ schemaVersion = 2, hasPlan = true, hasSong = true, midiComposition = composition() } = {}) {
  const currentRevision = {
    id: revisionId,
    revisionNumber: 7,
    schemaVersion,
    document: {
      schemaVersion,
      ...(schemaVersion === 2 ? { composition: midiComposition } : {})
    }
  };
  let songReads = 0;
  let planReads = 0;
  return {
    repository: {
      async getSong(id) { songReads += 1; return hasSong && id === songId ? { id, name: 'Nïght Drive / Draft' } : null; },
      async getSongPlan(id) { planReads += 1; return hasPlan && id === songId ? { currentRevision } : null; }
    },
    getReads: () => ({ songReads, planReads })
  };
}

const request = (id = revisionId) => ({
  method: 'GET',
  pathname: `/v1/songs/${songId}/plan/midi`,
  revisionId: id
});

test('exports deterministic bytes for the exact current schema-v2 composition with a verifiable receipt', async () => {
  const h = harness();
  const result = await dispatchSongPlanMidiRoute(request(), h.repository);
  const digest = createHash('sha256').update(result.body).digest('hex');
  assert.equal(result.status, 200);
  assert.equal(result.headers['content-type'], 'audio/midi');
  assert.equal(result.headers['content-length'], String(result.body.length));
  assert.equal(result.headers['content-disposition'], 'attachment; filename="Night-Drive-Draft-revision-7.mid"');
  assert.equal(result.headers['x-plan-revision-id'], revisionId);
  assert.equal(result.headers['x-plan-revision-number'], '7');
  assert.equal(result.headers['x-content-sha256'], digest);
  assert.equal(result.body.toString('ascii', 0, 4), 'MThd');
  assert.equal(result.body.readUInt16BE(8), 1);
  assert.deepEqual(h.getReads(), { songReads: 1, planReads: 1 });
});

test('rejects a stale requested revision before serializing the current composition', async () => {
  const h = harness();
  await assert.rejects(
    dispatchSongPlanMidiRoute(request('44444444-4444-4444-8444-444444444444'), h.repository),
    error => error.status === 409 && error.code === 'stale_plan_revision' && error.details.currentRevisionId === revisionId
  );
  assert.deepEqual(h.getReads(), { songReads: 1, planReads: 1 });
});

test('requires a revision and a saved Song Plan', async () => {
  const h = harness({ hasPlan: false });
  await assert.rejects(dispatchSongPlanMidiRoute(request(null), h.repository), error => error.status === 400 && error.code === 'missing_plan_revision');
  await assert.rejects(dispatchSongPlanMidiRoute(request(), h.repository), error => error.status === 409 && error.code === 'song_plan_not_created');
  assert.deepEqual(h.getReads(), { songReads: 1, planReads: 1 });
});

test('requires a valid Song and rejects schema-v1 plans or invalid MIDI event grids', async () => {
  const missingSong = harness({ hasSong: false });
  await assert.rejects(dispatchSongPlanMidiRoute(request(), missingSong.repository), error => error.status === 404);
  assert.deepEqual(missingSong.getReads(), { songReads: 1, planReads: 0 });

  const v1 = harness({ schemaVersion: 1 });
  await assert.rejects(dispatchSongPlanMidiRoute(request(), v1.repository), error => error.status === 409 && error.code === 'composition_midi_unavailable');

  const malformed = composition();
  malformed.score.events[0].kind = 'unknown';
  const invalid = harness({ midiComposition: malformed });
  await assert.rejects(dispatchSongPlanMidiRoute(request(), invalid.repository), error => error.status === 422 && error.code === 'composition_midi_invalid');
});

test('exports the exact rational v3 source through the saved revision API',async()=>{
  const {assembleCompositionV3}=await import('../src/composition-v3.mjs');
  const {sha256Hex,stableJson}=await import('../src/domain.mjs');
  const beat=n=>({n,d:1});
  const musicalPlan={parts:[{id:'kit',name:'Hand drum',role:'Pulse',kind:'percussion',required:true}],occurrences:[{id:'closing',name:'Closing',startBeat:beat(0),durationBeats:beat(4),requiredPartIds:['kit'],harmonicIntent:'Unpitched',recurringIdeaIds:[],transitionIntent:'Stop'}],tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],lyrics:[],ending:{occurrenceId:'closing',intent:'Final hit and silence'}};
  const planDocument={schemaVersion:2,musicalPlan},planSha256=sha256Hex(stableJson(planDocument));
  const unit={schemaVersion:1,runId:'run',planRevisionId:revisionId,planSha256,occurrenceId:'closing',voices:[{id:'closing:voice',partId:'kit',name:'Drum',kind:'percussion'}],events:[{id:'closing:entry',partId:'kit',voiceId:'closing:voice',startBeat:beat(0),durationBeats:beat(1),kind:'percussion',hitMidi:60},{id:'closing:rest',partId:'kit',voiceId:'closing:voice',startBeat:beat(1),durationBeats:beat(3),kind:'rest'}],harmony:[],motifs:[],grooveMap:[],ending:{intent:musicalPlan.ending.intent,eventIds:['closing:rest']}};
  const source=assembleCompositionV3({planDocument,planSha256,runId:'run',planRevisionId:revisionId,units:[unit]});
  const result=await dispatchSongPlanMidiRoute(request(),harness({midiComposition:source}).repository);
  assert.equal(result.status,200);assert.equal(result.body.toString('ascii',0,4),'MThd');assert.equal(result.headers['x-content-sha256'],sha256Hex(result.body));assert.equal(result.headers['x-plan-revision-id'],revisionId);
});
